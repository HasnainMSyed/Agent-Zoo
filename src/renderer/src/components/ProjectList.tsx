// The projects kept in the left panel, as a grid of icons or one line each: click one (or Ctrl+1…9) to go
// to it. Right-click changes its icon and colour. The line under them opens the list of every project,
// which is the one place to choose what's kept. All of it folds away to one line.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import type { Activity, ProjectLook } from "../projects";
import { ProjectGlyph, ProjectIcon, gridStep, tint } from "./ProjectLook";

export const MAC = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");
export const shortcutLabel = (i: number) => (i < 9 ? `${MAC ? "⌘" : "Ctrl+"}${i + 1}` : "");

export interface ProjectLine {
  key: string; name: string; path: string;
  /** The folder above, when another project has the same name. */
  hint?: string;
  look: ProjectLook;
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

const Control = ({ d }: { d: string }) => <svg className="project-control" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
const GRID = "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z";
const LINES = "M9 6h11M9 12h11M9 18h11M4 6h.010M4 12h.010M4 18h.010";
const PENCIL = "M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z";
const DRAG_TYPE = "application/x-zoo-project";

export function ProjectList({ rows, all, current, chosen, view, folded, onView, onFold, onGo, onAll, onToggle, onMove, onEdit, plus }: {
  rows: (ProjectLine & { visiting: boolean })[]; all: ProjectLine[];
  /** The project on show; undefined when they all are. */
  current?: string;
  chosen: string[]; view: "grid" | "list"; folded: boolean;
  onView: (view: "grid" | "list") => void; onFold: (folded: boolean) => void;
  onGo: (key: string) => void; onAll: () => void; onToggle: (key: string) => void;
  /** Puts a kept project where another one is. */
  onMove: (key: string, to: string) => void;
  /** Opens the icon and colour window beside `anchor`. */
  onEdit: (key: string, anchor: HTMLElement) => void;
  /** The "+" of the project on show. */
  plus?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null), lines = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  const hidden = all.filter((p) => !rows.some((r) => r.key === p.key));
  const busy = hidden.filter((p) => p.activity === "working").length;
  const grid = view === "grid";
  const here = rows.find((p) => p.key === current);

  // Many kept projects scroll; the one on show stays in sight. (Not scrollIntoView: that moves the panel too.)
  useEffect(() => {
    const list = lines.current;
    if (!list) return;
    const reveal = () => {
      const row = list.querySelector<HTMLElement>("[data-on]");
      if (!row) return;
      const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (top < 5) list.scrollTop += top - 5;
      else if (top + row.offsetHeight > list.clientHeight - 5) list.scrollTop += top + row.offsetHeight - list.clientHeight + 5;
    };
    reveal();
    // The box also shrinks when "Needs you" appears above it.
    const watch = new ResizeObserver(reveal);
    watch.observe(list);
    return () => watch.disconnect();
  }, [current, rows.length, view, folded]);

  // The grid is one stop for Tab; the arrows move inside it.
  const [at, setAt] = useState<string>();
  const stop = [at, current, rows[0]?.key].find((k) => rows.some((r) => r.key === k));
  const [tip, setTip] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const tipped = tip && rows.find((p) => p.key === tip.key);

  // After a move or folding, the focus goes back to where it was: React takes it away with the element.
  const refocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    box.current?.querySelector<HTMLElement>(want)?.focus();
  });
  const [said, setSaid] = useState("");
  const dragged = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const move = (key: string, to: string) => {
    const place = rows.findIndex((r) => r.key === to), p = rows.find((r) => r.key === key);
    if (!p || place < 0 || key === to) return;
    setTip(null);
    onMove(key, to);
    setSaid(`${p.name} is now number ${place + 1}`);
  };
  /** What a tile and a line share: going there, changing its look, and moving it. */
  const item = (p: ProjectLine & { visiting: boolean }, i: number) => ({
    "data-key": p.key,
    "data-on": p.key === current || undefined,
    onClick: () => { setTip(null); onGo(p.key); },
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); setTip(null); onEdit(p.key, e.currentTarget); },
    "aria-current": p.key === current || undefined,
    "aria-keyshortcuts": i < 9 ? `${MAC ? "Meta" : "Control"}+${i + 1}` : undefined,
    draggable: !p.visiting,
    onDragStart: (e: React.DragEvent) => { dragged.current = p.key; setTip(null); e.dataTransfer.setData(DRAG_TYPE, p.key); e.dataTransfer.effectAllowed = "move"; },
    onDragEnd: () => { dragged.current = null; setOver(null); },
    onDragOver: (e: React.DragEvent) => { if (p.visiting || !e.dataTransfer.types.includes(DRAG_TYPE)) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (p.key !== dragged.current) setOver(p.key); },
    onDragLeave: () => setOver((k) => (k === p.key ? null : k)),
    onDrop: (e: React.DragEvent) => { const key = e.dataTransfer.getData(DRAG_TYPE); setOver(null); if (key && !p.visiting) { e.preventDefault(); move(key, p.key); } },
  });

  const onKeyDown = (e: React.KeyboardEvent) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
    if (e.key === "Escape" && tip) { e.preventDefault(); e.stopPropagation(); setTip(null); return; }
    if (!from) return;
    const items = Array.from(lines.current!.querySelectorAll<HTMLElement>("[data-key]"));
    const i = items.indexOf(from);
    const to = grid ? gridStep(items, i, e.key)
      : e.key === "ArrowUp" ? Math.max(0, i - 1) : e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.altKey) { items[to]!.focus(); return; }
    const p = rows[i]!, target = rows[to]!;
    if (p.visiting || target.visiting) return;
    refocus.current = `[data-key="${CSS.escape(p.key)}"]`;
    move(p.key, target.key);
  };

  const fold = (next: boolean) => { setTip(null); setOpen(false); refocus.current = next ? ".project-open" : ".project-fold"; onFold(next); };

  if (folded) {
    const asks = all.some((p) => p.activity === "waiting"), works = all.some((p) => p.activity === "working");
    return (
      <div ref={box} className="projects several folded">
        <button className="project-open" aria-expanded={false} onClick={() => fold(false)} title="Show the projects"
          aria-label={["Show the projects", here && `${here.name} is open`, asks ? "an agent needs you" : works && "agents are working"].filter(Boolean).join(", ")}>
          <Control d="M9 6l6 6-6 6" />
          {here ? <><ProjectIcon look={here.look} /><Name p={here} /></> : <span className="project-name">Projects</span>}
          {asks ? <span className="tile-badge asks" aria-hidden="true">!</span> : works && <span className="tile-badge busy" aria-hidden="true" />}
        </button>
        {plus}
      </div>
    );
  }

  return (
    <div ref={box} className={`projects ${rows.length > 1 ? "several" : ""} ${grid ? "as-grid" : "as-list"}`} onKeyDown={onKeyDown}>
      <div className="project-head">
        <span className="project-title">Projects</span>
        <span className="project-views" role="group" aria-label="How projects are shown">
          <button aria-pressed={grid} aria-label="Icons only" title="Show icons only" onClick={() => onView("grid")}><Control d={GRID} /></button>
          <button aria-pressed={!grid} aria-label="Icons and names" title="Show icons and names" onClick={() => onView("list")}><Control d={LINES} /></button>
        </span>
        <button className="project-fold" aria-expanded={true} aria-label="Fold the projects away" title="Fold the projects away" onClick={() => fold(true)}><Control d="M6 15l6-6 6 6" /></button>
      </div>
      <div ref={lines} className={`project-lines ${grid ? "tiles" : ""}`} role="group" aria-label="Projects" onScroll={() => setTip(null)} onMouseLeave={() => setTip(null)}>
        {rows.map((p, i) => {
          const on = p.key === current, keys = shortcutLabel(i);
          const state = [p.visiting && "not kept in the panel", p.activity && `an agent is ${ACTIVITY[p.activity]}`].filter(Boolean) as string[];
          if (grid) return (
            <button key={p.key} {...item(p, i)} style={tint(p.look)} tabIndex={p.key === stop ? 0 : -1}
              className={`pc project-tile ${on ? "on" : ""} ${p.visiting ? "visiting" : ""} ${over === p.key ? "over" : ""}`}
              aria-label={[p.name, p.hint, ...state].filter(Boolean).join(", ")}
              onMouseEnter={(e) => setTip({ key: p.key, anchor: e.currentTarget })}
              onFocus={(e) => { setAt(p.key); if (e.currentTarget.matches(":focus-visible")) setTip({ key: p.key, anchor: e.currentTarget }); }}
              onBlur={() => setTip(null)}>
              <ProjectGlyph icon={p.look.icon} />
              {p.activity === "waiting" ? <span className="tile-badge asks" aria-hidden="true">!</span> : p.activity === "working" && <span className="tile-badge busy" aria-hidden="true" />}
            </button>
          );
          return (
            <div key={p.key} style={tint(p.look)} className={`pc project-line ${on ? "on" : ""} ${p.visiting ? "visiting" : ""} ${over === p.key ? "over" : ""}`}>
              <button className="project-go" {...item(p, i)}
                title={[p.name, p.path, p.visiting && "Not kept in the panel", p.activity && `An agent is ${ACTIVITY[p.activity]}`, keys, "Right-click to change its icon and colour"].filter(Boolean).join("\n")}>
                <ProjectIcon look={p.look} /><Name p={p} /><Mark activity={p.activity} />
              </button>
              {on && plus}
            </div>
          );
        })}
      </div>
      {grid && here && <div className="project-now"><Name p={here} />{plus}</div>}
      <button ref={more} className={`project-more ${current === undefined ? "on" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}
        title="Choose which projects stay here, or go to another one">
        <span>{current === undefined ? "All projects shown" : hidden.length === 0 ? "Choose projects" : hidden.length === 1 ? "1 more project" : `${hidden.length} more projects`}</span>
        {busy > 0 && <span className="project-more-busy"><span className="project-busy" aria-hidden="true" />{busy} working</span>}
      </button>
      {open && <Picker anchor={more} all={all} chosen={chosen} current={current} onGo={onGo} onAll={onAll} onToggle={onToggle}
        onEdit={(key) => { setOpen(false); onEdit(key, more.current!); }}
        onClose={(refocus) => { setOpen(false); if (refocus) more.current?.focus(); }} />}
      {tipped && <Tip anchor={tip.anchor} p={tipped} keys={shortcutLabel(rows.indexOf(tipped))} />}
      <span className="sr-only" aria-live="polite">{said}</span>
    </div>
  );
}

/** The name of the icon under the pointer or the focus, right away. The button's own label says the same to screen readers. */
function Tip({ anchor, p, keys }: { anchor: HTMLElement; p: ProjectLine & { visiting: boolean }; keys: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const m = box.current!, at = anchor.getBoundingClientRect();
    if (!m.matches(":popover-open")) m.showPopover();
    const below = at.bottom + 8;
    m.style.top = `${below + m.offsetHeight <= innerHeight - 8 ? below : at.top - 8 - m.offsetHeight}px`;
    m.style.left = `${Math.max(8, Math.min(at.left + at.width / 2 - m.offsetWidth / 2, innerWidth - m.offsetWidth - 8))}px`;
  });
  return (
    <div ref={box} popover="manual" className="project-tip" aria-hidden="true">
      <strong>{p.name}</strong>
      <span>{p.path}</span>
      {p.activity && <span>An agent is {ACTIVITY[p.activity]}</span>}
      {p.visiting && <span>Not kept in the panel</span>}
      <span>{[keys, "Right-click to change the icon"].filter(Boolean).join(" · ")}</span>
    </div>
  );
}

/** Every project: tick to keep it in the panel, click its name to go there. */
function Picker({ anchor, all, chosen, current, onGo, onAll, onToggle, onEdit, onClose }: {
  anchor: React.RefObject<HTMLButtonElement | null>; all: ProjectLine[]; chosen: string[]; current?: string;
  onGo: (key: string) => void; onAll: () => void; onToggle: (key: string) => void; onEdit: (key: string) => void; onClose: (refocus: boolean) => void;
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
      const inRow = Array.from(at.closest(".project-choice")?.querySelectorAll<HTMLElement>("button") ?? []);
      const other = inRow[inRow.indexOf(at) + (e.key === "ArrowLeft" ? -1 : 1)];
      if (other) { e.preventDefault(); other.focus(); }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    // Up and down stay in the column: the ticks, the names, or the pencils.
    const column = at.classList.contains("check") ? ".check" : at.classList.contains("project-edit") ? ".project-edit" : ".project-go";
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
              <button className="project-go" onClick={() => go(p.key)} title={`Go to ${p.name}\n${p.path}`}
                onContextMenu={(e) => { e.preventDefault(); onEdit(p.key); }}><ProjectIcon look={p.look} /><Name p={p} /><Mark activity={p.activity} /></button>
              <button className="project-edit" aria-label={`Change the icon and colour of ${p.name}`} title="Change its icon and colour" onClick={() => onEdit(p.key)}><Control d={PENCIL} /></button>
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
