// The task board: one list per project, shared by the user and the agents working there.

import "./together";

export const TASK_STATUSES = ["todo", "doing", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { todo: "To do", doing: "Doing", done: "Done" };
export const TASK_TITLE_MAX = 200;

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
}

export interface TaskChange {
  title?: string;
  status?: TaskStatus;
  assignee?: string | null; // null or "" takes it away
  dependencies?: string[];
}

declare module "./together" {
  interface ZooCalls {
    "tasks:list": { in: { project: string }; out: Task[] };
    "tasks:add": { in: { project: string; title: string; assignee?: string | null; dependencies?: string[] }; out: Task };
    "tasks:update": { in: { project: string; id: string } & TaskChange; out: Task };
    "tasks:delete": { in: { project: string; id: string }; out: void };
  }
  interface ZooEvents {
    "tasks:changed": { project: string; tasks: Task[] };
  }
}
