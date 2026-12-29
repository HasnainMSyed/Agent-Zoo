// The effort level as a slider: a dot per level, calm to vivid from the lowest to the highest.
// A level is chosen once, when the drag ends or the keys pause, because some agents restart to apply it.

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { EFFORTS } from "@shared/models";
import "./EffortSlider.css";

const NAMES: Record<string, string> = { xhigh: "Extra high" };
export const effortName = (id: string) => NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
/** Codex also has "persistent", above ultra. */
const ORDER = [...EFFORTS, "persistent"];
const rank = (e: string) => ORDER.indexOf(e);
/** Lowest first. Names we don't know stay where the agent put them, also when it lists from the top down. */
export function orderEfforts(list: string[]) {
  const known = list.filter((e) => rank(e) >= 0), downward = known.length > 1 && rank(known[0]!) > rank(known[known.length - 1]!);
  known.sort((a, b) => rank(a) - rank(b));
  let next = 0;
  return (downward ? [...list].reverse() : list).map((e) => (rank(e) < 0 ? e : known[next++]!));
}
/** Where a level sits between the lowest (0) and the highest (1). */
export const levelPosition = (i: number, count: number) => (count > 1 ? i / (count - 1) : 0);
/** Calm blue at the bottom to vivid violet-pink at the top. */
export const levelTint = (t: number) => ({ hue: Math.round(235 + 90 * t), chroma: Math.round((0.1 + 0.11 * t) * 1000) / 1000 });
/** For text: darker on light themes, lighter on dark ones. */
const ink = (t: number) => { const { hue, chroma } = levelTint(t); return `light-dark(oklch(0.48 ${chroma} ${hue}), oklch(0.8 ${chroma} ${hue}))`; };
const paint = (t: number) => { const { hue, chroma } = levelTint(t); return `oklch(0.6 ${chroma} ${hue})`; };
/** The colour of a level's name, for text elsewhere in the app. Nothing when there's no telling where it sits. */
export function effortColor(efforts: string[] | undefined, effort: string | undefined): string | undefined {
  const list = orderEfforts(efforts ?? []), i = list.indexOf(effort ?? "");
  return i < 0 || list.length < 2 ? undefined : ink(levelPosition(i, list.length));
}
/** The level nearest to a point on the track. The knob's centre stops half a knob short of each end. */
export const levelAt = (x: number, width: number, knob: number, count: number) => Math.round(Math.max(0, Math.min(1, (x - knob / 2) / Math.max(1, width - knob))) * (count - 1));
/** Levels that use noticeably more: extra high and up, and whatever is highest. */
export const isHeavy = (levels: string[], i: number) => i >= 0 && (i === levels.length - 1 || rank(levels[i]!) >= rank("xhigh"));
/** Where a key moves to, or null if it isn't a slider key. From "not chosen" (-1), a step starts at the lowest. */
export function keyLevel(key: string, i: number, count: number): number | null {
  const step = key === "ArrowRight" || key === "ArrowUp" || key === "PageUp" ? 1 : key === "ArrowLeft" || key === "ArrowDown" || key === "PageDown" ? -1 : 0;
  if (step) return i < 0 ? 0 : Math.max(0, Math.min(count - 1, i + step));
  return key === "Home" ? 0 : key === "End" ? count - 1 : null;
}

const KEY_PAUSE = 600;
/** Where the sparkles sit: [left %, top %, delay s]. */
const SPARKS = [[6, 58, 0], [14, 28, 1.3], [23, 70, .6], [31, 40, 2], [42, 22, .2], [50, 64, 1.6], [59, 36, .9], [68, 72, 2.3], [77, 26, 1.1], [86, 55, .4], [93, 34, 1.9]];

export function EffortSlider({ efforts, effort, model, busy, autoFocus, onPick, onClose }: {
  efforts: string[]; effort?: string; model?: string;
  /** The agent is working: some agents refuse a change until it's done. */
  busy: boolean; autoFocus?: boolean; onPick: (effort: string) => void; onClose: () => void;
}) {
  const levels = orderEfforts(efforts);
  const [drag, setDrag] = useState<number | null>(null);
  const [keyed, setKeyed] = useState<string | null>(null); // chosen with the keys, not sent yet
  const [sent, setSent] = useState<{ id: string; busy: boolean } | null>(null); // waiting for the agent to take it
  const [note, setNote] = useState("");
  const track = useRef<HTMLDivElement>(null);
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
  const unsent = useRef<string | null>(null);
  const hintId = useId();

  const forgetKeys = () => { clearTimeout(pause.current); unsent.current = null; setKeyed(null); };
  const send = (id: string) => {
    forgetKeys();
    if (id === (sent?.id ?? effort)) return;
    setNote("");
    setSent(id === effort ? null : { id, busy }); // going back still has to be sent
    onPick(id);
  };
  // Keys that haven't been sent go out on Enter, on leaving the slider, and when the picker closes.
  const flush = useRef(() => {});
  flush.current = () => { if (unsent.current) send(unsent.current); };
  useEffect(() => () => flush.current(), []);
  useEffect(() => { if (autoFocus) track.current?.focus(); }, [autoFocus]);
  useEffect(() => { setSent(null); setNote(""); }, [effort]); // the agent has answered
  // No answer: it was refused, so the knob goes back to the real level.
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => { setSent(null); setNote(sent.busy ? "Wait for the agent to finish, or stop it, before changing the effort." : "The effort level didn't change. Try again."); }, sent.busy ? 2000 : 25_000);
    return () => clearTimeout(t);
  }, [sent]);

  const shown = drag !== null ? levels[drag] : keyed ?? sent?.id ?? effort;
  const i = levels.indexOf(shown ?? ""), at = levelPosition(Math.max(0, i), levels.length), heavy = isHeavy(levels, i);
  const name = i < 0 ? "Not chosen" : effortName(levels[i]!);
  const under = (e: PointerEvent) => { const r = track.current!.getBoundingClientRect(); return levelAt(e.clientX - r.left, r.width, r.height, levels.length); }; // the knob is as wide as the track is tall
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (drag !== null) { setDrag(null); return; }
      flush.current(); onClose(); document.getElementById("prompt")?.focus();
      return;
    }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flush.current(); return; }
    const next = keyLevel(e.key, i, levels.length);
    if (next === null) return;
    e.preventDefault(); e.stopPropagation();
    unsent.current = levels[next]!;
    setKeyed(levels[next]!); setNote("");
    clearTimeout(pause.current);
    pause.current = setTimeout(() => flush.current(), KEY_PAUSE);
  };

  return (
    <div className="effort-slider" style={{ "--at": at, "--ink": ink(at), "--paint": paint(at), "--calm": paint(0) } as CSSProperties}>
      <div className="effort-head">
        <strong className={`effort-name ${i < 0 ? "none" : ""}`}>{name}</strong>
        {model && <span className="effort-model">{model}</span>}
        <span className="effort-hint" id={hintId}>{heavy ? "Uses your limit faster" : ""}</span>
        {note && <span className="effort-note" role="alert">{note}</span>}
      </div>
      <div ref={track} className="effort-track" role="slider" tabIndex={0} aria-label="Effort" aria-valuemin={0} aria-valuemax={levels.length - 1} aria-valuenow={Math.max(0, i)} aria-valuetext={name}
        aria-describedby={heavy ? hintId : undefined} onKeyDown={onKeyDown} onBlur={() => flush.current()}
        onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); forgetKeys(); setNote(""); setDrag(under(e)); }}
        onPointerMove={(e) => { if (drag !== null) setDrag(under(e)); }}
        onPointerUp={(e) => { if (drag === null) return; setDrag(null); send(levels[under(e)]!); }}
        onLostPointerCapture={() => setDrag(null)}>
        {i >= 0 && (
          <span className="effort-fill" aria-hidden="true">
            {heavy && SPARKS.map(([x, y, delay]) => <i key={x} style={{ left: `${x}%`, top: `${y}%`, animationDelay: `-${delay}s` }} />)}
          </span>
        )}
        {levels.map((id, k) => <span key={id} className={`effort-dot ${k <= i ? "on" : ""}`} style={{ "--dot": levelPosition(k, levels.length) } as CSSProperties} title={effortName(id)} />)}
        {i >= 0 && <span className="effort-knob" aria-hidden="true" />}
      </div>
    </div>
  );
}
