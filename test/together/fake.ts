// A ZooCore on top of pretend agents, for testing features without starting any.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionInfo } from "../../src/shared/events";
import { ZooCore, type OpenOptions, type Sessions } from "../../src/main/together/core";

export function fakeZoo(keep?: string, add: (core: ZooCore) => void = () => {}) {
  const dir = keep ?? mkdtempSync(join(tmpdir(), "zoo-"));
  const sent: [string, string][] = [];
  const told: [string, any][] = [];
  const commands: [string, any][] = [];
  const opened: OpenOptions[] = [];
  const state = new Map<string, { info: SessionInfo; view: "gui" | "terminal"; running: boolean; exited: boolean; nativeId?: string; model?: string; effort?: string; permissionMode?: string }>();
  let n = 0;
  const emit = (id: string, e: AgentEvent) => {
    const s = state.get(id)!;
    if (e.kind === "turn.started") s.running = true;
    if (e.kind === "turn.done" || e.kind === "exited") s.running = false;
    if (e.kind === "exited") s.exited = true;
    core.onEvent(id, e);
  };
  const sessions: Sessions = {
    open(o) {
      const info: SessionInfo = { id: `s${++n}-${Math.random().toString(36).slice(2, 7)}`, agent: o.agent, cwd: o.cwd, title: o.title ?? "Untitled" };
      state.set(info.id, { info, view: "gui", running: false, exited: false, nativeId: o.resumeId ?? `native-${info.id}`, model: o.model, effort: o.effort, permissionMode: o.permissionMode });
      opened.push(o);
      core.onOpen(info, o);
      return info;
    },
    command(id, cmd) {
      commands.push([id, cmd]);
      if (cmd.kind === "send") { sent.push([id, cmd.text]); emit(id, { kind: "user.message", id: `m${++n}`, text: cmd.text }); emit(id, { kind: "turn.started" }); }
      if (cmd.kind === "interrupt" && state.get(id)?.running) emit(id, { kind: "turn.done", ok: false, error: "Stopped" });
    },
    close(id) { state.delete(id); core.onClose(id); },
    state: (id) => state.get(id),
  };
  const core = new ZooCore(dir, sessions, (name, payload) => told.push([name, structuredClone(payload)]));
  add(core);
  return {
    core, dir, sent, told, commands, opened, state, emit,
    /** The agent starts working. */
    start: (id: string) => emit(id, { kind: "turn.started" }),
    /** The agent says something and finishes its turn. */
    finish(id: string, text?: string, ok = true) { if (text) emit(id, { kind: "message.done", id: `m${++n}`, text }); emit(id, { kind: "turn.done", ok }); },
    /** The user sends a message and the agent answers. */
    turn(id: string, text: string, answer = "ok") { sessions.command(id, { kind: "send", text }); core.onUser(id, { kind: "send", text }); this.finish(id, answer); },
    /** Runs a tool as if that session's agent called it. */
    tool: async (id: string, name: string, args: Record<string, unknown> = {}) => (await (core.mcp as any).answer({ id: 1, method: "tools/call", params: { name, arguments: args } }, { caller: id, signal: new AbortController().signal })).result as { content: { text: string }[]; isError?: boolean },
    settle: () => new Promise((r) => setTimeout(r, 80)),
    end() { core.shutdown(); if (!keep) rmSync(dir, { recursive: true, force: true }); },
  };
}
