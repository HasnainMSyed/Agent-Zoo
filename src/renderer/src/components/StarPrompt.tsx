// "Enjoying Agent Zoo?": a small window that now and then, right after an agent finishes, asks for
// a star on GitHub. It only opens the page in the browser; starring is up to you.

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
export function openStar() { neverAskStar(); window.open(REPO, "_blank"); }

export function StarPrompt({ onClose }: { onClose: () => void }) {
  return (
    <div className="update-toast star-toast" role="status" aria-live="polite">
      <div className="update-icon" aria-hidden="true">★</div>
      <div className="update-text">
        <strong>Enjoying Agent Zoo?</strong>
        <span>A star on GitHub helps other people find it.</span>
        <div className="update-actions">
          <button className="btn-primary" onClick={() => { openStar(); onClose(); }}>Star on GitHub</button>
          <button className="btn-ghost" onClick={onClose}>Later</button>
          <button className="btn-ghost" onClick={() => { neverAskStar(); onClose(); }}>No thanks</button>
        </div>
      </div>
    </div>
  );
}
