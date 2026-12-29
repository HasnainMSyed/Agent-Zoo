// "Report a problem": written and posted without leaving the app.
import { useEffect, useState } from "react";
import { PostToGitHub } from "./PostToGitHub";

const EVENT = "zoo:report";
export const openReport = () => window.dispatchEvent(new Event(EVENT));

export function ReportDialog({ version }: { version: string }) {
  const [open, setOpen] = useState(false), [title, setTitle] = useState(""), [text, setText] = useState("");
  useEffect(() => { const on = () => setOpen(true); window.addEventListener(EVENT, on); return () => window.removeEventListener(EVENT, on); }, []);
  if (!open) return null;
  const system = /Mac/.test(navigator.platform) ? "Mac" : /Win/.test(navigator.platform) ? "Windows" : "Linux";
  return (
    <div className="modal-backdrop">
      <div className="modal report" role="dialog" aria-modal="true" aria-label="Report a problem" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
        <div className="modal-head"><div><strong>Report a problem</strong><p className="muted small">What you were doing, and what happened instead.</p></div>
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">×</button></div>
        <input className="text-input" autoFocus maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="In a few words" aria-label="Title" />
        <textarea className="text-input" rows={7} maxLength={15000} value={text} onChange={(e) => setText(e.target.value)} placeholder="The details. Leave out passwords and private code." aria-label="Details" />
        <PostToGitHub title={title.trim()} body={`${text.trim() || "(no details)"}\n\n---\nAgent Zoo ${version} on ${system}`} disabled={!title.trim()}
          note={`Also included: Agent Zoo ${version}, ${system}.`} onPosted={() => { setTitle(""); setText(""); }} onDone={() => setOpen(false)} />
      </div>
    </div>
  );
}
