// Claude and Grok start working again by themselves when a background command finishes. That must look like
// any other turn: Stop is there, it stops, and it reads "Stopped" rather than an error.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AgentEvent } from "../src/shared/events";
import { ClaudeSession } from "../src/main/adapters/claude";
import { GrokSession } from "../src/main/adapters/grok";
import { SessionManager } from "../src/main/session-manager";
import { apply, newSession, wasStopped } from "../src/renderer/src/state";

const dirs: string[] = [], open: { close(): void }[] = [];
afterEach(() => { open.splice(0).forEach((s) => s.close()); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })); });

/** A pretend agent: `body` answers each message `m`, writing with w(). */
function agent(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "zoo-self-")); dirs.push(dir);
  const file = join(dir, "agent.cjs");
  writeFileSync(file, `#!${process.execPath}\nconst w = (o) => process.stdout.write(JSON.stringify(o) + "\\n");\nprocess.stdin.on("end", () => process.exit(0));\nrequire("node:readline").createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); ${body} });\n`);
  chmodSync(file, 0o755);
  return file;
}
const GROK = `
  const note = (method, update, sessionId = "s1") => w({ jsonrpc: "2.0", method, params: { sessionId, update } });
  const say = (text) => note("session/update", { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const over = (id) => note("_x.ai/session_notification", { sessionUpdate: "turn_completed", stop_reason: "end_turn", usage: {} }, id);
  if (m.method === "initialize") w({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") w({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/prompt") {
    say("Started it."); over(); w({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } });
    setTimeout(() => say("It finished"), 40); setTimeout(() => over("a-subagent"), 80); setTimeout(() => { say(", all good."); over(); }, 160);
  }`;
const CLAUDE = `
  const ev = (event, parent) => w({ type: "stream_event", parent_tool_use_id: parent, event });
  const say = (text, parent = null) => { ev({ type: "message_start", message: { id: "m" + Math.random() } }, parent); ev({ type: "content_block_start", index: 0, content_block: { type: "text" } }, parent); ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent); ev({ type: "content_block_stop", index: 0 }, parent); };
  const over = () => w({ type: "result", subtype: "success", is_error: false, result: "" });
  if (m.type === "user") { say("Started it."); over(); setTimeout(() => say("subagent talk", "tool-1"), 30); setTimeout(() => say("It finished."), 80); setTimeout(over, 160); }`;

for (const [name, body] of [["Grok", GROK], ["Claude", CLAUDE]] as const) {
  it(`${name}: carrying on by itself is a turn of its own, started and ended once`, async () => {
    const events: AgentEvent[] = [], bin = agent(body), emit = (e: AgentEvent) => { events.push(e); };
    const s = name === "Grok" ? new GrokSession(tmpdir(), emit, undefined, {}, bin) : new ClaudeSession(tmpdir(), emit, { sessionId: "x", resume: false }, bin);
    open.push(s);
    s.send("Do it in the background");
    const turns = () => events.filter((e) => e.kind === "turn.started" || e.kind === "turn.done").map((e) => e.kind);
    for (let i = 0; i < 200 && turns().length < 4; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 150));
    expect(turns()).toEqual(["turn.started", "turn.done", "turn.started", "turn.done"]);
    const at = (k: string, from = 0) => events.findIndex((e, i) => i >= from && e.kind === k);
    const second = at("turn.started", at("turn.done"));
    expect(events.slice(second).some((e) => e.kind === "message.delta" || e.kind === "message.done")).toBe(true);
  });
}

it("a turn the user stopped says so, whatever the agent calls it; a real failure doesn't", () => {
  const told: AgentEvent[] = [];
  const m = new SessionManager({ event: (_id, e) => told.push(e), termData: () => {}, limits: () => {} });
  const entry: any = { info: { id: "s", agent: "codex", cwd: "/", title: "t" }, view: "gui", gen: 0, running: false, exited: false, asks: new Set(), steps: new Set(), agent: { interrupt() {} } };
  (m as any).sessions.set("s", entry);
  const emit = (m as any).emitFor(entry), end = () => {
    let s = newSession(entry.info); for (const e of told.splice(0)) s = apply(s, e); return s;
  };
  emit({ kind: "turn.started" }); m.command("s", { kind: "interrupt" }); emit({ kind: "turn.done", ok: false, error: "interrupted" });
  const stopped = end();
  expect(stopped).toMatchObject({ running: false, status: "idle" });
  expect(wasStopped(stopped)).toBe(true);
  emit({ kind: "turn.started" }); emit({ kind: "turn.done", ok: false, error: "overloaded" });
  const failed = end();
  expect(failed.status).toBe("error");
  expect(wasStopped(failed)).toBe(false);
});

it("a refused model change isn't kept for the next start", () => {
  const m = new SessionManager({ event: () => {} } as never) as unknown as { setModel(e: object, model?: string, effort?: string): void };
  const claude = { info: { id: "a", agent: "claude" }, running: true, agent: {}, model: "opus", effort: "low", gen: 0 };
  expect(() => m.setModel(claude, "sonnet", "max")).toThrow(/Wait for the agent/);
  expect(claude).toMatchObject({ model: "opus", effort: "low", gen: 0 });
  const codex = { ...claude, agent: { setModel: (_: string, effort: string) => { if (effort === "max") throw new Error("no"); } } };
  expect(() => m.setModel(codex, undefined, "max")).toThrow("no");
  expect(codex.effort).toBe("low");
  m.setModel(codex, undefined, "high");
  expect(codex.effort).toBe("high");
});
