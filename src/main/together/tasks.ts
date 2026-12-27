// The task board. Every change happens in one synchronous step, so two agents claiming the same
// task can never both get it.

import { isAbsolute, resolve } from "node:path";
import { TASK_STATUSES, TASK_TITLE_MAX, type Task, type TaskStatus } from "@shared/tasks";
import type { Person } from "@shared/together";
import type { ZooCore } from "./core";

interface Board { next: number; tasks: Task[] }

const MAX_TASKS = 500;
const MAX_DEPENDENCIES = 50;

function cleanTitle(v: unknown): string {
  if (typeof v !== "string") throw new Error("The title must be text.");
  const title = v.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (!title) throw new Error("A task needs a title.");
  if (title.length > TASK_TITLE_MAX) throw new Error(`A title can be ${TASK_TITLE_MAX} characters at most.`);
  return title;
}

function cleanStatus(v: unknown): TaskStatus {
  if (!TASK_STATUSES.includes(v as TaskStatus)) throw new Error(`The status must be one of: ${TASK_STATUSES.join(", ")}.`);
  return v as TaskStatus;
}

function cleanProject(v: unknown): string {
  if (typeof v !== "string" || !isAbsolute(v)) throw new Error("The project folder is missing.");
  return resolve(v);
}

export function addTasks(core: ZooCore) {
  const boards = core.store<Record<string, Board>>("tasks", {});
  const board = (project: string): Board => (boards.value[project] ??= { next: 1, tasks: [] });

  function taskIn(project: string, id: unknown): Task {
    if (typeof id !== "string") throw new Error("Give the task's id, such as t1.");
    const task = boards.value[project]?.tasks.find((t) => t.id === id);
    if (!task) throw new Error(`There is no task ${id.slice(0, 40)} on this board.`);
    return task;
  }

  /** Follows renames, and remembers the lasting identity once the agent has one. */
  function refresh(project: string) {
    let changed = false;
    for (const t of boards.value[project]?.tasks ?? []) {
      if (!t.assignee) continue;
      const p = t.assigneeKey ? core.byKey(t.assigneeKey) : core.find(project, t.assignee);
      if (!p) continue;
      if (p.handle !== t.assignee || (p.key && p.key !== t.assigneeKey)) changed = true;
      t.assignee = p.handle;
      if (p.key) t.assigneeKey = p.key;
    }
    if (changed) boards.save();
  }

  const list = (project: string): Task[] => { refresh(project); return structuredClone(boards.value[project]?.tasks ?? []); };

  function changed(project: string) {
    boards.save();
    core.tell("tasks:changed", { project, tasks: list(project) });
  }

  function assigneeFor(project: string, v: unknown): Pick<Task, "assignee" | "assigneeKey"> {
    if (v === null || v === "") return { assignee: undefined, assigneeKey: undefined };
    if (typeof v !== "string") throw new Error("The assignee must be a name, or null for nobody.");
    const p = core.find(project, v);
    if (!p) throw new Error(`Nobody here is called ${v.slice(0, 40)}.`);
    return { assignee: p.handle, assigneeKey: p.key };
  }

  /** `self` is the task being changed; a new task has none yet, so it can't close a circle. */
  function dependenciesFor(project: string, v: unknown, self?: string): string[] {
    if (!Array.isArray(v)) throw new Error("Dependencies must be a list of task ids.");
    if (v.length > MAX_DEPENDENCIES) throw new Error(`A task can wait for ${MAX_DEPENDENCIES} others at most.`);
    const ids = [...new Set(v.map((id) => taskIn(project, id).id))];
    if (!self) return ids;
    const seen = new Set<string>(), todo = [...ids];
    while (todo.length) {
      const id = todo.pop()!;
      if (id === self) throw new Error("Those dependencies would go in a circle.");
      if (seen.has(id)) continue;
      seen.add(id);
      todo.push(...taskIn(project, id).dependencies);
    }
    return ids;
  }

  const unfinished = (project: string, ids: string[]) => ids.filter((id) => taskIn(project, id).status !== "done");
  const holds = (t: Task, p: Person) => (t.assigneeKey ? t.assigneeKey === p.key : t.assignee === p.handle);

  function add(project: string, input: { title?: unknown; assignee?: unknown; dependencies?: unknown }): Task {
    const title = cleanTitle(input.title);
    const who = input.assignee === undefined ? {} : assigneeFor(project, input.assignee);
    const dependencies = input.dependencies === undefined ? [] : dependenciesFor(project, input.dependencies);
    const b = board(project);
    if (b.tasks.length >= MAX_TASKS) throw new Error("The board is full. Delete some finished tasks first.");
    const now = Date.now();
    const task: Task = { id: `t${b.next++}`, title, status: "todo", ...who, dependencies, createdAt: now, updatedAt: now };
    b.tasks.push(task);
    changed(project);
    return structuredClone(task);
  }

  /** `by` is the agent making the change; the user has no such limits. */
  function update(project: string, input: { id?: unknown; title?: unknown; status?: unknown; assignee?: unknown; dependencies?: unknown }, by?: Person): Task {
    refresh(project);
    const task = taskIn(project, input.id);
    if (by && task.status === "doing" && task.assignee && !holds(task, by)) throw new Error(`${task.assignee} is working on ${task.id}. Ask them or the user.`);
    // Check everything before changing anything.
    const next: Partial<Task> = {};
    if (input.title !== undefined) next.title = cleanTitle(input.title);
    if (input.status !== undefined) next.status = cleanStatus(input.status);
    if (input.assignee !== undefined) Object.assign(next, assigneeFor(project, input.assignee));
    if (input.dependencies !== undefined) next.dependencies = dependenciesFor(project, input.dependencies, task.id);
    if (!Object.keys(next).length) throw new Error("Say what to change: title, status, assignee or dependencies.");
    if (by && next.status && next.status !== "todo") {
      const waiting = unfinished(project, next.dependencies ?? task.dependencies);
      if (waiting.length) throw new Error(`${task.id} is waiting for ${waiting.join(", ")}.`);
      // Starting a task nobody has is the same as claiming it.
      if (next.status === "doing" && !("assignee" in next ? next.assignee : task.assignee)) Object.assign(next, { assignee: by.handle, assigneeKey: by.key });
    }
    Object.assign(task, next, { updatedAt: Date.now() });
    changed(project);
    return structuredClone(task);
  }

  function claim(project: string, id: unknown, by: Person): Task {
    refresh(project);
    const task = taskIn(project, id);
    if (task.status === "done") throw new Error(`${task.id} is already done.`);
    if (task.assignee && !holds(task, by)) throw new Error(`${task.id} already belongs to ${task.assignee}.`);
    const waiting = unfinished(project, task.dependencies);
    if (waiting.length) throw new Error(`${task.id} is waiting for ${waiting.join(", ")}.`);
    Object.assign(task, { assignee: by.handle, assigneeKey: by.key, status: "doing", updatedAt: Date.now() });
    changed(project);
    return structuredClone(task);
  }

  function remove(project: string, id: unknown) {
    const task = taskIn(project, id);
    const b = board(project);
    b.tasks = b.tasks.filter((t) => t !== task);
    for (const t of b.tasks) t.dependencies = t.dependencies.filter((d) => d !== task.id);
    changed(project);
  }

  core.handle("tasks:list", ({ project }) => list(cleanProject(project)));
  core.handle("tasks:add", (input) => add(cleanProject(input.project), input));
  core.handle("tasks:update", (input) => update(cleanProject(input.project), input));
  core.handle("tasks:delete", ({ project, id }) => remove(cleanProject(project), id));

  const line = (project: string, t: Task) => {
    const waiting = t.status === "done" ? [] : unfinished(project, t.dependencies);
    const needs = t.dependencies.length ? ` (needs ${t.dependencies.join(", ")}${waiting.length ? `; waiting for ${waiting.join(", ")}` : ""})` : "";
    return `${t.id} [${t.status}] ${t.assignee ?? "nobody"}: ${t.title}${needs}`;
  };

  core.tool({
    name: "zoo_tasks",
    description: "The task board this project's agents share with the user. action \"list\" shows it. \"add\" creates a task (title, optional assignee and dependencies). \"claim\" takes a task for yourself before you work on it, so nobody else does the same work (id). \"update\" changes one (id, plus title, status, assignee or dependencies). Mark your task done when you finish it.",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add", "update", "claim"] },
        id: { type: "string", description: "Task id, such as t1. For update and claim." },
        title: { type: "string", maxLength: TASK_TITLE_MAX },
        status: { type: "string", enum: [...TASK_STATUSES], description: "For update." },
        assignee: { type: ["string", "null"], description: "A name from this project, or null for nobody." },
        dependencies: { type: "array", items: { type: "string" }, maxItems: MAX_DEPENDENCIES, description: "Ids of tasks that have to be done first. Replaces the old list." },
      },
      required: ["action"],
    },
    run(args, ctx) {
      const me = core.me(ctx.caller);
      if (!me) throw new Error("Your session isn't open.");
      const project = me.project;
      if (args.action === "list") {
        const tasks = list(project);
        return tasks.length ? `You are ${me.handle}.\n${tasks.map((t) => line(project, t)).join("\n")}` : "The task board is empty.";
      }
      if (args.action === "add") return `Added ${line(project, add(project, args))}`;
      if (args.action === "claim") return `Yours now: ${line(project, claim(project, args.id, me))}`;
      if (args.action === "update") return `Changed ${line(project, update(project, args, me))}`;
      throw new Error("The action must be list, add, update or claim.");
    },
  });
}
