import { clock } from "./budget";
import type { AgentId, DiffHunk } from "./events";
import type { UsageLimits } from "./commands";
import type { Need } from "./together";

export const WAITING_FOR_SPOT = "Waiting for a helper spot.";
export const agents: AgentId[] = ["claude", "codex", "grok", "gemini"];
// Read and plan, ask, edit, run in the workspace, autonomous, unrestricted.
// Unknown settings give no authority. A helper never needs full access by default.
export const ranks: Record<AgentId, Record<string, number>> = {
  claude: { plan: 0, dontAsk: 0, default: 1, acceptEdits: 2, auto: 4, bypassPermissions: 5 },
  codex: { "read-only": 0, auto: 3, full: 5 },
  grok: { plan: 0, dontAsk: 0, default: 1, acceptEdits: 2, auto: 4, bypassPermissions: 5 },
  gemini: { plan: 0, default: 2, "accept-edits": 2, auto: 4, full: 5 },
};
export function rank(agent: AgentId, mode = "default") {
  const table = ranks[agent];
  return Object.hasOwn(table, mode) ? table[mode]! : 0;
}
export function helperMode(agent: AgentId, ceiling: number) {
  // grok agent stdio has no --permission-mode. Don't promise plan mode there.
  if (agent === "grok") return ceiling >= 1 ? "default" : undefined;
  if (agent === "codex") return ceiling >= 3 ? "auto" : "read-only";
  if (agent === "gemini") return ceiling >= 2 ? "default" : "plan";
  return ceiling >= 2 ? "acceptEdits" : ceiling >= 1 ? "default" : "plan";
}
/**
 * What a new helper may do unless the user picks something else: their own setting for that agent, or "auto" when
 * the chat that asks works that way. Never more than that chat may do itself.
 */
export function helperStart(agent: AgentId, ceiling: number, preferred?: string) {
  // "default" is what the setting says when nobody chose anything.
  if (preferred && preferred !== "default" && Object.hasOwn(ranks[agent], preferred) && rank(agent, preferred) <= ceiling && agent !== "grok") return preferred;
  return ceiling >= 4 && (agent === "claude" || agent === "gemini") ? "auto" : helperMode(agent, ceiling);
}
export function usageWarning(usage: Partial<Record<AgentId, UsageLimits>>, agent: AgentId) {
  const near = (a: AgentId) => usage[a]?.windows.find(w => w.usedPct >= 90 && (!w.resetsAt || w.resetsAt * 1000 > Date.now()));
  const window = near(agent);
  if (!window) return;
  const other = agents.find(a => a !== agent && usage[a]?.windows.length && !near(a));
  return `${window.usedPct}% of the ${window.label} limit used${window.resetsAt ? `, resets ${clock(window.resetsAt * 1000)}` : ""}. Try ${other ? "@" + other : "another agent"}.`;
}

export interface Request {
  id: string; project: string; from: string; parentKey?: string; agent: AgentId; task: string;
  /** What it will be called, when the agent asking named it. */
  name?: string;
  model?: string; effort?: string; separate: boolean; ceiling: number; review?: boolean; byUser?: boolean;
  phase: "approval" | "queued" | "starting"; warning?: string;
  /** What the user allowed on the card. */
  mode?: string;
  /** The user's setting for this agent, for helpers they start themselves. */
  preferred?: string;
  at?: number;
  /** A review of another helper's work: that helper's id. It opens in that helper's copy. */
  reviews?: string;
}
/** Names that already mean something else: groups, the user, and helpers without a name of their own ("codex-2"). */
const TAKEN = /^(?:you|all|idle|user|(?:claude|codex|grok|gemini)(?:-\d+)?)$/;
/** A helper's name as others write it: "Voice typing" becomes "voice-typing". Undefined when nothing usable is left. */
export function helperName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const name = v.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^[-0-9]+/, "").slice(0, 24).replace(/-+$/, "");
  return name && !TAKEN.test(name) ? name : undefined;
}

export interface Helper {
  id: string; project: string; from: string; parentKey?: string; handle: string; key?: string;
  agent: AgentId; task: string; cwd: string; branch?: string; review?: boolean; byUser?: boolean; outcome?: string;
  /** The project's commit before and after this helper's work was added, for undoing it. */
  merged?: { from: string; to: string };
  reviews?: string;
  /** What it found, for a review. */
  report?: string;
  /** Its card is put away; its chat, copy and commits stay. "added": by itself, because the work is in the project. */
  closed?: "added" | "user";
  /** Brought back by the user, so it isn't put away by itself again until it gets a new task. */
  kept?: boolean;
  /** Off the list for good, by the user or the agent it worked for. Its chat, copy and commits stay; a new task brings it back. */
  away?: boolean;
  /** When its work was seen to be in the project. */
  addedAt?: number;
  /** Its last report, for the list of past helpers. */
  said?: string;
  record?: HelperRecord;
  removed?: boolean; mode: string; model?: string; effort?: string;
}
/** A helper's work in its separate copy, and whether it can go into the project. */
export interface CopyChanges {
  /** Its commit messages, oldest first. */
  steps: string[];
  files: { path: string; added: number; removed: number; binary?: boolean }[];
  /** The project's branch. */
  into: string;
  state: "none" | "clean" | "conflict" | "unsaved" | "project-busy" | "no-branch";
  /** The files in the way, for conflict, unsaved and project-busy. */
  blocking: string[];
}
/** What stays when a helper's copy is deleted: who it was, what it was asked, what it said and what it changed. */
export interface HelperRecord { steps: string[]; files: CopyChanges["files"]; branch?: string; at: number }
/** A helper in the list of past helpers. */
export interface PastHelper { id: string; handle: string; agent: AgentId; model?: string; project: string; task: string; outcome?: string; report?: string; record?: HelperRecord;
  /** Its copy is still there. `ready`: the clean-up may delete it, now or within a day. */
  copy: boolean; ready?: boolean }
/** Folders any project can make again, so they don't keep a finished copy alive. */
export const REBUILDABLE = ["node_modules", "dist", "out", "build", ".next", "target", "coverage", "__pycache__", ".pytest_cache", ".venv", "venv", ".turbo", ".cache"];
export const TIDY_AFTER = 24 * 3_600_000;

export interface HelperState { requests: Request[]; helpers: Helper[] }

declare module "./together" {
  interface TogetherSettings { helperLimit: number; /** Delete a helper's copy a day after its work reached the project. */ tidyCopies: boolean; /** A crew pauses after this many letters without the user. */ crewLimit: number }
  interface ZooEvents { "helpers:state": HelperState }
  interface ZooCalls {
    "zoo:needs": { in: {}; out: Need[] };
    "helpers:state": { in: {}; out: HelperState };
    "helpers:decide": { in: { id: string; allow: boolean; agent?: AgentId; model?: string; effort?: string; mode?: string; reason?: string }; out: void };
    "helpers:mention": { in: { sessionId: string; handle: string; text: string; preferred?: string }; out: void };
    "helpers:review": { in: { sessionId: string; agent: AgentId; question: string; answer: string }; out: void };
    "helpers:open": { in: { id: string; parent?: boolean }; out: string };
    "helpers:stop": { in: { id: string }; out: void };
    "helpers:continue": { in: { id: string }; out: void };
    "helpers:changes": { in: { id: string }; out: CopyChanges };
    "helpers:diff": { in: { id: string; path: string }; out: { hunks: DiffHunk[]; cut: boolean } };
    /** Another agent reads this helper's work and says what it thinks. */
    "helpers:check": { in: { id: string; sessionId: string; agent: AgentId; model?: string; effort?: string }; out: void };
    /** Hands a review (its id) to the helper it is about. */
    "helpers:sendReview": { in: { id: string }; out: void };
    "helpers:fix": { in: { id: string }; out: void };
    "helpers:undo": { in: { id: string }; out: void };
    /** Puts a helper's card away, or brings it back. Deletes nothing. */
    "helpers:close": { in: { id: string; closed: boolean }; out: void };
    /** Takes put-away helpers off the list. Deletes nothing. */
    "helpers:clear": { in: { ids: string[] }; out: void };
    /** Everyone who isn't on a list any more, or whose copy the clean-up would delete. */
    "helpers:past": { in: {}; out: PastHelper[] };
    "helpers:drop": { in: { id: string }; out: void };
    "helpers:copy": { in: { id: string; action: "show" | "merge" | "remove" }; out: string };
  }
}
