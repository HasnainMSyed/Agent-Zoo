// The projects kept in the left panel: which ones show and in what order, and which session a switch
// goes back to, and each project's icon and colour. No React here, so it can be tested on its own.

import { PROJECT_COLORS, PROJECT_ICONS } from "./project-icons";

/** `icon` is a name from PROJECT_ICONS, or one letter or emoji. `color` is a name from PROJECT_COLORS, or "#rrggbb". */
export interface ProjectLook { icon: string; color: string }

export interface ProjectState {
  /** Projects kept in the panel, in the order they were added. A row never moves by itself. */
  chosen: string[];
  /** The user has ticked or unticked one; from then on nothing is added by itself. */
  byHand: boolean;
  /** Project → the session last used there ("agent:id", or the app's own id before the agent gives one). */
  last: Record<string, string>;
  /** Project → its icon and colour. Filled in for kept ones, so a look never changes by itself. */
  looks: Record<string, Partial<ProjectLook>>;
  /** The kept projects as a grid of icons, or as a list with their names. */
  view: "grid" | "list";
  /** Folded away to one line. */
  folded: boolean;
}

export const NO_PROJECTS: ProjectState = { chosen: [], byHand: false, last: {}, looks: {}, view: "grid", folded: false };
/** How many projects are kept by themselves, before the user chooses. */
export const AUTO_KEPT = 6;

/** What was stored, in the right shape whatever it holds. */
export function cleanProjects(raw: unknown): ProjectState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ProjectState>;
  return {
    chosen: Array.isArray(r.chosen) ? r.chosen.filter((k): k is string => typeof k === "string") : [],
    byHand: r.byHand === true,
    last: r.last && typeof r.last === "object" ? r.last : {},
    looks: Object.fromEntries(Object.entries(r.looks && typeof r.looks === "object" ? r.looks : {})
      .flatMap(([key, look]) => { const ok = cleanLook(look); return ok ? [[key, ok]] : []; })),
    view: r.view === "list" ? "list" : "grid",
    folded: r.folded === true,
  };
}

const graphemes = (text: string) => Array.from(new Intl.Segmenter().segment(text), (s) => s.segment);
/** The last letter or emoji typed, so typing over the old one replaces it. */
export const lastMark = (text: string) => graphemes(text.trim()).pop() ?? "";

const isIcon = (v: unknown): v is string => typeof v === "string" && v.length <= 32 && (Object.hasOwn(PROJECT_ICONS, v) || (v === v.trim() && graphemes(v).length === 1));
const isColor = (v: unknown): v is string => typeof v === "string" && (Object.hasOwn(PROJECT_COLORS, v) || /^#[0-9a-f]{6}$/i.test(v));

function cleanLook(raw: unknown): Partial<ProjectLook> | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ProjectLook>;
  const look = { ...(isIcon(r.icon) && { icon: r.icon }), ...(isColor(r.color) && { color: r.color }) };
  return Object.keys(look).length ? look : null;
}

export const colorHex = (color: string) => PROJECT_COLORS[color]?.hex ?? color;

/** FNV-1a with a final stir, so that paths that differ by one character land far apart. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

/** The first choice, counting on from the path's own, among those used least. */
function pick(from: string[], start: number, used: (string | undefined)[]): string {
  const count = (v: string) => used.filter((u) => u === v).length;
  let best = from[start % from.length]!;
  for (let i = 1; i < from.length && count(best); i++) {
    const next = from[(start + i) % from.length]!;
    if (count(next) < count(best)) best = next;
  }
  return best;
}

/** What a project looks like without being told: from its path, steering clear of looks already taken. */
export function autoLook(key: string, taken: Partial<ProjectLook>[] = []): ProjectLook {
  const h = hash(key);
  return {
    icon: pick(Object.keys(PROJECT_ICONS), h >>> 8, taken.map((t) => t.icon)),
    color: pick(Object.keys(PROJECT_COLORS), h, taken.map((t) => t.color)),
  };
}

export function lookOf(state: ProjectState, key: string): ProjectLook {
  const own = state.looks[key];
  if (own?.icon && own.color) return { icon: own.icon, color: own.color };
  return { ...autoLook(key, state.chosen.flatMap((k) => (k !== key && state.looks[k] ? [state.looks[k]] : []))), ...own };
}

/** Writes down the look of every kept project that has none yet. Returns the same object when nothing changes. */
export function settleLooks(state: ProjectState): ProjectState {
  let next = state;
  for (const key of state.chosen) {
    if (next.looks[key]?.icon && next.looks[key].color) continue;
    next = { ...next, looks: { ...next.looks, [key]: lookOf(next, key) } };
  }
  return next;
}

/** The user's own icon or colour; null goes back to the automatic look. */
export function setLook(state: ProjectState, key: string, patch: Partial<ProjectLook> | null): ProjectState {
  const looks = { ...state.looks };
  if (patch) looks[key] = { ...lookOf(state, key), ...cleanLook(patch) };
  else delete looks[key];
  return { ...state, looks };
}

/** Moves a kept project to where another one is; the shortcut numbers follow. */
export function moveChosen(state: ProjectState, key: string, to: string): ProjectState {
  const from = state.chosen.indexOf(key), at = state.chosen.indexOf(to);
  if (from < 0 || at < 0 || from === at) return state;
  const chosen = state.chosen.filter((k) => k !== key);
  chosen.splice(at, 0, key);
  return { ...state, chosen };
}

export interface ProjectUse { key: string; latest: number; pinned: boolean }

/**
 * Until the user chooses, the most recently used projects are kept, up to AUTO_KEPT. The first time,
 * pinned folders and the project on show come too. Returns the same object when nothing changes.
 */
export function settleChosen(state: ProjectState, projects: ProjectUse[], current?: string): ProjectState {
  if (state.byHand) return state;
  const rest = projects.filter((p) => !state.chosen.includes(p.key)).sort((a, b) => b.latest - a.latest);
  const first = state.chosen.length ? [] : rest.filter((p) => p.pinned || p.key === current);
  const room = Math.max(0, AUTO_KEPT - state.chosen.length - first.length);
  const add = new Set([...first, ...rest.filter((p) => !first.includes(p)).slice(0, room)]);
  if (!add.size) return state;
  return { ...state, chosen: [...state.chosen, ...rest.filter((p) => add.has(p)).map((p) => p.key)] };
}

/** The user's own tick or untick. */
export function toggleChosen(state: ProjectState, key: string): ProjectState {
  const chosen = state.chosen.includes(key) ? state.chosen.filter((k) => k !== key) : [...state.chosen, key];
  return { ...state, chosen, byHand: true };
}

/** Adds projects the user has just asked for (a pinned or dropped folder). */
export function keepChosen(state: ProjectState, keys: string[]): ProjectState {
  const add = keys.filter((k) => !state.chosen.includes(k));
  return add.length ? { ...state, chosen: [...state.chosen, ...add] } : state;
}

export function rememberSession(state: ProjectState, project: string, ref: string): ProjectState {
  return state.last[project] === ref ? state : { ...state, last: { ...state.last, [project]: ref } };
}

export type Activity = "waiting" | "working";

/**
 * The panel's rows: the chosen projects, then (marked as visiting) the one on show if it isn't one of
 * them, and any other where an agent waits for an answer. A row's place is its shortcut number.
 */
export function panelRows(chosen: string[], all: string[], current: string | undefined, activity: ReadonlyMap<string, Activity>): { key: string; visiting: boolean }[] {
  const there = new Set(all);
  return [
    ...chosen.filter((k) => there.has(k)).map((key) => ({ key, visiting: false })),
    ...all.filter((k) => !chosen.includes(k) && (k === current || activity.get(k) === "waiting")).map((key) => ({ key, visiting: true })),
  ];
}

export interface OpenThere { id: string; ref: string; helper?: boolean }
export interface AsleepThere { ref: string; updatedAt: number; elsewhere?: boolean }

/**
 * Where switching to a project goes: the session last used there, else an open one, else the one
 * used most recently. One that's running somewhere else is never started by a switch.
 */
export function returnTo(last: string | undefined, open: OpenThere[], asleep: AsleepThere[]): { open: string } | { resume: string } | null {
  const same = open.find((o) => o.ref === last || o.id === last);
  if (same) return { open: same.id };
  const slept = asleep.find((a) => a.ref === last);
  if (slept) return slept.elsewhere ? null : { resume: slept.ref };
  const other = open.find((o) => !o.helper) ?? open[0];
  if (other) return { open: other.id };
  const recent = asleep.filter((a) => !a.elsewhere).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return recent ? { resume: recent.ref } : null;
}

/** For projects that share a name: the nearest folders above that tell them apart. */
export function parentHints(projects: { key: string; name: string; path: string }[]): Map<string, string> {
  const hints = new Map<string, string>();
  const above = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(0, -1);
  for (const p of projects) {
    const twins = projects.filter((o) => o.key !== p.key && o.name === p.name);
    if (!twins.length) continue;
    const mine = above(p.path);
    let depth = 1;
    while (depth < mine.length && twins.some((o) => above(o.path).slice(-depth).join("/") === mine.slice(-depth).join("/"))) depth++;
    hints.set(p.key, mine.slice(-depth).join("/") || "/");
  }
  return hints;
}

/** Ctrl (Cmd on a Mac) + 1…9 → 0…8. By the key's place, so it works where digits need Shift. */
export function shortcutIndex(e: { code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean }, mac: boolean): number | null {
  if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey || e.repeat) return null;
  const digit = /^Digit([1-9])$/.exec(e.code);
  return digit ? Number(digit[1]) - 1 : null;
}
