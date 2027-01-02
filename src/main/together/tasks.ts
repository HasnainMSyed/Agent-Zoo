// The task board. Every change happens in one synchronous step, so two agents claiming the same
// task can never both get it.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { MAX_IMAGES, checkImages, imageUrl, readImage } from "@shared/images";
import { PROBLEM_LEVELS, PROBLEM_PICTURES, TASK_DETAILS_MAX, TASK_STATUSES, TASK_TITLE_MAX, byUrgency, type ProblemLevel, type Task, type TaskStatus } from "@shared/tasks";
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

function cleanDetails(v: unknown): string | undefined {
  if (typeof v !== "string") throw new Error("The details must be text.");
  const text = v.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "").trim();
  if (text.length > TASK_DETAILS_MAX) throw new Error(`The details can be ${TASK_DETAILS_MAX} characters at most.`);
  return text || undefined;
}

/** Undefined for "normal", which isn't kept. */
function cleanLevel(v: unknown): ProblemLevel | undefined {
  if (!PROBLEM_LEVELS.includes(v as ProblemLevel)) throw new Error(`The level must be one of: ${PROBLEM_LEVELS.join(", ")}.`);
  return v === "normal" ? undefined : (v as ProblemLevel);
}

function cleanProject(v: unknown): string {
  if (typeof v !== "string" || !isAbsolute(v)) throw new Error("The project folder is missing.");
  return resolve(v);
}

/** What an agent gets when the user hands it problems: everything it needs, and how they're closed. */
export function handoverText(list: Task[], pictureCount: (t: Task) => number): string {
  let shown = 0;
  const items = list.map((t, i) => {
    const n = pictureCount(t), from = shown + 1;
    shown += n;
    const notes = [t.level, t.by && `written down by ${t.by}, not by me`, n && (n === 1 ? `picture ${from}` : `pictures ${from} to ${shown}`), (t.pictures?.length ?? 0) > n && "has more pictures than fit here, ask me"].filter(Boolean);
    return `${i + 1}. ${t.id}${notes.length ? ` (${notes.join("; ")})` : ""}: ${t.title}${t.details ? `\n${t.details.replace(/^/gm, "   ")}` : ""}`;
  });
  return `${list.length === 1 ? "Please work on this problem" : `Please work on these ${list.length} problems together, as one version`}. ${list.length === 1 ? "It's" : "They're"} on this project's problem list.

${items.join("\n\n")}

${list.length === 1 ? "" : "Read them all first and tell me in a few lines which belong together and, if it would help, which could go to helpers side by side. Then start.\n"}When one is fixed and you've checked it, mark it done with zoo_tasks. It then waits for me to try it, and I close it myself. If one is unclear, or isn't a problem after all, say so instead of guessing.
Finish with a short "what's new" list in plain words.`;
}

export function addTasks(core: ZooCore) {
  const folder = join(core.dir, "problem-pictures");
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

  // A problem that only waits for the user's own check doesn't hold up the next one.
  const unfinished = (project: string, ids: string[]) => ids.filter((id) => !["check", "done"].includes(taskIn(project, id).status));

  /** Pictures are big, so they're files beside the board instead of text in it. */
  function keepPictures(v: unknown): string[] {
    const list = checkImages(v) ?? [];
    if (list.length > PROBLEM_PICTURES) throw new Error(`Add at most ${PROBLEM_PICTURES} pictures.`);
    if (list.length) mkdirSync(folder, { recursive: true, mode: 0o700 });
    return list.map((url) => {
      const { mime, data } = readImage(url)!, name = `${randomBytes(12).toString("hex")}.${mime.slice(6)}`;
      writeFileSync(join(folder, name), Buffer.from(data, "base64"), { mode: 0o600 });
      return name;
    });
  }
  function picturesOf(t: Task): string[] {
    return (t.pictures ?? []).flatMap((name) => {
      try { return imageUrl(`image/${name.split(".").pop()}`, readFileSync(join(folder, basename(name))).toString("base64")) ?? []; } catch { return []; }
    });
  }
  const holds = (t: Task, p: Person) => (t.assigneeKey ? t.assigneeKey === p.key : t.assignee === p.handle);

  function add(project: string, input: { title?: unknown; assignee?: unknown; dependencies?: unknown; problem?: unknown; details?: unknown; level?: unknown; pictures?: unknown }, by?: Person): Task {
    const title = cleanTitle(input.title);
    const who = input.assignee === undefined ? {} : assigneeFor(project, input.assignee);
    const dependencies = input.dependencies === undefined ? [] : dependenciesFor(project, input.dependencies);
    const details = input.details === undefined ? undefined : cleanDetails(input.details);
    const level = input.level === undefined ? undefined : cleanLevel(input.level);
    const b = board(project);
    if (b.tasks.length >= MAX_TASKS) throw new Error("The board is full. Delete some finished tasks first.");
    const now = Date.now();
    const task: Task = { id: `t${b.next++}`, title, status: "todo", ...who, dependencies, createdAt: now, updatedAt: now,
      ...(input.problem === true && { problem: true as const, ...(by && { by: by.handle }) }), ...(details && { details }), ...(level && { level }) };
    // Agents describe things in words; only the user adds pictures. Last, so a refused task leaves no files.
    const pictures = by ? [] : keepPictures(input.pictures);
    if (pictures.length) task.pictures = pictures;
    b.tasks.push(task);
    changed(project);
    return structuredClone(task);
  }

  /** `by` is the agent making the change; the user has no such limits. */
  function update(project: string, input: { id?: unknown; title?: unknown; status?: unknown; assignee?: unknown; dependencies?: unknown; details?: unknown; level?: unknown }, by?: Person): Task {
    refresh(project);
    const task = taskIn(project, input.id);
    if (by && task.status === "doing" && task.assignee && !holds(task, by)) throw new Error(`${task.assignee} is working on ${task.id}. Ask them or the user.`);
    // Check everything before changing anything.
    const next: Partial<Task> = {};
    if (input.title !== undefined) next.title = cleanTitle(input.title);
    if (input.status !== undefined) next.status = cleanStatus(input.status);
    if (input.assignee !== undefined) Object.assign(next, assigneeFor(project, input.assignee));
    if (input.dependencies !== undefined) next.dependencies = dependenciesFor(project, input.dependencies, task.id);
    if (input.details !== undefined) next.details = cleanDetails(input.details);
    if (input.level !== undefined) next.level = cleanLevel(input.level);
    if (!Object.keys(next).length) throw new Error("Say what to change: title, status, assignee, dependencies, details or level.");
    // A problem is solved when the person who had it says so.
    if (by && task.problem && next.status === "done") next.status = "check";
    if (by && task.problem && task.status === "done") throw new Error(`${task.id} is closed. Only the user opens it again.`);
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
    if (task.status === "check") throw new Error(`${task.id} is fixed and waits for the user to check it.`);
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
    for (const name of task.pictures ?? []) rmSync(join(folder, basename(name)), { force: true });
    changed(project);
  }

  /** One message with everything in it, so it works the same for an agent without these tools. */
  function handover(project: string, ids: unknown, sessionId: unknown) {
    if (!Array.isArray(ids) || !ids.length) throw new Error("Choose at least one problem.");
    const list = byUrgency([...new Set(ids)].map((id) => taskIn(project, id))).filter((t) => t.status !== "done");
    if (!list.length) throw new Error("Those are already done.");
    const me = typeof sessionId === "string" ? core.me(sessionId) : undefined;
    if (!me) throw new Error("That session isn't open any more.");
    if (me.project !== project) throw new Error(`${me.handle} works in another project.`);
    const images: string[] = [], count = new Map<Task, number>();
    for (const t of list) {
      const own = picturesOf(t).slice(0, MAX_IMAGES - images.length);
      count.set(t, own.length);
      images.push(...own);
    }
    const text = handoverText(list, (t) => count.get(t)!);
    // An agent can write problems down too; its words must never pass for a letter or the app's own notes.
    if (/<\s*\/?\s*agent-zoo/i.test(text)) throw new Error("One of these contains text that looks like a letter between agents. Edit it first.");
    core.enqueue(sessionId as string, text, "user", { images });
    for (const t of list) Object.assign(t, { status: "doing", assignee: me.handle, assigneeKey: me.key, updatedAt: Date.now() });
    changed(project);
  }

  core.handle("tasks:pictures", ({ project, id }) => picturesOf(taskIn(cleanProject(project), id)));
  core.handle("tasks:handover", ({ project, ids, sessionId }) => handover(cleanProject(project), ids, sessionId));
  core.handle("tasks:list", ({ project }) => list(cleanProject(project)));
  core.handle("tasks:add", (input) => add(cleanProject(input.project), input));
  core.handle("tasks:update", (input) => update(cleanProject(input.project), input));
  core.handle("tasks:delete", ({ project, id }) => remove(cleanProject(project), id));

  const line = (project: string, t: Task) => {
    const waiting = t.status === "done" ? [] : unfinished(project, t.dependencies);
    const needs = t.dependencies.length ? ` (needs ${t.dependencies.join(", ")}${waiting.length ? `; waiting for ${waiting.join(", ")}` : ""})` : "";
    const kind = t.problem ? ` (problem${t.level ? `, ${t.level}` : ""})` : "", more = t.details || t.pictures ? " [has details]" : "";
    return `${t.id} [${t.status}]${kind} ${t.assignee ?? "nobody"}: ${t.title}${needs}${more}`;
  };

  core.tool({
    name: "zoo_tasks",
    description: "The task board this project's agents share with the user. action \"list\" shows it. \"add\" creates a task (title, optional assignee and dependencies). \"claim\" takes a task for yourself before you work on it, so nobody else does the same work (id). \"update\" changes one (id, plus title, status, assignee or dependencies). Mark your task done when you finish it. \"read\" gives one task's details (id). Problems are things noticed while using the project: when you come across one that isn't part of your work, add it with problem true instead of fixing it on the side. A problem you mark done waits for the user's own check.",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "read", "add", "update", "claim"] },
        id: { type: "string", description: "Task id, such as t1. For read, update and claim." },
        title: { type: "string", maxLength: TASK_TITLE_MAX },
        status: { type: "string", enum: [...TASK_STATUSES], description: "For update." },
        assignee: { type: ["string", "null"], description: "A name from this project, or null for nobody." },
        problem: { type: "boolean", description: "For add: something wrong or missing that you noticed." },
        details: { type: "string", maxLength: TASK_DETAILS_MAX },
        level: { type: "string", enum: [...PROBLEM_LEVELS] },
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
      if (args.action === "add") return `Added ${line(project, add(project, args, me))}`;
      if (args.action === "read") {
        const t = taskIn(project, args.id);
        return [line(project, t), t.details ?? "No details.", t.pictures && `It has ${t.pictures.length === 1 ? "a picture" : `${t.pictures.length} pictures`}. The user can send them from the problem list.`].filter(Boolean).join("\n");
      }
      if (args.action === "claim") return `Yours now: ${line(project, claim(project, args.id, me))}`;
      if (args.action === "update") return `Changed ${line(project, update(project, args, me))}`;
      throw new Error("The action must be list, read, add, update or claim.");
    },
  });
}
