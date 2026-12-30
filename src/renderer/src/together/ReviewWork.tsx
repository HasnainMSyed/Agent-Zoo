// "Review changes": what a helper did in its separate copy, whether it fits the project, and what
// to do with it, in the order those questions come up.
import { useCallback, useEffect, useState } from "react";
import type { DiffHunk } from "@shared/events";
import type { CopyChanges, Helper } from "@shared/helpers";
import { DiffView } from "../components/ToolCard";
import { Markdown } from "../components/Markdown";
import { Mascot } from "../components/Mascot";
import { packFor } from "../mascots";
import { GitTree } from "./GitTree";
import { AgentPick, useHelpers } from "./HelperRequests";
import { AGENT_LABEL, errorText, usePeople, useZoo } from "./ui";
import { agents } from "@shared/helpers";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const inWords = (files: CopyChanges["files"]) => files.length
  ? `${plural(files.length, "file")} changed: ${plural(files.reduce((n, f) => n + f.added, 0), "line")} added, ${files.reduce((n, f) => n + f.removed, 0)} removed`
  : "No file changes";

function FileRow({ id, file }: { id: string; file: CopyChanges["files"][number] }) {
  const [open, setOpen] = useState(false), [diff, setDiff] = useState<{ hunks: DiffHunk[]; cut: boolean }>(), [error, setError] = useState("");
  const toggle = () => {
    setOpen(!open);
    if (!diff) window.agents.zoo.call("helpers:diff", { id, path: file.path }).then(setDiff, e => setError(errorText(e)));
  };
  return <li>
    <button className="review-file" aria-expanded={open} onClick={toggle}>
      <span className={`chev-small ${open ? "open" : ""}`} aria-hidden="true">›</span><span className="rf-path">{file.path}</span>
      {file.binary ? <span className="muted">not text</span> : <span className="rf-count"><span className="plus">+{file.added}</span> <span className="minus">−{file.removed}</span></span>}
    </button>
    {open && (error ? <p className="muted small">{error}</p> : !diff ? <p className="muted small">Loading…</p>
      : diff.hunks.length ? <div className="review-diff"><DiffView hunks={diff.hunks} />{diff.cut && <p className="muted small">The rest is too long to show here.</p>}</div>
      : <p className="muted small">{file.binary ? "Images and other files that aren't text can't be compared here." : "Only the file itself was added, removed or renamed."}</p>)}
  </li>;
}

/** Another agent's opinion on the work, before you decide. */
function Check({ h, handle, opinions, canAsk, onSent }: { h: Helper; handle: string; opinions: Helper[]; canAsk: boolean; onSent: () => void }) {
  const people = usePeople(), { active, select } = useZoo(), { requests } = useHelpers();
  const [who, setWho] = useState({ agent: agents.find(a => a !== h.agent && a !== "grok")!, model: "", effort: "" }), [error, setError] = useState(""), [asking, setAsking] = useState(false);
  const run = async (what: () => Promise<unknown>) => { setAsking(true); setError(""); try { await what(); } catch (e) { setError(errorText(e)); } finally { setAsking(false); } };
  const person = (x: Helper) => people.find(p => p.project === x.project && (x.key ? x.key === p.key : x.handle === p.handle));
  const working = (x: Helper) => ["running", "waiting"].includes(person(x)?.status ?? "") || !x.outcome;
  const coming = requests.some(r => r.reviews === h.id), waiting = coming || opinions.some(working);
  return <div className="review-check"><h3>Second pair of eyes</h3>
    {opinions.map(x => <div key={x.id} className="review-opinion">
      <div className="helper-top"><Mascot pack={packFor(x.agent)} state={person(x)?.status === "waiting" ? "waiting" : working(x) ? "thinking" : x.outcome === "failed" ? "error" : "idle"} size={28} />
        <div className="sa-text"><strong>{AGENT_LABEL[x.agent]}'s review</strong><span>{person(x)?.status === "waiting" ? "Needs your answer in its chat" : working(x) ? "Reading the changes…" : x.report ? "Finished" : "Ended without a review"}</span></div>
        <button className="btn-small" onClick={() => run(async () => { select(await window.agents.zoo.call("helpers:open", { id: x.id })); onSent(); })}>Open its chat</button>
        {!working(x) && x.report && canAsk && <button className="btn-small primary" disabled={asking} onClick={() => run(async () => { await window.agents.zoo.call("helpers:sendReview", { id: x.id }); onSent(); })}>Ask @{handle} to deal with it</button>}</div>
      {!working(x) && x.report && <Markdown text={x.report} />}
    </div>)}
    {coming && <p className="muted">The reviewer is starting…</p>}
    {canAsk && !waiting && <><p className="muted small">Another agent reads the changes and tells you what it finds. It can't change anything.</p>
      <div className="helper-actions"><AgentPick {...who} without={{ grok: "can't work read only" }} onChange={(agent, model, effort) => setWho({ agent, model, effort })} />
        <button className="btn-small primary" disabled={asking} onClick={() => run(() => window.agents.zoo.call("helpers:check", { id: h.id, sessionId: active!.info.id, ...who }))}>{opinions.length ? "Ask again" : "Ask for a review"}</button></div></>}
    {error && <p role="alert" className="panel-error">{error}</p>}
  </div>;
}

export function ReviewWork({ h, handle, busy, onClose }: { h: Helper; handle: string; busy: boolean; onClose: () => void }) {
  const [c, setChanges] = useState<CopyChanges>(), [note, show] = useState(""), [working, setWorking] = useState(false), [dropping, setDropping] = useState(false);
  const load = useCallback(() => window.agents.zoo.call("helpers:changes", { id: h.id }).then(setChanges, e => show(errorText(e))), [h.id]);
  useEffect(() => { void load(); }, [load, busy, h.merged]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [onClose]);
  const act = async (what: () => Promise<unknown>, done?: string, close = false) => {
    setWorking(true); show("");
    try { await what(); if (close) return onClose(); if (done) show(done); await load(); }
    catch (e) { show(errorText(e)); }
    finally { setWorking(false); }
  };
  const { active } = useZoo();
  const opinions = useHelpers().helpers.filter(x => x.reviews === h.id && !x.removed);
  const call = window.agents.zoo.call;
  const off = working || busy;
  const askHelper = <button className="btn-secondary" disabled={off} onClick={() => act(() => call("helpers:fix", { id: h.id }), undefined, true)}>Ask @{handle} to sort it out</button>;
  return <div className="modal-backdrop" onClick={onClose}>
    <div className="modal review-work" role="dialog" aria-modal="true" aria-label={`Work by ${handle}`} onClick={e => e.stopPropagation()}>
      <div className="modal-head"><div><strong>What @{handle} changed</strong>
        <p className="muted small">It worked in its own copy of the project, so nothing here is in your project until you add it.</p></div>
        <button className="icon-btn" autoFocus onClick={onClose} aria-label="Close">×</button></div>
      {!c ? !note && <p className="muted">Looking at its work…</p> : <>
        {c.steps.length > 0 && <div><h3>In its own words</h3><ul className="review-steps">{c.steps.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
        {(c.files.length > 0 || !h.merged) && <div className="review-files"><h3>{inWords(c.files)}</h3><ul>{c.files.map(f => <FileRow key={f.path} id={h.id} file={f} />)}</ul></div>}
        {(c.files.length > 0 || c.state === "clean" || c.state === "conflict") && active && <details open><summary><h3>In the project's history</h3></summary><div className="review-tree"><GitTree sessionId={active.info.id} helper={h.id} refresh={`${busy}:${h.merged?.to}:${note}`} /></div></details>}
        {(c.files.length > 0 || opinions.length > 0) && <Check h={h} handle={handle} opinions={opinions} canAsk={c.files.length > 0 && !busy} onSent={() => act(async () => {}, undefined, true)} />}
        <div className={`review-fit ${c.state}`} role="status">
          {busy ? <p><strong>@{handle} is still working.</strong> You can decide once it's finished.</p>
          : c.state === "clean" ? <p><strong>No conflicts with your project.</strong> Adding it puts these changes into <code>{c.into}</code>. That only means the edits don't overlap: run or test the project afterwards. You can undo it here.</p>
          : c.state === "conflict" ? <><p><strong>It conflicts with your project.</strong> You and @{handle} changed the same parts of:</p><ul>{c.blocking.map(f => <li key={f}><code>{f}</code></li>)}</ul><p>Nothing can be added until that's settled. @{handle} can do it in its own copy.</p></>
          : c.state === "unsaved" ? <><p><strong>@{handle} left {plural(c.blocking.length, "file")} unsaved</strong> (not committed), so {c.blocking.length === 1 ? "it isn't" : "they aren't"} in the list above:</p><ul>{c.blocking.slice(0, 8).map(f => <li key={f}><code>{f}</code></li>)}</ul></>
          : c.state === "project-busy" ? <><p><strong>Your project has changes that aren't committed yet.</strong> Commit them first, so the two can't get mixed up:</p><ul>{c.blocking.slice(0, 8).map(f => <li key={f}><code>{f}</code></li>)}</ul></>
          : c.state === "no-branch" ? <p><strong>Your project isn't on a branch right now.</strong> Switch to one first.</p>
          : <p><strong>{h.merged ? "This is in your project." : "There's nothing to add."}</strong>{h.merged ? " If something broke, you can undo it." : ""}</p>}
        </div>
        {dropping ? <div className="review-fit">
          <p><strong>Delete @{handle}'s copy?</strong> This can't be undone: its separate folder goes, and its chat can't be continued. What it did stays listed under Settings → Together → Past helpers. {h.merged && c.state === "none" ? "What you added to your project stays." : `Your project doesn't change, and the committed work stays in Git on the branch ${h.branch}, in case you want it back.`}</p>
          <div className="modal-actions"><button className="btn-secondary" disabled={off} onClick={() => act(() => call("helpers:drop", { id: h.id }), undefined, true)}>Delete the copy</button><button className="btn-ghost" onClick={() => setDropping(false)}>Keep it</button></div>
        </div> : <div className="modal-actions">
          {c.state === "clean" && <button className="btn-primary" disabled={off} onClick={() => act(() => call("helpers:copy", { id: h.id, action: "merge" }), "Added to your project.")}>Add to my project</button>}
          {(c.state === "conflict" || c.state === "unsaved") && askHelper}
          {h.merged && c.state === "none" && <button className="btn-secondary" disabled={off} onClick={() => act(() => call("helpers:undo", { id: h.id }), "Undone. Your project is as it was before.")}>Undo adding it</button>}
          <button className="btn-ghost" disabled={off} onClick={() => setDropping(true)}>Delete its copy…</button>
        </div>}
      </>}
      {note && <p className="review-note" role="status">{note}</p>}
    </div>
  </div>;
}
