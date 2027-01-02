// A project's icon in its colour, and the small window where you change them.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { PROJECT_COLORS, PROJECT_ICONS } from "../project-icons";
import { colorHex, lastMark, type ProjectLook } from "../projects";
import "./projects.css";

/** Sets the colour that `.pc` fits to light or dark. */
export const tint = (look: ProjectLook) => ({ "--pc": colorHex(look.color) }) as React.CSSProperties;

export const ProjectGlyph = ({ icon }: { icon: string }) => Object.hasOwn(PROJECT_ICONS, icon)
  ? <svg className="project-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d={PROJECT_ICONS[icon]!.d} /></svg>
  : <span className="project-glyph mark" aria-hidden="true">{icon}</span>;

/** The small coloured icon that goes before a name. */
export const ProjectIcon = ({ look }: { look: ProjectLook }) => (
  <span className="pc project-icon" style={tint(look)} aria-hidden="true"><ProjectGlyph icon={look.icon} /></span>
);

/** Where an arrow key goes from item `i` of a wrapped row of buttons; null for other keys. */
export function gridStep(items: HTMLElement[], i: number, key: string): number | null {
  const columns = items.filter((x) => x.offsetTop === items[0]!.offsetTop).length || 1;
  const to = key === "ArrowLeft" ? i - 1 : key === "ArrowRight" ? i + 1 : key === "ArrowUp" ? i - columns
    : key === "ArrowDown" ? i + columns : key === "Home" ? 0 : key === "End" ? items.length - 1 : null;
  return to === null ? null : to >= 0 && to < items.length ? to : i;
}

/** Arrows move through a group of choices and pick as they go, as radio buttons do. */
function arrows(e: React.KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
  const to = gridStep(items, items.indexOf(document.activeElement as HTMLElement), e.key);
  if (to === null) return;
  e.preventDefault();
  items[to]!.focus();
  items[to]!.click();
}

export function LookEditor({ anchor, name, path, look, place, onLook, onMove, onClose }: {
  /** What it opens beside, and where the focus goes back to. */
  anchor: HTMLElement;
  name: string; path: string; look: ProjectLook;
  /** Where it stands among the kept projects; undefined when it isn't kept. */
  place?: { at: number; of: number };
  onLook: (patch: Partial<ProjectLook> | null) => void;
  onMove: (by: -1 | 1) => void;
  onClose: (refocus: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const icons = Object.keys(PROJECT_ICONS), colors = Object.keys(PROJECT_COLORS);
  const drawn = Object.hasOwn(PROJECT_ICONS, look.icon), named = Object.hasOwn(PROJECT_COLORS, look.color);
  const [mark, setMark] = useState(drawn ? "" : look.icon);
  useEffect(() => setMark(drawn ? "" : look.icon), [look.icon, drawn]);

  // Beside the sidebar, so the project you're changing stays in sight.
  useLayoutEffect(() => {
    const m = box.current!;
    m.showPopover();
    const at = anchor.getBoundingClientRect(), side = anchor.closest(".sidebar")?.getBoundingClientRect().right ?? at.right;
    m.style.left = `${Math.max(8, Math.min(side + 6, innerWidth - m.offsetWidth - 8))}px`;
    m.style.top = `${Math.max(8, Math.min(at.top - 40, innerHeight - m.offsetHeight - 8))}px`;
    m.querySelector<HTMLElement>('.look-icons [tabindex="0"]')?.focus();
  }, [anchor]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const down = (e: Event) => { if (!box.current?.contains(e.target as Node)) close.current(false); };
    const resized = () => close.current(false);
    document.addEventListener("mousedown", down);
    window.addEventListener("resize", resized);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("resize", resized); };
  }, []);

  return (
    <div ref={box} popover="manual" className="look-editor" role="dialog" aria-label={`Icon and colour of ${name}`}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(true); } }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) onClose(false); }}>
      <div className="look-head" title={path}><ProjectIcon look={look} /><span>{name}</span></div>
      <div className="pc look-icons" style={tint(look)} role="radiogroup" aria-label="Icon" onKeyDown={arrows}>
        {icons.map((id, i) => {
          const on = look.icon === id;
          return (
            <button key={id} role="radio" aria-checked={on} tabIndex={on || (!drawn && i === 0) ? 0 : -1} aria-label={PROJECT_ICONS[id]!.label} title={PROJECT_ICONS[id]!.label}
              onClick={() => onLook({ icon: id })}><ProjectGlyph icon={id} /></button>
          );
        })}
      </div>
      <label className="look-mark">Or a letter or emoji
        <input value={mark} placeholder={lastMark(name.slice(0, 1)).toUpperCase()} onFocus={(e) => e.target.select()}
          onChange={(e) => { const next = lastMark(e.target.value); setMark(next); if (next) onLook({ icon: next }); }} />
      </label>
      <div className="look-colors">
        <div role="radiogroup" aria-label="Colour" onKeyDown={arrows}>
          {colors.map((id, i) => {
            const on = look.color === id;
            return (
              <button key={id} className="pc look-color" style={tint({ icon: look.icon, color: id })} role="radio" aria-checked={on}
                tabIndex={on || (!named && i === 0) ? 0 : -1} aria-label={PROJECT_COLORS[id]!.label} title={PROJECT_COLORS[id]!.label} onClick={() => onLook({ color: id })} />
            );
          })}
        </div>
        <input type="color" className={named ? "" : "on"} value={colorHex(look.color)} aria-label="Your own colour" title="Your own colour"
          onChange={(e) => onLook({ color: e.target.value })} />
      </div>
      {place && place.of > 1 && (
        <div className="look-row">
          <span className="muted">Number {place.at + 1} of {place.of}</span>
          <button className="btn-small" aria-disabled={place.at === 0} onClick={() => onMove(-1)}>Move earlier</button>
          <button className="btn-small" aria-disabled={place.at === place.of - 1} onClick={() => onMove(1)}>Move later</button>
        </div>
      )}
      <div className="look-row end">
        <button className="btn-small" onClick={() => onLook(null)} title="Let Agent Zoo pick again">Use automatic</button>
        <button className="btn-small primary" onClick={() => onClose(true)}>Done</button>
      </div>
    </div>
  );
}
