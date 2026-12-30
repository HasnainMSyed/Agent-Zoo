// What helpers did, also after their copies are gone. The same list is shown before the clean-up is switched on,
// with the copies it would delete.
import { useEffect, useState } from "react";
import type { PastHelper } from "@shared/helpers";
import { Markdown } from "../components/Markdown";
import { Mascot } from "../components/Mascot";
import { packFor } from "../mascots";
import { inWords } from "./ReviewWork";
import { AGENT_LABEL, errorText } from "./ui";

function Past({ h }: { h: PastHelper }) {
  const r = h.record, folder = h.project.split(/[\\/]/).pop();
  return <details className="past-helper">
    <summary><Mascot pack={packFor(h.agent)} state="idle" size={26} />
      <span className="sa-text"><strong>@{h.handle}</strong><span>{AGENT_LABEL[h.agent]} · {folder} · {r?.files.length ? inWords(r.files) : "no file changes known"}{h.copy ? "" : " · copy deleted"}</span></span></summary>
    <div className="past-body">
      <h3>What it was asked</h3><div className="helper-task" dir="auto">{h.task}</div>
      {h.report ? <><h3>What it reported</h3><div className="past-report"><Markdown text={h.report} /></div></> : <p className="muted small">Its report wasn't kept, because it finished before Agent Zoo 0.6.3. It's still in the chat it reported to.</p>}
      {r && r.steps.length > 0 && <><h3>Its commits</h3><ul className="review-steps">{r.steps.map((s, i) => <li key={i}>{s}</li>)}</ul></>}
      {r && r.files.length > 0 && <><h3>Files</h3><ul className="past-files">{r.files.map(f => <li key={f.path}><code>{f.path}</code>{!f.binary && <span className="rf-count"><span className="plus">+{f.added}</span> <span className="minus">−{f.removed}</span></span>}</li>)}</ul></>}
    </div>
  </details>;
}

export function PastHelpers({ asking, onClose, onAgree }: { asking: boolean; onClose: () => void; onAgree: () => void }) {
  const [all, setAll] = useState<PastHelper[]>(), [error, setError] = useState("");
  useEffect(() => { window.agents.zoo.call("helpers:past", {}).then(setAll, e => setError(errorText(e))); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [onClose]);
  const list = asking ? all?.filter(h => h.ready) : all;
  return <div className="modal-backdrop" onClick={onClose}>
    <div className="modal review-work" role={asking ? "alertdialog" : "dialog"} aria-modal="true" aria-label={asking ? "Delete helpers' copies when they're done?" : "Past helpers"} onClick={e => e.stopPropagation()}>
      <div className="modal-head"><div><strong>{asking ? "Delete helpers' copies when they're done?" : "Past helpers"}</strong>
        {!asking && <p className="muted small">What they did, also after their copies are gone.</p>}</div>
        <button className="icon-btn" autoFocus onClick={onClose} aria-label="Close">×</button></div>
      {asking && <div className="past-warn"><p><strong>This can't be undone.</strong> When a copy is deleted:</p>
        <ul><li>The helper forgets the task: its chat can't be continued.</li><li>"Undo adding it" no longer works for its work.</li><li>Installed libraries and build results in the copy go too.</li></ul>
        <p>Your project keeps all the work. A copy with anything that isn't in your project is never deleted, and every copy stays for at least a day after its work was added.</p></div>}
      {error ? <p role="alert" className="panel-error">{error}</p> : !list ? <p className="muted">Looking…</p>
        : <div>{asking && <h3>{list.length ? `Will go within a day (${list.length})` : "No copy is ready to go right now"}</h3>}
          {!asking && !list.length && <p className="muted">Nobody yet. Helpers you close or clear show up here.</p>}
          <div className="past-list">{list.map(h => <Past key={h.id} h={h} />)}</div></div>}
      {asking && <div className="modal-actions"><button className="btn-secondary" disabled={!list} onClick={onAgree}>Delete them when they're done</button><button className="btn-ghost" onClick={onClose}>Keep copies</button></div>}
    </div>
  </div>;
}
