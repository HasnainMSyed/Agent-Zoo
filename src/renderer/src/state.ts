// Turns the AgentEvent stream into transcript items and session status.

import { STOPPED, type AgentEvent, type ArtifactInfo, type DiffHunk, type PermissionOption, type SessionInfo, type ToolKind, type ToolResult } from "@shared/events";
import type { ModelOption, SlashCommand } from "@shared/commands";
import { modelRefusal } from "@shared/model-refused";
import { parseEnvelope } from "@shared/together";

export type MascotState = "idle" | "thinking" | "working" | "waiting" | "done" | "error";

export type Item =
  | { type: "user"; id: string; text: string; images?: string[] }
  | { type: "assistant"; id: string; text: string; streaming: boolean }
  | { type: "thinking"; id: string; text: string; streaming: boolean }
  | { type: "tool"; id: string; tool: ToolKind; name: string; title: string; input: Record<string, unknown>; result?: ToolResult; ok?: boolean; children: Item[]; approval?: PermissionOption["id"]; live?: string; artifact?: ArtifactInfo }
  | { type: "permission"; id: string; toolId?: string; tool: ToolKind; name: string; title: string; reason?: string; input: Record<string, unknown>; options: PermissionOption[]; decision?: PermissionOption["id"]; diff?: DiffHunk[]; question?: boolean; open?: "words" | "several" }
  | { type: "turn"; id: string; ok: boolean; durationMs?: number; error?: string }
  | { type: "error"; id: string; message: string }
  | { type: "notice"; id: string; text: string };

export interface Session {
  info: SessionInfo;
  model?: string;
  items: Item[];
  status: MascotState;
  running: boolean;
  plan: { text: string; status: "pending" | "active" | "done" }[];
  usage?: Extract<AgentEvent, { kind: "usage" }>;
  hooks: number;
  exited: boolean;
  view: "gui" | "terminal";
  /** The view it switches to once the agent has finished. */
  pendingView?: "gui" | "terminal";
  commands: SlashCommand[];
  models: ModelOption[];
  effort?: string;
  title?: string;
  permissionMode?: string; // Claude only
  nativeId?: string;       // the agent's own conversation id
}

export const newSession = (info: SessionInfo): Session => ({ info, nativeId: info.nativeId, items: [], status: "idle", running: false, plan: [], hooks: 0, exited: false, view: "gui", commands: [], models: [] });

/** Finds the list an item belongs in: top level, or inside its parent subagent card. */
function container(items: Item[], parentToolId?: string): Item[] {
  if (!parentToolId) return items;
  const stack = [...items];
  while (stack.length) {
    const it = stack.pop()!;
    if (it.type === "tool") {
      if (it.id === parentToolId) return it.children;
      stack.push(...it.children);
    }
  }
  return items;
}

function find(items: Item[], id: string): Item | undefined {
  for (const it of items) {
    if (it.id === id) return it;
    if (it.type === "tool") { const hit = find(it.children, id); if (hit) return hit; }
  }
  return undefined;
}

let turnSeq = 0;

/** A turn that ended without finishing (stopped, failed, or the agent quit) leaves nothing running or waiting for an answer. */
function settleOpen(items: Item[]) {
  for (const it of items) {
    if (it.type === "permission" && !it.decision) it.decision = "deny";
    if ((it.type === "assistant" || it.type === "thinking") && it.streaming) it.streaming = false;
    if (it.type !== "tool") continue;
    if (it.ok === undefined) { it.ok = false; it.result ??= { kind: "text", text: it.live || "Stopped before it finished." }; }
    settleOpen(it.children);
  }
}

/** Its last turn ended because the user pressed Stop, and nothing has happened since. */
export const wasStopped = (s: Session) => { const last = s.items.at(-1); return !s.running && s.status === "idle" && last?.type === "turn" && last.error === STOPPED; };

/** Mutates the session's item list in place and returns a new top-level object so React re-renders. */
export function apply(s: Session, e: AgentEvent): Session {
  const items = s.items;
  switch (e.kind) {
    case "session.started": return { ...s, model: e.model, nativeId: s.nativeId ?? e.sessionId };
    case "user.message": {
      items.push({ type: "user", id: e.id, text: e.text, ...(e.images && { images: e.images }) });
      // The first message names the session in the sidebar.
      // Letters and reports from other agents don't.
      const title = s.title ?? ((parseEnvelope(e.text) ? "" : e.text.replace(/\s+/g, " ").trim().slice(0, 48)) || undefined);
      return { ...s, items, title };
    }
    case "turn.started": return { ...s, running: true, status: "thinking" };
    case "thinking.delta":
    case "message.delta": {
      const type = e.kind === "thinking.delta" ? "thinking" : "assistant";
      const existing = find(items, e.id);
      if (existing && (existing.type === "assistant" || existing.type === "thinking")) existing.text += e.text;
      else container(items, e.parentToolId).push({ type, id: e.id, text: e.text, streaming: true });
      return { ...s, items, status: !s.running || s.status === "waiting" ? s.status : type === "thinking" ? "thinking" : "working" };
    }
    case "thinking.done":
    case "message.done": {
      const existing = find(items, e.id);
      if (existing && (existing.type === "assistant" || existing.type === "thinking")) { existing.text = e.text; existing.streaming = false; }
      else if (e.text) container(items, e.parentToolId).push({ type: e.kind === "thinking.done" ? "thinking" : "assistant", id: e.id, text: e.text, streaming: false });
      return { ...s, items };
    }
    case "tool.started": {
      if (!find(items, e.id)) container(items, e.parentToolId).push({ type: "tool", id: e.id, tool: e.tool, name: e.name, title: e.title, input: e.input, children: [], ...(e.artifact ? { artifact: e.artifact } : {}) });
      return { ...s, items, status: !s.running || s.status === "waiting" ? s.status : "working" };
    }
    case "tool.output": {
      const t = find(items, e.id);
      if (t?.type === "tool") t.live = ((t.live ?? "") + e.chunk).slice(-20000);
      return { ...s, items };
    }
    case "tool.finished": {
      const t = find(items, e.id);
      if (t?.type === "tool") { t.result = e.result; t.ok = e.ok; if (e.artifact) t.artifact = e.artifact; }
      return { ...s, items };
    }
    case "permission.request":
      items.push({ type: "permission", id: e.id, toolId: e.toolId, tool: e.tool, name: e.name, title: e.title, reason: e.reason, input: e.input, options: e.options, diff: e.diff, question: e.question, open: e.open });
      return { ...s, items, status: "waiting" };
    case "permission.resolved": {
      const p = find(items, e.id);
      if (p?.type === "permission") {
        p.decision = e.decision;
        // Once answered, the decision becomes a badge on its tool card instead of a separate line.
        const tool = p.toolId ? find(items, p.toolId) : undefined;
        if (tool?.type === "tool" && !p.question) {
          tool.approval = e.decision;
          const at = items.indexOf(p);
          if (at >= 0) items.splice(at, 1);
        }
      }
      const stillWaiting = items.some((it) => it.type === "permission" && !it.decision);
      return { ...s, items, status: stillWaiting ? "waiting" : s.running ? "working" : "idle" };
    }
    case "plan.updated": return { ...s, plan: e.items };
    case "hook": return e.phase === "started" ? { ...s, hooks: s.hooks + 1 } : s;
    case "usage": return { ...s, usage: e };
    case "turn.done":
      if (!e.ok) settleOpen(items);
      // Claude only says at the end that it won't run the model; Codex says it twice. One card either way.
      if (!e.ok && modelRefusal(e.error)) {
        const last = items.at(-1);
        if (!(last?.type === "error" && modelRefusal(last.message))) items.push({ type: "error", id: `err-${++turnSeq}`, message: e.error! });
        e = { ...e, error: undefined };
      }
      items.push({ type: "turn", id: `turn-${++turnSeq}`, ok: e.ok, durationMs: e.durationMs, error: e.error });
      return { ...s, items, running: false, status: e.ok ? "done" : e.error === STOPPED ? "idle" : "error" };
    case "error":
      items.push({ type: "error", id: `err-${++turnSeq}`, message: e.message });
      return { ...s, items, status: "error" };
    case "exited":
      settleOpen(items);
      return { ...s, exited: true, running: false, status: e.code ? "error" : s.status };
    case "view":
      // A fresh process takes over in either direction, so the old one's end state is cleared.
      return { ...s, view: e.view, pendingView: undefined, exited: false, running: false, status: "idle" };
    case "view.pending": return { ...s, pendingView: e.view ?? undefined };
    case "notice":
      items.push({ type: "notice", id: `notice-${++turnSeq}`, text: e.text });
      return { ...s, items };
    case "history": {
      // Rebuild the transcript from the agent's saved copy, then settle: nothing is running.
      let next: Session = { ...s, items: [], plan: [] };
      for (const ev of e.events) next = apply(next, ev);
      // A saved conversation is finished: tools whose end wasn't recorded aren't still running.
      const settle = (list: Item[]) => list.forEach((it) => {
        if (it.type !== "tool") return;
        if (it.ok === undefined) { it.ok = true; it.result ??= { kind: "text", text: it.live || "Finished earlier; its output wasn't saved." }; }
        settle(it.children);
      });
      settle(next.items);
      return { ...next, status: "idle", running: false };
    }
    case "commands": return { ...s, commands: e.commands };
    case "mode": return { ...s, permissionMode: e.mode };
    case "limits": return s; // kept by the app-wide usage store, not per session
    case "models":
      // An empty list only updates the current choice (Codex sends this after a change).
      return { ...s, models: e.models.length ? e.models : s.models, model: e.current ?? s.model, effort: e.effort ?? s.effort };
  }
}
