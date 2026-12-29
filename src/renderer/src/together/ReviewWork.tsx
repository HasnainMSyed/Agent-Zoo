// "Review changes": what a helper did in its separate copy, whether it fits the project, and what
// to do with it, in the order those questions come up.
import { useCallback, useEffect, useState } from "react";
import type { DiffHunk } from "@shared/events";
import type { CopyChanges, Helper } from "@shared/helpers";
import { DiffView } from "../components/ToolCard";
import { errorText } from "./ui";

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
          <p><strong>Delete @{handle}'s copy?</strong> This deletes its separate folder and closes its chat. {h.merged && c.state === "none" ? "What you added to your project stays." : `Your project doesn't change, and the committed work stays in Git on the branch ${h.branch}, in case you want it back.`}</p>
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
