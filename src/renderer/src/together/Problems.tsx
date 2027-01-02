// The problem list: write down what you notice the moment you see it, then hand over as many as you
// like in one go. The same list shows in a box that opens from anywhere and in the Tasks panel.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { AgentId } from "@shared/events";
import { TASK_TITLE_MAX, TASK_DETAILS_MAX, byUrgency, splitNote, type ProblemLevel, type Task, type TaskChange } from "@shared/tasks";
import { MicIcon } from "../components/Composer";
import { Pictures } from "../components/Pictures";
import { VoiceSetupCard } from "../components/VoiceSetupCard";
import { usePictures } from "../usePictures";
import { useVoiceDictation } from "../useVoiceDictation";
import { AGENT_LABEL, errorText, usePeople, useZoo } from "./ui";
import "./tasks.css";

const LEVELS: [ProblemLevel, string][] = [["normal", "Normal"], ["urgent", "Urgent"], ["later", "Later"]];
const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];
const EVENT = "zoo:problems";
export const openProblems = () => window.dispatchEvent(new Event(EVENT));
export const PROBLEM_KEYS = navigator.platform.startsWith("Mac") ? "⇧⌘L" : "Ctrl+Shift+L";

/** A project's board, kept current. */
export function useTasks(project: string, visible = true, again = ""): [Task[] | null, string] {
  const [tasks, setTasks] = useState<Task[] | null>(null), [error, setError] = useState("");
  useEffect(() => window.agents.zoo.on("tasks:changed", (c) => { if (c.project === project) setTasks(c.tasks); }), [project]);
  useEffect(() => {
    let old = false;
    if (visible) window.agents.zoo.call("tasks:list", { project }).then((t) => { if (!old) { setTasks(t); setError(""); } }).catch((err) => { if (!old) setError(errorText(err)); });
    return () => { old = true; };
  }, [project, visible, again]);
  return [tasks, error];
}

// What's half written stays when the box is closed, per project, until the app closes.
const drafts = new Map<string, { text: string; pictures: string[] }>();

/** One box for everything: the first line is the title. Enter saves, Shift+Enter makes a new line. */
function Capture({ project, autoFocus }: { project: string; autoFocus?: boolean }) {
  const before = drafts.get(project) ?? { text: "", pictures: [] };
  const [text, setText] = useState(before.text), [level, setLevel] = useState<ProblemLevel>("normal"), [saving, setSaving] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const keep = (patch: Partial<typeof before>) => drafts.set(project, { ...(drafts.get(project) ?? before), ...patch });
  const write = (v: string) => { setText(v); keep({ text: v }); };
  const dict = useVoiceDictation(text, (v, cursor) => { write(v); requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(cursor, cursor); }); });
  const pics = usePictures(before.pictures, (pictures) => keep({ pictures }), dict.setError);
  const ready = Boolean(text.trim()) && !dict.active && !saving;

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await window.agents.zoo.call("tasks:add", { project, problem: true, level, ...splitNote(text), ...(pics.images.length && { pictures: pics.images }) });
      dict.setError(""); write(""); pics.clear(); setLevel("normal");
    } catch (err) { dict.setError(errorText(err)); }
    setSaving(false);
    box.current?.focus();
  };
  const place = () => { const el = box.current; if (el) dict.captureSelection(el.selectionStart, el.selectionEnd); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); }
    if (e.key === "Escape" && dict.active) { e.stopPropagation(); dict.cancel(); }
  };
  return (
    <form className={`problem-new ${pics.over ? "picture-over" : ""}`} onSubmit={save} onPasteCapture={pics.onPasteCapture} {...pics.drop}>
      {pics.images.length > 0 && <Pictures images={pics.images} onRemove={pics.remove} />}
      <textarea ref={box} rows={2} autoFocus={autoFocus} value={dict.displayText} readOnly={dict.active} maxLength={TASK_DETAILS_MAX} aria-label="What did you notice?"
        placeholder="What did you notice? Paste a screenshot if you have one." onChange={(e) => { write(e.target.value); place(); }} onSelect={place} onKeyDown={key} />
      {dict.setupOpen && dict.voiceModel.status !== "installed" && <VoiceSetupCard state={dict.voiceModel} onClose={() => dict.setSetupOpen(false)} />}
      <div className="problem-new-foot">
        <select value={level} onChange={(e) => setLevel(e.target.value as ProblemLevel)} aria-label="How urgent">{LEVELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <button type="button" className={`mic ${dict.status === "recording" ? "recording" : ""}`} onMouseDown={place} onClick={() => { place(); void dict.toggle(); }} disabled={dict.status === "starting" || dict.status === "transcribing"}
          aria-pressed={dict.status === "recording"} aria-label={dict.status === "recording" ? "Stop voice recording" : "Voice typing"} title={dict.status === "recording" ? "Stop recording and keep the text" : "Say it instead"}><MicIcon /></button>
        <span className="muted tiny">{dict.status === "recording" ? "Listening… click the microphone to stop" : dict.status === "transcribing" ? "Finishing…" : dict.note || "Shift+Enter for details"}</span>
        <button className="btn-small primary" disabled={!ready}>Add</button>
      </div>
      {dict.error && <p className="mail-error" role="alert">{dict.error}</p>}
    </form>
  );
}

interface ListProps { project: string; tasks: Task[] | null; lead: AgentId; autoFocus?: boolean; onHanded?(): void }

/** The quick box and the list under it. */
export function ProblemList({ project, tasks, lead, autoFocus, onHanded }: ListProps) {
  const zoo = useZoo(), people = usePeople(project);
  const [picked, setPicked] = useState<string[]>([]), [target, setTarget] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false), [clearing, setClearing] = useState(false);
  const all = (tasks ?? []).filter((t) => t.problem);
  const of = (status: Task["status"]) => byUrgency(all.filter((t) => t.status === status));
  const open = of("todo"), done = of("done").sort((a, b) => b.updatedAt - a.updatedAt);
  const chosen = open.filter((t) => picked.includes(t.id)).map((t) => t.id);
  // Chats of this project that are open now, the one on screen first.
  const chats = people.filter((p) => p.sessionId && zoo.sessions[p.sessionId] && !p.parent)
    .sort((a, b) => Number(b.sessionId === zoo.active?.info.id) - Number(a.sessionId === zoo.active?.info.id));
  const to = target && (target.startsWith("new:") || chats.some((p) => p.sessionId === target)) ? target : chats[0]?.sessionId === zoo.active?.info.id && chats[0] ? chats[0].sessionId! : `new:${lead}`;

  const run = async (request: Promise<unknown>) => { try { await request; setError(""); return true; } catch (err) { setError(errorText(err)); return false; } };
  const change = (id: string, patch: TaskChange) => run(window.agents.zoo.call("tasks:update", { project, id, ...patch }));
  const remove = (id: string) => run(window.agents.zoo.call("tasks:delete", { project, id }));
  const hand = async () => {
    setBusy(true);
    const id = to.startsWith("new:") ? await zoo.start(to.slice(4) as AgentId, { cwd: project }) : to;
    if (!id) setError("That chat couldn't be opened.");
    else if (await run(window.agents.zoo.call("tasks:handover", { project, ids: chosen, sessionId: id }))) { setPicked([]); zoo.select(id); onHanded?.(); }
    setBusy(false);
  };
  const copyNews = () => navigator.clipboard.writeText(done.map((t) => `- ${t.title}`).join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => setError("Couldn't copy the list."));
  const row = (t: Task, tick = false) => (
    <Problem key={t.id} project={project} task={t} change={(p) => change(t.id, p)} remove={() => remove(t.id)}
      tick={tick ? { on: picked.includes(t.id), set: (on) => setPicked((p) => (on ? [...p, t.id] : p.filter((x) => x !== t.id))) } : undefined} />
  );
  return (
    <div className="tasks problems">
      <Capture key={project} project={project} autoFocus={autoFocus} />
      {error && <div className="error-banner" role="alert">{error}</div>}
      {tasks && !all.length && <p className="muted small">Nothing written down yet. Collect what you notice here, then hand it to an agent as one version.</p>}
      {open.length > 0 && (
        <section>
          <h3>Open <span className="muted">{open.length}</span>
            <button type="button" className="problem-link" onClick={() => setPicked(chosen.length === open.length ? [] : open.map((t) => t.id))}>{chosen.length === open.length ? "Choose none" : "Choose all"}</button></h3>
          <ul>{open.map((t) => row(t, true))}</ul>
          {chosen.length > 0 && (
            <div className="problem-hand">
              <button type="button" className="btn-small primary" disabled={busy} onClick={() => void hand()}>{busy ? "Starting…" : `Work on ${chosen.length === 1 ? "this" : `these ${chosen.length}`}`}</button>
              <select value={to} onChange={(e) => setTarget(e.target.value)} aria-label="Who works on them">
                {chats.map((p) => <option key={p.sessionId} value={p.sessionId!}>{p.sessionId === zoo.active?.info.id ? `This chat (${p.handle})` : `${p.handle}${p.title ? `: ${p.title.slice(0, 40)}` : ""}`}</option>)}
                {AGENTS.map((a) => <option key={a} value={`new:${a}`}>New {AGENT_LABEL[a]} chat</option>)}
              </select>
            </div>
          )}
        </section>
      )}
      {([["doing", "Being worked on"], ["check", "Ready for you to check"]] as const).map(([status, label]) => {
        const group = of(status);
        return group.length > 0 && <section key={status}><h3>{label} <span className="muted">{group.length}</span></h3><ul>{group.map((t) => row(t))}</ul></section>;
      })}
      {done.length > 0 && (
        <details className="problem-done">
          <summary>Done <span className="muted">{done.length}</span></summary>
          <ul>{done.map((t) => row(t))}</ul>
          <div className="tasks-actions">
            <button type="button" className="btn-small" onClick={copyNews}>{copied ? "Copied" : "Copy as “what's new”"}</button>
            <button type="button" className="btn-small danger" onBlur={() => setClearing(false)} onClick={async () => { if (!clearing) { setClearing(true); return; } setClearing(false); for (const t of done) if (!(await remove(t.id))) break; }}>{clearing ? "Remove them for good" : "Clear"}</button>
          </div>
        </details>
      )}
    </div>
  );
}

function Problem({ project, task, change, remove, tick }: { project: string; task: Task; change(p: TaskChange): Promise<boolean>; remove(): Promise<boolean>; tick?: { on: boolean; set(on: boolean): void } }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <li><ProblemEditor project={project} task={task} change={change} remove={remove} close={() => setEditing(false)} /></li>;
  const pictures = task.pictures?.length ?? 0;
  const notes = [task.status === "doing" && (task.assignee ?? "Nobody"), task.by && `from ${task.by}`, task.details && "details", pictures && (pictures === 1 ? "1 picture" : `${pictures} pictures`)].filter(Boolean);
  return (
    <li className="tasks-row">
      {tick && <input type="checkbox" checked={tick.on} onChange={(e) => tick.set(e.target.checked)} aria-label={`Choose: ${task.title}`} />}
      <button type="button" className="tasks-open" onClick={() => setEditing(true)} title="Open">
        <span className={task.status === "done" ? "tasks-title done" : "tasks-title"}>{task.level && <span className={`problem-level ${task.level}`}>{task.level === "urgent" ? "Urgent" : "Later"}</span>}{task.title}</span>
        {notes.length > 0 && <span className="muted small">{notes.join(" · ")}</span>}
      </button>
      {task.status === "check" && <span className="problem-check">
        <button type="button" className="btn-small primary" onClick={() => void change({ status: "done" })}>It works</button>
        <button type="button" className="btn-small" onClick={() => void change({ status: "todo", assignee: null }).then((ok) => { if (ok) setEditing(true); })} title="Opens it again, so you can add what's still wrong">Not yet</button>
      </span>}
    </li>
  );
}

function ProblemEditor({ project, task, change, remove, close }: { project: string; task: Task; change(p: TaskChange): Promise<boolean>; remove(): Promise<boolean>; close(): void }) {
  const [title, setTitle] = useState(task.title), [details, setDetails] = useState(task.details ?? ""), [level, setLevel] = useState<ProblemLevel>(task.level ?? "normal"), [status, setStatus] = useState(task.status);
  const [pictures, setPictures] = useState<string[]>([]), [confirming, setConfirming] = useState(false);
  // Only what was changed here is sent, so an agent's progress in the meantime isn't undone.
  const [before] = useState(task);
  useEffect(() => { if (task.pictures?.length) window.agents.zoo.call("tasks:pictures", { project, id: task.id }).then(setPictures).catch(() => {}); }, [project, task.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const patch: TaskChange = {};
    if (title !== before.title) patch.title = title;
    if (details !== (before.details ?? "")) patch.details = details;
    if (level !== (before.level ?? "normal")) patch.level = level;
    if (status !== before.status) patch.status = status;
    if (status === "todo" && before.status !== "todo") patch.assignee = null;
    if (!Object.keys(patch).length || await change(patch)) close();
  };
  return (
    <form className="tasks-edit" onSubmit={save} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TASK_TITLE_MAX} aria-label="Title" required />
      <textarea autoFocus rows={3} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={TASK_DETAILS_MAX} aria-label="Details" placeholder="What happened, and what you expected" />
      {pictures.length > 0 && <Pictures images={pictures} />}
      <div className="tasks-fields">
        <label>How urgent<select value={level} onChange={(e) => setLevel(e.target.value as ProblemLevel)}>{LEVELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label>Status<select value={status} onChange={(e) => setStatus(e.target.value as Task["status"])}>
          <option value="todo">Open</option><option value="doing">Being worked on</option><option value="check">Ready to check</option><option value="done">Done</option></select></label>
      </div>
      <div className="tasks-actions">
        <button className="btn-small primary">Save</button>
        <button type="button" className="btn-small" onClick={close}>Cancel</button>
        <button type="button" className="btn-small danger" onClick={() => (confirming ? void remove() : setConfirming(true))}>{confirming ? "Delete for good" : "Delete"}</button>
      </div>
    </form>
  );
}

/** Opens from anywhere with the shortcut, the sidebar or the command palette. */
export function ProblemDialog({ projects, current, lead }: { projects: { path: string; name: string }[]; current?: string; lead: AgentId }) {
  const [open, setOpen] = useState(false), [project, setProject] = useState("");
  const back = useRef<HTMLElement | null>(null), start = useRef(current);
  start.current = current;
  useEffect(() => {
    const show = () => setOpen((was) => { if (!was) { back.current = document.activeElement as HTMLElement | null; setProject(start.current ?? ""); } return !was; });
    const key = (e: globalThis.KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && !e.repeat && e.key.toLowerCase() === "l") { e.preventDefault(); e.stopPropagation(); show(); } };
    window.addEventListener(EVENT, show);
    window.addEventListener("keydown", key, true); // before a terminal takes it
    return () => { window.removeEventListener(EVENT, show); window.removeEventListener("keydown", key, true); };
  }, []);
  if (!open) return null;
  const close = (focus = true) => { setOpen(false); if (focus) back.current?.focus(); };
  const list = project && !projects.some((p) => p.path === project) ? [{ path: project, name: project.split(/[\\/]/).filter(Boolean).pop() ?? project }, ...projects] : projects;
  const at = project || list[0]?.path;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal problem-box" role="dialog" aria-modal="true" aria-label="Problems" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
        <div className="modal-head"><strong>Problems</strong>
          {list.length > 0 && <select className="problem-project" value={at} onChange={(e) => setProject(e.target.value)} aria-label="Project">{list.map((p) => <option key={p.path} value={p.path} title={p.path}>{p.name}</option>)}</select>}
          <button className="icon-btn" onClick={() => close()} aria-label="Close">×</button></div>
        {at ? <DialogList key={at} project={at} lead={lead} onHanded={() => close(false)} /> : <p className="muted small">Open a folder first. Problems are kept per project.</p>}
      </div>
    </div>
  );
}
function DialogList({ project, lead, onHanded }: { project: string; lead: AgentId; onHanded(): void }) {
  const [tasks, error] = useTasks(project);
  return <>{error && <div className="error-banner" role="alert">{error}</div>}<ProblemList project={project} tasks={tasks} lead={lead} autoFocus onHanded={onHanded} /></>;
}
