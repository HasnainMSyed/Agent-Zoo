// "Enjoying Agent Zoo?": a small window that now and then, right after an agent finishes, asks for
// a star on GitHub. The button stars it through GitHub's own tool when that's signed in here, or
// opens the page inside the app.
import { useState } from "react";
import { openInApp } from "./InAppPage";

export const REPO = "https://github.com/HasnainMSyed/Agent-Zoo";
const KEY = "zoo.star";
const DAY = 86_400_000;
const MAX = 4;

interface Store { firstSeen: number; lastShown: number; shown: number; done: boolean }
function load(now: number): Store {
  try { return { firstSeen: now, lastShown: 0, shown: 0, done: false, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; }
  catch { return { firstSeen: now, lastShown: 0, shown: 0, done: false }; }
}
function save(s: Store) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ } }

/**
 * Whether to ask now: not in the first two days, at most once every two weeks and four times in all,
 * never again after opening GitHub or "No thanks", and then only about one time in three.
 */
export function shouldAskStar(now = Date.now(), roll = Math.random()): boolean {
  const s = load(now);
  const due = !s.done && s.shown < MAX && now - s.firstSeen > 2 * DAY && now - s.lastShown > 14 * DAY && roll < 1 / 3;
  save(due ? { ...s, lastShown: now, shown: s.shown + 1 } : s); // the first call remembers when you started
  return due;
}
export function neverAskStar() { save({ ...load(Date.now()), done: true }); }
/** Stars the project. Returns false when it had to open the page instead. */
export async function star(): Promise<boolean> {
  neverAskStar();
  try { await window.agents.github.star(); return true; }
  catch { openInApp("Star Agent Zoo on GitHub", REPO); return false; }
}

export function StarButton({ className, onDone }: { className: string; onDone?: () => void }) {
  const [state, setState] = useState<"" | "busy" | "done">("");
  return <button className={className} disabled={state !== ""} onClick={async () => {
    setState("busy");
    if (await star()) { setState("done"); setTimeout(() => onDone?.(), 1600); } else { setState(""); onDone?.(); }
  }}>{state === "done" ? "★ Starred. Thank you!" : state === "busy" ? "Starring…" : "★ Star on GitHub"}</button>;
}

export function StarPrompt({ onClose }: { onClose: () => void }) {
  return (
    <div className="update-toast star-toast" role="status" aria-live="polite">
      <div className="update-icon" aria-hidden="true">★</div>
      <div className="update-text">
        <strong>Enjoying Agent Zoo?</strong>
        <span>A star on GitHub helps other people find it.</span>
        <div className="update-actions">
          <StarButton className="btn-primary" onDone={onClose} />
          <button className="btn-ghost" onClick={onClose}>Later</button>
          <button className="btn-ghost" onClick={() => { neverAskStar(); onClose(); }}>No thanks</button>
        </div>
      </div>
    </div>
  );
}
