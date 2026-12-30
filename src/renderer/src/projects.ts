// The projects kept in the left panel: which ones show and in what order, and which session a switch
// goes back to. No React here, so it can be tested on its own.

export interface ProjectState {
  /** Projects kept in the panel, in the order they were added. A row never moves by itself. */
  chosen: string[];
  /** The user has ticked or unticked one; from then on nothing is added by itself. */
  byHand: boolean;
  /** Project → the session last used there ("agent:id", or the app's own id before the agent gives one). */
  last: Record<string, string>;
}

export const NO_PROJECTS: ProjectState = { chosen: [], byHand: false, last: {} };
/** How many projects are kept by themselves, before the user chooses. */
export const AUTO_KEPT = 6;

/** What was stored, in the right shape whatever it holds. */
export function cleanProjects(raw: unknown): ProjectState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ProjectState>;
  return {
    chosen: Array.isArray(r.chosen) ? r.chosen.filter((k): k is string => typeof k === "string") : [],
    byHand: r.byHand === true,
    last: r.last && typeof r.last === "object" ? r.last : {},
  };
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
