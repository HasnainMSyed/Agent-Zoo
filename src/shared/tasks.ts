// The task board: one list per project, shared by the user and the agents working there.
// Problems live on it too: things noticed while using a project, collected so they can be handed
// to an agent together and fixed in one version.

import "./together";

export const TASK_STATUSES = ["todo", "doing", "check", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { todo: "To do", doing: "Doing", check: "Ready to check", done: "Done" };
export const TASK_TITLE_MAX = 200;
export const TASK_DETAILS_MAX = 8000;
export const PROBLEM_PICTURES = 4;
export const PROBLEM_LEVELS = ["urgent", "normal", "later"] as const;
export type ProblemLevel = (typeof PROBLEM_LEVELS)[number];

/** What was written in one go: the first line is the title, the rest the details. A long line is kept whole. */
export function splitNote(text: string): { title: string; details?: string } {
  const all = text.trim(), at = all.indexOf("\n");
  const first = (at < 0 ? all : all.slice(0, at)).trim(), rest = at < 0 ? "" : all.slice(at + 1).trim();
  if (first.length <= TASK_TITLE_MAX) return { title: first, ...(rest && { details: rest }) };
  return { title: `${first.slice(0, TASK_TITLE_MAX - 60).replace(/\s+\S*$/, "")}…`, details: all };
}

const RANK: Record<ProblemLevel, number> = { urgent: 0, normal: 1, later: 2 };
/** Urgent first, "later" last, and otherwise the order they were written down in. */
export const byUrgency = <T extends Pick<Task, "level" | "createdAt">>(list: T[]): T[] =>
  [...list].sort((a, b) => RANK[a.level ?? "normal"] - RANK[b.level ?? "normal"] || a.createdAt - b.createdAt);

export interface Task {
  id: string; // "t1": short, so an agent can repeat it
  title: string;
  status: TaskStatus;
  /** Handle of whoever it's given to. */
  assignee?: string;
  /** The same person's lasting identity, once known. */
  assigneeKey?: string;
  /** Ids of tasks that have to be done first. */
  dependencies: string[];
  createdAt: number;
  updatedAt: number;
  /** Something the user noticed, rather than a step of a plan. Only the user closes it. */
  problem?: true;
  level?: ProblemLevel; // left out when normal
  details?: string;
  /** File names in the app's data folder; see tasks:pictures. */
  pictures?: string[];
  /** The agent that wrote it down; left out when the user did. */
  by?: string;
}

export interface TaskChange {
  title?: string;
  status?: TaskStatus;
  assignee?: string | null; // null or "" takes it away
  dependencies?: string[];
  details?: string;
  level?: ProblemLevel;
}

declare module "./together" {
  interface ZooCalls {
    "tasks:list": { in: { project: string }; out: Task[] };
    "tasks:add": { in: { project: string; title: string; assignee?: string | null; dependencies?: string[]; problem?: boolean; details?: string; level?: ProblemLevel; pictures?: string[] }; out: Task };
    /** A problem's pictures, as data URLs. */
    "tasks:pictures": { in: { project: string; id: string }; out: string[] };
    /** Gives several problems to an open session in one message. */
    "tasks:handover": { in: { project: string; ids: string[]; sessionId: string }; out: void };
    "tasks:update": { in: { project: string; id: string } & TaskChange; out: Task };
    "tasks:delete": { in: { project: string; id: string }; out: void };
  }
  interface ZooEvents {
    "tasks:changed": { project: string; tasks: Task[] };
  }
}
