// Drives any agent that speaks ACP, the Agent Client Protocol (docs/PROTOCOLS.md): Grok and
// Antigravity. What differs between them (names, tool shapes, settings) lives in their own files.

import { randomUUID } from "node:crypto";
import type { AgentEvent, PermissionOption } from "@shared/events";
import { readImage, withImages } from "@shared/images";
import type { AgentSession } from "./claude";
import type { ZooLink } from "../together/core";
import { RpcProcess, STARTUP_MS } from "./process";

type Json = Record<string, any>;

export interface AcpMapper {
  sessionId: string | undefined;
  /** Requests the app can't serve; drained after each feed. */
  unsupported: (number | string)[];
  feed(msg: Json): AgentEvent[];
  flush(): AgentEvent[];
  /** `fresh`: a new conversation, so what it runs on is the default. */
  ready(sessionId: string, opened: Json, fresh?: boolean): AgentEvent[];
  beginTurn(): void;
  endTurn(stopReason: string | undefined, usage?: Json): AgentEvent[];
  permissionResponse(permId: string, decision: PermissionOption["id"] | "cancel"): Json | undefined;
}

export interface AcpAgent {
  name: string;
  bin: string;
  args: string[];
  /** A conversation to continue, or "latest" for the newest one in this folder. */
  resume?: string;
  /** Start as a copy of `resume` instead of continuing it. */
  fork?: boolean;
  /** Fail closed if an explicit permission mode cannot be applied. */
  requireSettings?: boolean;
  /** Applies saved choices (model, mode) once the conversation is open. */
  configure?(rpc: RpcProcess, sessionId: string): Promise<void>;
  /** Agent Zoo's own tools, offered as an MCP server. */
  zoo?: ZooLink;
  /** Whether an approval is only for one of Agent Zoo's own tools (the app asks the user itself where that matters). */
  ownTool?(e: Extract<AgentEvent, { kind: "permission.request" }>): boolean;
  /** The user chose full access: approvals are answered "allow once" without asking. Questions still reach the user. */
  allowAll?(): boolean;
  /** The agent can carry on by itself after a turn ends (a background command finished). */
  wakesItself?: boolean;
}

/** Events that describe the session itself; everything else belongs to the conversation. */
const SESSION_EVENTS = ["session.started", "models", "commands", "hook", "mode", "limits", "usage"];
/** What the agent does when it carries on by itself. */
const SELF_START = ["message.delta", "thinking.delta", "tool.started", "permission.request"];
const QUIET_MS = 4000;

export class AcpSession implements AgentSession {
  protected rpc: RpcProcess;
  protected ready: Promise<string>;
  private replaying: AgentEvent[] | undefined;
  private turn: "none" | "starting" | "sent" | "self" = "none";
  private quiet: NodeJS.Timeout | undefined;
  private sessionId: string | undefined; // set once the conversation is open
  private openPermissions = new Set<string>();
  private openTools = new Set<string>();

  constructor(private cwd: string, protected emit: (e: AgentEvent) => void, protected mapper: AcpMapper, private agent: AcpAgent) {
    this.rpc = new RpcProcess(agent.name, agent.bin, agent.args, cwd, true, {
      message: (msg) => this.onMessage(msg),
      exit: (code, error) => {
        clearTimeout(this.quiet);
        if (error) this.emit({ kind: "error", message: error });
        this.emit({ kind: "exited", code });
      },
    });
    this.ready = this.open();
    this.ready.catch((err: Error) => {
      // Half-open is worse than closed: stop it, so the next message starts it afresh.
      if (this.rpc.proc.alive && !this.rpc.proc.closing) {
        const signIn = /auth|sign.?in|log.?in|credential/i.test(err.message) ? " You can sign in from Settings → Accounts." : "";
        const reason = err.message.replace(/\.?$/, ".");
        this.emit({ kind: "error", message: `${agent.name} didn't start a session: ${reason}${signIn}` });
        this.rpc.close();
      }
    });
  }

  private onMessage(msg: Json) {
    const events = this.mapper.feed(msg);
    if (this.agent.wakesItself && !this.replaying && this.turn === "none" && events.some((e) => SELF_START.includes(e.kind))) {
      this.turn = "self";
      this.mapper.beginTurn();
      this.emit({ kind: "turn.started" });
    }
    for (const e of events) {
      // While a saved conversation is replaying, conversation events are collected, not drawn live.
      if (this.replaying && !SESSION_EVENTS.includes(e.kind)) { this.replaying.push(e); continue; }
      const own = e.kind === "permission.request" && this.agent.zoo && this.agent.ownTool?.(e);
      const all = e.kind === "permission.request" && !e.question && e.options.some((o) => o.id === "allow") && this.agent.allowAll?.();
      if (e.kind === "permission.request" && (own || all)) {
        const res = this.mapper.permissionResponse(e.id, "allow");
        if (res) { this.rpc.write(res); continue; }
      }
      if (e.kind === "permission.request") this.openPermissions.add(e.id);
      if (e.kind === "tool.started") this.openTools.add(e.id);
      if (e.kind === "tool.finished") this.openTools.delete(e.id);
      if (e.kind === "turn.done") this.settleTurn();
      this.emit(e);
    }
    for (const id of this.mapper.unsupported.splice(0)) this.rpc.write({ id, error: { code: -32601, message: "Not supported by this client" } });
    if (this.turn === "self") this.endWhenQuiet();
  }

  /** A turn the agent started by itself has no end message: it's over once nothing runs and it goes quiet. */
  private endWhenQuiet() {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.turn !== "self") return;
      if (this.openPermissions.size || this.openTools.size) { this.endWhenQuiet(); return; }
      this.finish("end_turn");
    }, QUIET_MS);
    this.quiet.unref();
  }

  private settleTurn() { this.turn = "none"; clearTimeout(this.quiet); this.openTools.clear(); }

  private finish(stopReason: string | undefined, usage?: Json) {
    const events = this.mapper.endTurn(stopReason, usage);
    this.settleTurn();
    events.forEach(this.emit);
  }

  private async open(): Promise<string> {
    const { resume, fork, configure, zoo } = this.agent;
    const mcpServers = zoo ? [{ type: "http", name: "agent-zoo", url: zoo.url, headers: [{ name: "Authorization", value: `Bearer ${zoo.token}` }] }] : [];
    const start = (method: string, params: Json) => this.rpc.call(method, { cwd: this.cwd, mcpServers, ...params }, STARTUP_MS);
    // No fs or terminal capabilities: the agent uses its own tools and asks us only for approvals.
    await this.rpc.call("initialize", {
      protocolVersion: 1, clientInfo: { name: "agent-zoo", title: "Agent Zoo", version: "0.3.0" },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, STARTUP_MS);
    let sessionId = resume;
    if (sessionId === "latest") {
      const listed: Json[] = (await this.rpc.call("session/list", { cwd: this.cwd }, STARTUP_MS)).sessions ?? [];
      sessionId = listed.filter((x) => !x.cwd || x.cwd === this.cwd).sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0]?.sessionId;
    }
    if (sessionId && fork) sessionId = String((await start("session/fork", { sessionId })).sessionId);
    let opened: Json;
    const fresh = !sessionId;
    if (sessionId) {
      // session/load replays the saved conversation as updates; collect them into one history event
      // so Chat matches whatever happened in the Terminal view. Fall back to a plain resume.
      this.replaying = [];
      try {
        opened = await start("session/load", { sessionId });
        const events = [...this.replaying, ...this.mapper.flush()];
        this.replaying = undefined;
        this.emit({ kind: "history", events });
      } catch {
        this.replaying = undefined;
        this.mapper.flush();
        opened = await start("session/resume", { sessionId });
      }
    } else {
      opened = await start("session/new", {});
      sessionId = String(opened.sessionId);
    }
    this.mapper.ready(sessionId, opened, fresh).forEach(this.emit);
    // A saved choice that no longer applies shouldn't keep the conversation from opening.
    if (this.agent.requireSettings) await configure?.(this.rpc, sessionId);
    else await configure?.(this.rpc, sessionId).catch((err: Error) => this.emit({ kind: "error", message: `${this.agent.name} didn't take the saved settings: ${err.message}` }));
    this.sessionId = sessionId;
    return sessionId;
  }

  send(text: string, images?: string[]) {
    if (this.turn === "self") this.finish("end_turn");
    const message: AgentEvent = { kind: "user.message", id: randomUUID(), text, ...withImages(images) };
    // A reopening conversation replaces the transcript when its history arrives, so the message waits for that.
    const reopening = this.agent.resume !== undefined && !this.sessionId;
    if (!reopening) this.emit(message);
    this.emit({ kind: "turn.started" });
    this.turn = "starting";
    this.mapper.beginTurn();
    void this.ready.then(async (sessionId) => {
      if (reopening) this.emit(message);
      if (this.turn !== "starting") return; // stopped while it was still opening
      this.turn = "sent";
      if (reopening) this.emit({ kind: "turn.started" });
      try {
        const res = await this.rpc.call("session/prompt", { sessionId, prompt: [...(text || !images?.length ? [{ type: "text", text }] : []), ...(images ?? []).map((i) => readImage(i)!).map(({ mime, data }) => ({ type: "image", mimeType: mime, data }))] });
        this.finish(res.stopReason, res.usage);
      } catch (err) {
        if (this.rpc.proc.alive) this.emit({ kind: "error", message: (err as Error).message });
        this.finish(undefined);
      }
    }, () => this.finish(undefined)); // the reason was already shown when opening failed
  }

  slash(name: string, args: string) { this.send(`/${name}${args ? " " + args : ""}`); }

  respond(permissionId: string, decision: PermissionOption["id"]) {
    this.openPermissions.delete(permissionId);
    const res = this.mapper.permissionResponse(permissionId, decision);
    if (res) this.rpc.write(res);
    this.emit({ kind: "permission.resolved", id: permissionId, decision });
  }

  interrupt() {
    if (this.turn === "none") return;
    if (this.turn === "starting") { this.finish("cancelled"); return; } // nothing was sent yet
    this.rpc.write({ method: "session/cancel", params: { sessionId: this.sessionId } });
    // ACP: a stopped turn's open questions are answered "cancelled", or the agent waits on them for ever.
    for (const id of [...this.openPermissions]) {
      this.openPermissions.delete(id);
      const res = this.mapper.permissionResponse(id, "cancel");
      if (res) this.rpc.write(res);
      this.emit({ kind: "permission.resolved", id, decision: "deny" });
    }
    if (this.turn === "self") this.finish("cancelled");
  }

  close() { clearTimeout(this.quiet); this.rpc.close(1500); }
}
