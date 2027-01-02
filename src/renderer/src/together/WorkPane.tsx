// The problems and the task board of the project on screen.
// Drawn inside the side panel; `visible` is false while it stays mounted but hidden.

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AgentId } from "@shared/events";
import { TASK_STATUSES, TASK_STATUS_LABEL, TASK_TITLE_MAX, type Task, type TaskChange, type TaskStatus } from "@shared/tasks";
import type { Person } from "@shared/together";
import { ProblemList, useTasks } from "./Problems";
import { errorText, usePeople, useZoo } from "./ui";
import "./tasks.css";

export function WorkPane({ visible }: { visible: boolean }) {
  const { active } = useZoo();
  const everyone = usePeople();
  const project = active && (active.info.project ?? everyone.find((p) => p.sessionId === active.info.id)?.project);
  if (!project) return <p className="muted small pad">Open a session to see its project's tasks.</p>;
  return <Board key={project} project={project} people={everyone.filter((p) => p.project === project)} visible={visible} lead={active!.info.agent} />;
}

const TAB = "zoo.tasksTab";

function Board({ project, people, visible, lead }: { project: string; people: Person[]; visible: boolean; lead: AgentId }) {
  const names = people.map((p) => p.handle).join(" "); // a rename changes who tasks belong to
  const [board, loadError] = useTasks(project, visible, names);
  const [tab, setTab] = useState(() => (localStorage.getItem(TAB) === "tasks" ? "tasks" : "problems"));
  const show = (t: string) => { setTab(t); localStorage.setItem(TAB, t); };
  const left = (problem: boolean) => board?.filter((t) => Boolean(t.problem) === problem && t.status !== "done").length || "";
  return (
    <>
      <div className="tasks-tabs" role="tablist">
        {[["problems", "Problems", left(true)], ["tasks", "Tasks", left(false)]].map(([id, label, n]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => show(String(id))}>{label} <span className="muted">{n}</span></button>
        ))}
      </div>
      {loadError && <div className="error-banner" role="alert">{loadError}</div>}
      {tab === "problems" ? <ProblemList project={project} tasks={board} lead={lead} />
        : <Tasks project={project} people={people} tasks={board && board.filter((t) => !t.problem)} />}
    </>
  );
}

function Tasks({ project, people, tasks }: { project: string; people: Person[]; tasks: Task[] | null }) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");

  /** Runs a change; true when it worked. The new list arrives as tasks:changed. */
  const run = async (request: Promise<unknown>) => {
    try { await request; setError(""); return true; } catch (err) { setError(errorText(err)); return false; }
  };
  const change = (id: string, patch: TaskChange) => run(window.agents.zoo.call("tasks:update", { project, id, ...patch }));
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim() && await run(window.agents.zoo.call("tasks:add", { project, title }))) setTitle("");
  };

  return (
    <div className="tasks">
      <form className="tasks-add" onSubmit={add}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TASK_TITLE_MAX} placeholder="Add a task" aria-label="New task" />
        <button className="btn-small primary" disabled={!title.trim()}>Add</button>
      </form>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {tasks?.length === 0 && <p className="muted small">No tasks yet. Agents in this project can add and claim them too.</p>}
      {TASK_STATUSES.map((status) => {
        const group = tasks?.filter((t) => t.status === status) ?? [];
        return group.length > 0 && (
          <section key={status}>
            <h3>{TASK_STATUS_LABEL[status]} <span className="muted">{group.length}</span></h3>
            <ul>
              {group.map((t) => <Row key={t.id} task={t} tasks={tasks!} people={people} change={change}
                remove={() => run(window.agents.zoo.call("tasks:delete", { project, id: t.id }))} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

interface RowProps {
  task: Task;
  tasks: Task[];
  people: Person[];
  change(id: string, patch: TaskChange): Promise<boolean>;
  remove(): Promise<boolean>;
}

function Row({ task, tasks, people, change, remove }: RowProps) {
  const [editing, setEditing] = useState(false);
  const open = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => { if (wasEditing.current && !editing) open.current?.focus(); wasEditing.current = editing; }, [editing]);

  const waiting = task.status === "done" ? [] : task.dependencies.filter((id) => tasks.find((t) => t.id === id)?.status !== "done");
  if (editing) return <li><Editor task={task} tasks={tasks} people={people} change={change} remove={remove} close={() => setEditing(false)} /></li>;
  return (
    <li className="tasks-row">
      <input type="checkbox" checked={task.status === "done"} aria-label={`Done: ${task.title}`}
        onChange={(e) => change(task.id, { status: e.target.checked ? "done" : "todo" })} />
      <button ref={open} className="tasks-open" onClick={() => setEditing(true)} title="Edit task">
        <span className={task.status === "done" ? "tasks-title done" : "tasks-title"}>{task.title}</span>
        <span className="muted small">
          {task.id} · {task.assignee ?? "Nobody"}
          {waiting.length > 0 && <span className="tasks-waiting"> · Waiting for {waiting.join(", ")}</span>}
        </span>
      </button>
    </li>
  );
}

function Editor({ task, tasks, people, change, remove, close }: RowProps & { close(): void }) {
  const [title, setTitle] = useState(task.title);
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [assignee, setAssignee] = useState(task.assignee ?? "");
  const [dependencies, setDependencies] = useState(task.dependencies);
  const [confirming, setConfirming] = useState(false);
  // Only what was changed here is sent, so an agent's claim in the meantime isn't undone.
  const [before] = useState(task);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const patch: TaskChange = {};
    if (title !== before.title) patch.title = title;
    if (status !== before.status) patch.status = status;
    if (assignee !== (before.assignee ?? "")) patch.assignee = assignee;
    if (dependencies.join() !== before.dependencies.join()) patch.dependencies = dependencies.filter((id) => tasks.some((t) => t.id === id));
    if (!Object.keys(patch).length || await change(task.id, patch)) close();
  };
  const others = tasks.filter((t) => t.id !== task.id);
  const names = [...new Set([...people.map((p) => p.handle), ...(task.assignee ? [task.assignee] : [])])];

  return (
    <form className="tasks-edit" onSubmit={save} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TASK_TITLE_MAX} aria-label="Title" required />
      <div className="tasks-fields">
        <label>Status
          <select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)}>
            {TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label>Assigned to
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Nobody</option>
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {others.length > 0 && (
        <fieldset>
          <legend>Needs these first</legend>
          {others.map((t) => (
            <label key={t.id}>
              <input type="checkbox" checked={dependencies.includes(t.id)}
                onChange={(e) => setDependencies((d) => (e.target.checked ? [...d, t.id] : d.filter((id) => id !== t.id)))} />
              <span>{t.id} {t.title}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="tasks-actions">
        <button className="btn-small primary">Save</button>
        <button type="button" className="btn-small" onClick={close}>Cancel</button>
        <button type="button" className="btn-small danger" onClick={() => (confirming ? void remove() : setConfirming(true))}>
          {confirming ? "Delete for good" : "Delete"}
        </button>
      </div>
    </form>
  );
}
