// The projects kept in the left panel, one line each: click one (or Ctrl+1…9) to go to it. The line
// under them opens the list of every project, which is the one place to choose what's kept.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import type { Activity } from "../projects";

export const MAC = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");
export const shortcutLabel = (i: number) => (i < 9 ? `${MAC ? "⌘" : "Ctrl+"}${i + 1}` : "");

export interface ProjectLine {
  key: string; name: string; path: string;
  /** The folder above, when another project has the same name. */
  hint?: string;
  activity?: Activity;
  latest: number;
}

const ACTIVITY: Record<Activity, string> = { waiting: "waiting for you", working: "working" };

const Mark = ({ activity }: { activity?: Activity }) => activity === "waiting"
  ? <span className="project-asks">needs you</span>
  : activity === "working" ? <span className="project-busy" role="img" aria-label="working" /> : null;

const Name = ({ p }: { p: ProjectLine }) => (
  <><span className="project-name">{p.name}</span>{p.hint && <span className="project-hint">{p.hint}</span>}</>
);

export function ProjectList({ rows, all, current, chosen, onGo, onAll, onToggle, plus }: {
  rows: (ProjectLine & { visiting: boolean })[]; all: ProjectLine[];
  /** The project on show; undefined when they all are. */
  current?: string;
  chosen: string[]; onGo: (key: string) => void; onAll: () => void; onToggle: (key: string) => void;
  /** The "+" of the project on show. */
  plus?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null), lines = useRef<HTMLDivElement>(null);
  const hidden = all.filter((p) => !rows.some((r) => r.key === p.key));
  const busy = hidden.filter((p) => p.activity === "working").length;

  // Many kept projects scroll; the one on show stays in sight. (Not scrollIntoView: that moves the panel too.)
  useEffect(() => {
    const box = lines.current;
    if (!box) return;
    const reveal = () => {
      const row = box.querySelector<HTMLElement>(".project-line.on");
      if (!row) return;
      const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (top < 0) box.scrollTop += top;
      else if (top + row.offsetHeight > box.clientHeight) box.scrollTop += top + row.offsetHeight - box.clientHeight;
    };
    reveal();
    // The box also shrinks when "Needs you" appears above it.
    const watch = new ResizeObserver(reveal);
    watch.observe(box);
    return () => watch.disconnect();
  }, [current, rows.length]);

  return (
    <div className={`projects ${rows.length > 1 ? "several" : ""}`}>
      <div ref={lines} className="project-lines" role="group" aria-label="Projects">
        {rows.map((p, i) => {
          const on = p.key === current, keys = shortcutLabel(i);
          return (
            <div key={p.key} className={`project-line ${on ? "on" : ""} ${p.visiting ? "visiting" : ""}`}>
              <button className="project-go" onClick={() => onGo(p.key)} aria-current={on || undefined}
                aria-keyshortcuts={i < 9 ? `${MAC ? "Meta" : "Control"}+${i + 1}` : undefined}
                title={[p.name, p.path, p.visiting && "Not kept in the panel", p.activity && `An agent is ${ACTIVITY[p.activity]}`, keys].filter(Boolean).join("\n")}>
                <Name p={p} /><Mark activity={p.activity} />
              </button>
              {on && plus}
            </div>
          );
        })}
      </div>
      <button ref={more} className={`project-more ${current === undefined ? "on" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}
        title="Choose which projects stay here, or go to another one">
        <span>{current === undefined ? "All projects shown" : hidden.length === 0 ? "Choose projects" : hidden.length === 1 ? "1 more project" : `${hidden.length} more projects`}</span>
        {busy > 0 && <span className="project-more-busy"><span className="project-busy" aria-hidden="true" />{busy} working</span>}
      </button>
      {open && <Picker anchor={more} all={all} chosen={chosen} current={current} onGo={onGo} onAll={onAll} onToggle={onToggle}
        onClose={(refocus) => { setOpen(false); if (refocus) more.current?.focus(); }} />}
    </div>
  );
}

/** Every project: tick to keep it in the panel, click its name to go there. */
function Picker({ anchor, all, chosen, current, onGo, onAll, onToggle, onClose }: {
  anchor: React.RefObject<HTMLButtonElement | null>; all: ProjectLine[]; chosen: string[]; current?: string;
  onGo: (key: string) => void; onAll: () => void; onToggle: (key: string) => void; onClose: (refocus: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // The order is taken once, so ticking never moves a row from under the pointer: first those that
  // aren't kept (busy ones, then the latest), then the kept ones as they stand in the panel.
  const [order] = useState(() => {
    const rank = (p: ProjectLine) => (p.activity === "waiting" ? 0 : p.activity === "working" ? 1 : 2);
    const others = all.filter((p) => !chosen.includes(p.key)).sort((a, b) => rank(a) - rank(b) || b.latest - a.latest);
    return { keys: [...others.map((p) => p.key), ...chosen], others: others.length };
  });
  const q = query.trim().toLowerCase();
  const found = [...order.keys, ...all.map((p) => p.key).filter((k) => !order.keys.includes(k))]
    .flatMap((k, i) => {
      const p = all.find((x) => x.key === k);
      return p && (!q || `${p.name} ${p.path}`.toLowerCase().includes(q)) ? [{ p, kept: i >= order.others }] : [];
    });
  const search = all.length > 8;

  useLayoutEffect(() => {
    const m = box.current, b = anchor.current;
    if (!m || !b) return;
    m.showPopover();
    const at = b.getBoundingClientRect(), below = at.bottom + 4;
    m.style.top = `${Math.max(8, Math.min(below, innerHeight - m.offsetHeight - 8))}px`;
    m.style.left = `${Math.max(8, Math.min(at.left, innerWidth - m.offsetWidth - 8))}px`;
    (m.querySelector<HTMLElement>("input") ?? m.querySelector<HTMLElement>(".project-go"))?.focus();
  }, [anchor]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const down = (e: Event) => { if (!box.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) close.current(false); };
    const resized = () => close.current(false);
    document.addEventListener("mousedown", down);
    window.addEventListener("resize", resized);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("resize", resized); };
  }, [anchor]);

  const go = (key: string) => { onClose(true); onGo(key); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(true); return; }
    const at = document.activeElement as HTMLElement, typing = at.tagName === "INPUT";
    if (typing && e.key === "Enter") { e.preventDefault(); if (found[0]) go(found[0].p.key); return; }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !typing) {
      const other = at.closest(".project-choice")?.querySelector<HTMLElement>(e.key === "ArrowLeft" ? ".check" : ".project-go");
      if (other) { e.preventDefault(); other.focus(); }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    // Up and down stay in the column: the ticks, or the names.
    const column = at.classList.contains("check") ? ".check" : ".project-go";
    const list = Array.from(box.current!.querySelectorAll<HTMLElement>(`.project-choice ${column}, .project-every`));
    const i = list.indexOf(at), down = e.key === "ArrowDown";
    if (i === 0 && !down && search) box.current!.querySelector("input")!.focus();
    else list[i < 0 ? (down ? 0 : list.length - 1) : (i + (down ? 1 : -1) + list.length) % list.length]?.focus();
  };

  return (
    <div ref={box} popover="manual" className="project-picker" role="dialog" aria-label="Choose projects" onKeyDown={onKeyDown}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && e.relatedTarget !== anchor.current) onClose(false); }}>
      <div className="files-menu-where">Tick the projects to keep in the panel</div>
      {search && <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a project" aria-label="Find a project" />}
      <div className="project-choices">
        {found.map(({ p, kept }, i) => {
          const on = chosen.includes(p.key);
          return (
            <div key={p.key} className={`project-choice ${p.key === current ? "on" : ""} ${kept && i > 0 && !found[i - 1]!.kept ? "first-kept" : ""}`}>
              <button className={`check ${on ? "on" : ""}`} role="checkbox" aria-checked={on} aria-label={`Keep ${p.name} in the panel`} title={on ? "Take off the panel" : "Keep in the panel"} onClick={() => onToggle(p.key)} />
              <button className="project-go" onClick={() => go(p.key)} title={`Go to ${p.name}\n${p.path}`}><Name p={p} /><Mark activity={p.activity} /></button>
            </div>
          );
        })}
        {!found.length && <p className="muted small pad">Nothing matches “{query}”.</p>}
      </div>
      <button className="project-every" onClick={() => { onClose(true); onAll(); }}>Show all projects together</button>
      <p className="project-keys">{MAC ? "⌘1 to ⌘9" : "Ctrl+1 to Ctrl+9"} goes to the projects in the panel</p>
    </div>
  );
}
