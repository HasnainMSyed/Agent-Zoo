// The normalized event model every agent adapter emits. See PLAN.md §3.

import type { ModelOption, SlashCommand, UsageLimits } from "./commands";

export type AgentId = "claude" | "codex" | "grok" | "gemini";
export type ToolKind = "shell" | "edit" | "read" | "search" | "web" | "subagent" | "todo" | "mcp" | "other";

export interface ArtifactInfo {
  path: string;
  title: string;
  summary?: string;
  requestFeedback?: boolean;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: string[]; // each line starts with " ", "-" or "+"
}

export type ToolResult =
  | { kind: "shell"; stdout: string; stderr: string; interrupted?: boolean }
  | { kind: "edit"; filePath: string; hunks: DiffHunk[] }
  | { kind: "read"; filePath: string; content: string; startLine: number; numLines: number; totalLines: number }
  | { kind: "text"; text: string };

export interface PermissionOption {
  /** "choice:…" is one of several answers the agent offers to its own question. "choice:=words" is an answer in words. */
  id: "allow" | "allow_always" | "deny" | `choice:${string}`;
  label: string;
  /** What picking it means, for answers to a question. */
  about?: string;
}

export type AgentEvent =
  | { kind: "session.started"; agent: AgentId; sessionId: string; model: string; cwd: string }
  | { kind: "user.message"; id: string; text: string; /** Pictures, as data URLs. */ images?: string[] }
  | { kind: "message.delta"; id: string; text: string; parentToolId?: string }
  | { kind: "message.done"; id: string; text: string; parentToolId?: string }
  | { kind: "thinking.delta"; id: string; text: string; parentToolId?: string }
  | { kind: "thinking.done"; id: string; text: string; parentToolId?: string }
  | { kind: "tool.started"; id: string; tool: ToolKind; name: string; title: string; input: Record<string, unknown>; parentToolId?: string; artifact?: ArtifactInfo }
  | { kind: "tool.output"; id: string; chunk: string }
  | { kind: "tool.finished"; id: string; ok: boolean; result: ToolResult; artifact?: ArtifactInfo }
  | { kind: "permission.request"; id: string; toolId?: string; tool: ToolKind; name: string; title: string; reason?: string; input: Record<string, unknown>; options: PermissionOption[]; diff?: DiffHunk[]; question?: boolean;
    /** The answer may also be in your own words, or be several of the options ("choice:=A, B"). */
    open?: "words" | "several" }
  | { kind: "permission.resolved"; id: string; decision: PermissionOption["id"] }
  | { kind: "plan.updated"; items: { text: string; status: "pending" | "active" | "done" }[] }
  | { kind: "hook"; name: string; phase: "started" | "finished"; ok?: boolean }
  | { kind: "usage"; costUsd?: number; inputTokens: number; outputTokens: number; contextWindow?: number; contextUsed?: number }
  | { kind: "turn.started" }
  | { kind: "turn.done"; ok: boolean; durationMs?: number; error?: string }
  | { kind: "error"; message: string }
  | { kind: "commands"; commands: SlashCommand[] }
  /** Partial: fields present replace the cached ones; windows replace by label. */
  | { kind: "limits"; limits: Partial<UsageLimits> & { agent: UsageLimits["agent"] } }
  | { kind: "models"; models: ModelOption[]; current?: string; effort?: string }
  | { kind: "view"; view: "gui" | "terminal" }
  /** A switch of view that waits for the agent to finish (null: no longer waiting). */
  | { kind: "view.pending"; view: "gui" | "terminal" | null }
  /** The full saved conversation; replaces the Chat transcript so it matches the agent exactly. */
  | { kind: "history"; events: AgentEvent[] }
  | { kind: "notice"; text: string }
  /** Claude's permission mode (default, acceptEdits, plan, ...), when it starts or changes. */
  | { kind: "mode"; mode: string }
  | { kind: "exited"; code: number | null };

/** Commands the UI sends to an agent session. */
export type SessionCommand =
  | { kind: "send"; text: string; images?: string[] }
  | { kind: "permission"; id: string; decision: PermissionOption["id"] }
  | { kind: "interrupt" }
  | { kind: "slash"; name: string; args: string }
  | { kind: "setModel"; model?: string; effort?: string };

export interface SessionInfo {
  id: string; // GUI-side id
  agent: AgentId;
  cwd: string;
  title: string;
  nativeId?: string; // the agent's own conversation id, when known up front (Claude, resumed sessions)
  handle?: string;   // the name other agents write to, e.g. "codex-2" (see shared/together.ts)
  project?: string;  // the project it belongs to; differs from cwd when it works in a separate copy
  parentId?: string; // GUI id of the session that started it
  sideChat?: boolean; // temporary side chat; stays out of the sidebar unless kept
  cloud?: string;    // a Claude cloud session, attached in the Terminal view only
}

/** What a turn's `error` says when it ended because someone pressed Stop. */
export const STOPPED = "Stopped";
