// One agent process, handled the same way for every agent. The rules here come from failures that
// hit all four: a dead agent must never take the app down, no message may be lost to line
// splitting, every request ends (answered, failed or timed out), and a closed agent really closes.

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { Readable } from "node:stream";
import { agentEnv, program } from "../env";

type Json = Record<string, any>;

/**
 * Calls back with each JSON object in a newline-separated stream; anything else is noise.
 * Splits on "\n" only: node:readline also splits on U+2028/U+2029, which JSON allows inside text.
 */
export function readJsonLines(stream: Readable, onMessage: (msg: Json) => void) {
  const decoder = new StringDecoder("utf8");
  let parts: string[] = []; // pieces of an unfinished line (joined once, so huge lines stay cheap)
  const line = (text: string) => {
    if (!text.trimStart().startsWith("{")) return;
    let msg: Json;
    try { msg = JSON.parse(text); } catch { return; }
    onMessage(msg);
  };
  const feed = (text: string) => {
    let from = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", from)) {
      parts.push(text.slice(from, at));
      const whole = parts.join("");
      parts = [];
      from = at + 1;
      line(whole);
    }
    if (from < text.length) parts.push(text.slice(from));
  };
  stream.on("data", (d: Buffer) => feed(decoder.write(d)));
  stream.on("end", () => { feed(decoder.end()); const rest = parts.join(""); parts = []; line(rest); });
  stream.on("error", () => { /* the exit handler reports it */ });
}

/** Why nothing can start in this folder, if that's the case. The system reports a missing folder
 *  exactly like a missing program ("spawn agy ENOENT"), so it has to be checked separately. */
export function folderProblem(cwd: string): string | undefined {
  try { if (statSync(cwd).isDirectory()) return undefined; } catch { /* gone, or not reachable */ }
  return `This conversation's folder can't be found: ${cwd}. It may have been moved or deleted. Put it back to continue here, or start a new session in another folder.`;
}

export interface ProcessHandlers {
  message(msg: Json): void;
  /** Called exactly once, after the last message. `error` is set unless the app closed it or it ended cleanly. */
  exit(code: number | null, error?: string): void;
}

export class AgentProcess {
  private proc: ChildProcessWithoutNullStreams;
  private stderr = "";
  private ended = false;
  closing = false;

  /** `name` is how messages call the agent, e.g. "Codex". */
  constructor(readonly name: string, private bin: string, args: string[], cwd: string, private on: ProcessHandlers, env: Record<string, string> = {}) {
    // Its own process group (not on Windows), so stopping a stuck agent also stops what it started.
    this.proc = spawn(...program(bin, args), { windowsHide: true, cwd, env: agentEnv(env), stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    // Writing to an agent that just died raises EPIPE here; unhandled, it would crash the app.
    this.proc.stdin.on("error", () => {});
    this.proc.stderr.on("data", (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.proc.stderr.on("error", () => {});
    readJsonLines(this.proc.stdout, (msg) => { if (!this.ended) this.on.message(msg); });
    this.proc.on("error", (err) => this.end(1, folderProblem(cwd) ?? `Couldn't start ${name}: ${err.message}. Check that \`${bin}\` is on your PATH.`));
    // "close" comes after the last output. Something the agent started can hold the output open, so don't wait long.
    this.proc.on("close", (code) => this.end(code));
    this.proc.on("exit", (code) => { setTimeout(() => this.end(code), 500); });
  }

  get alive() { return !this.ended && this.proc.exitCode === null && this.proc.signalCode === null; }

  private end(code: number | null, error?: string) {
    if (this.ended) return;
    this.ended = true;
    if (this.closing) { this.on.exit(0); return; }
    const failed = code !== 0;
    this.on.exit(code ?? 1, error ?? (failed ? this.stderr.trim() || `${this.name} stopped unexpectedly.` : undefined));
  }

  write(obj: unknown): boolean {
    if (!this.alive || !this.proc.stdin.writable) return false;
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
    return true;
  }

  /** Ends its input so it can save and quit; if it's still there after a moment, stops it for good. */
  close(graceMs = 2000) {
    if (this.closing) return;
    this.closing = true;
    this.proc.stdin.end();
    setTimeout(() => this.signal("SIGTERM"), graceMs).unref();
    setTimeout(() => this.signal("SIGKILL"), graceMs + 3000).unref();
  }

  private signal(sig: NodeJS.Signals) {
    const { pid } = this.proc;
    if (!pid || this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    // Windows has no process groups; taskkill /T also stops what the agent started.
    if (process.platform === "win32") { execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {}); return; }
    try { process.kill(-pid, sig); }
    catch { try { this.proc.kill(sig); } catch { /* already gone */ } }
  }
}

/** Starting up can be slow (sign-in checks, the agent's own servers), but not endless. */
export const STARTUP_MS = 90_000;

/** An agent that speaks JSON-RPC over its input and output (Codex, and every ACP agent). */
export class RpcProcess {
  readonly proc: AgentProcess;
  private nextId = 1;
  private calls = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }>();

  /** `jsonrpc`: ACP agents want the version field; Codex leaves it out. */
  constructor(private name: string, bin: string, args: string[], cwd: string, private jsonrpc: boolean, on: ProcessHandlers, env?: Record<string, string>) {
    this.proc = new AgentProcess(name, bin, args, cwd, {
      message: (msg) => {
        if (msg.id === undefined || msg.method || !("result" in msg || "error" in msg)) { on.message(msg); return; }
        const call = this.calls.get(msg.id);
        if (!call) return;
        this.calls.delete(msg.id);
        clearTimeout(call.timer);
        if (msg.error) call.reject(new Error(msg.error.message || `${name} couldn't do that.`));
        else call.resolve(msg.result ?? {});
      },
      exit: (code, error) => {
        on.exit(code, error);
        for (const c of this.calls.values()) { clearTimeout(c.timer); c.reject(new Error(`${name} stopped.`)); }
        this.calls.clear();
      },
    }, env);
  }

  write(obj: Json) { return this.proc.write(this.jsonrpc ? { jsonrpc: "2.0", ...obj } : obj); }

  /** Without `timeoutMs` it waits as long as the agent runs (a turn can take hours). */
  call(method: string, params: Json = {}, timeoutMs?: number): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => { this.calls.delete(id); reject(new Error(`${this.name} didn't answer in time (${method}).`)); }, timeoutMs) : undefined;
      timer?.unref();
      this.calls.set(id, { resolve, reject, timer });
      if (!this.write({ id, method, params })) { this.calls.delete(id); clearTimeout(timer); reject(new Error(`${this.name} has stopped.`)); }
    });
  }

  close(graceMs?: number) { this.proc.close(graceMs); }
}
