// Every crew gets a colour, the same in the sidebar and the Mailroom, and it keeps it. Crews of one
// project get different ones for as long as there are enough.

import type { CSSProperties } from "react";
import { crewKey } from "@shared/crews";

const HUES = [210, 28, 145, 285, 50, 340, 180, 250];
const KEY = "zoo.crewColors";
/** Crews remembered; the oldest are forgotten first. */
const MOST = 300;

interface Given { project: string; hue: number }
let given: Map<string, Given> | null = null;

/** What was stored, without anything that isn't a crew's colour. */
function load(): Map<string, Given> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Map((Array.isArray(raw) ? raw : []).flatMap((x) =>
      Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string" && HUES.includes(x[2]) ? [[x[0], { project: x[1], hue: x[2] }] as const] : []));
  } catch { return new Map(); }
}

export function crewHue(project: string, lead: string): number {
  given ??= load();
  const key = crewKey(project, lead), own = given.get(key);
  if (own) return own.hue;
  const used = [...given.values()], here = used.filter((g) => g.project === project);
  const count = (list: Given[], hue: number) => list.filter((g) => g.hue === hue).length;
  const hue = [...HUES].sort((a, b) => count(here, a) - count(here, b) || count(used, a) - count(used, b))[0]!;
  given.set(key, { project, hue });
  while (given.size > MOST) given.delete(given.keys().next().value!);
  try { localStorage.setItem(KEY, JSON.stringify([...given].map(([k, g]) => [k, g.project, g.hue]))); } catch { /* it still has its colour until the app closes */ }
  return hue;
}

export const crewStyle = (project: string, lead: string) => ({ "--crew": `hsl(${crewHue(project, lead)} 65% 55%)` }) as CSSProperties;
