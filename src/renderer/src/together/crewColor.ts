// Every crew gets a colour, the same in the sidebar and the Mailroom. Crews on screen together get different ones.

import type { CSSProperties } from "react";
import { crewKey } from "@shared/crews";

const HUES = [210, 28, 145, 285, 50, 340, 180, 250];
const given = new Map<string, number>();

export function crewStyle(project: string, lead: string): CSSProperties {
  const key = crewKey(project, lead);
  if (!given.has(key)) given.set(key, HUES[given.size % HUES.length]!);
  return { "--crew": `hsl(${given.get(key)} 65% 55%)` } as CSSProperties;
}
