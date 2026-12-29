// Crews: an agent and the helpers it started, however deep. Agents only write within their crew
// (src/main/together/crews.ts, the Mailroom in the page). A crew goes by its lead's handle.

import "./together";
import type { Person } from "./together";

export const CREW_PAUSED = "This crew paused after a lot of letters without you.";

export interface PausedCrew { project: string; crew: string; count: number; waiting: number }
export interface CrewState {
  /** Where the user put someone: "project\nhandle" → the crew's lead, or their own handle for a crew of their own. */
  moved: Record<string, string>;
  /** Crews the user never wants paused, as "project\nlead". */
  always: string[];
  paused: PausedCrew[];
}

export const crewKey = (project: string, handle: string) => `${project}\n${handle}`;

/** The lead of someone's crew: follows who started whom, unless the user moved someone on the way. */
export function crewOf(people: Person[], moved: CrewState["moved"], who: Pick<Person, "handle" | "project" | "parent">): string {
  const seen = new Set<string>();
  let at = who;
  while (!seen.has(at.handle)) {
    seen.add(at.handle);
    const next = moved[crewKey(at.project, at.handle)] ?? at.parent;
    if (!next || next === at.handle) break;
    const up = people.find((p) => p.project === at.project && p.handle === next);
    // A lead whose chat is long gone still holds its crew together.
    if (!up) return next;
    at = up;
  }
  return at.handle;
}

declare module "./together" {
  interface ZooEvents { "crews:state": CrewState }
  interface ZooCalls {
    "crews:state": { in: {}; out: CrewState };
    /** Puts an agent (and the helpers it started) in another crew. `crew` is that crew's lead; leave it out for a crew of its own. */
    "crews:move": { in: { project: string; handle: string; crew?: string }; out: void };
    /** Lets a paused crew go on. `always`: whether to never pause it again. */
    "crews:resume": { in: { project: string; crew: string; always?: boolean }; out: void };
  }
}
