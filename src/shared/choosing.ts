// What an agent reads before it hands out work: who already knows the job, which models there are,
// and what the user prefers. It's part of an answer it asks for, so other sessions don't pay for it.

import type { ModelOption } from "./commands";
import type { AgentId } from "./events";
import type { Person } from "./together";
import { inWords } from "./budget";

/** "UI and design" → Gemini, as the user set it. */
export interface Favourite { task: string; agent: AgentId; model?: string; effort?: string }
export const MAX_FAVOURITES = 20;
export const TASK_IDEAS = ["UI and design", "Hard bugs", "Reviews", "Tests", "Small fixes", "Research", "Writing", "3D", "Video and audio", "Games"];

/** One short line, without anything that could pass for the app's own tags. */
const plain = (s: unknown, max: number) => { const t = String(s ?? "").replace(/[<>\s]+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

/** One line per agent. Older models with the same description as a newer one, and earlier generations, are left out. */
export function modelLine(agent: AgentId, models: ModelOption[], most = 5): string | undefined {
  const seen = new Set<string>(), out: string[] = [];
  for (const m of models) {
    const about = plain(m.description, 70).replace(/\.$/, "");
    if ((m.id === "default" && !m.isDefault) || /\b(previous|legacy|older)\b/i.test(about) || (about && seen.has(about))) continue;
    seen.add(about);
    out.push(`${plain(m.id, 60)}${about && about !== m.label ? ` (${m.isDefault ? "the default. " : ""}${about})` : m.isDefault ? " (the default)" : ""}`);
    if (out.length === most) break;
  }
  return out.length ? `${agent}: ${out.join(", ")}` : undefined;
}

export function favouriteLine(list: Favourite[] | undefined): string | undefined {
  const all = (list ?? []).slice(0, MAX_FAVOURITES).filter((f) => plain(f.task, 60)).map((f) => `${plain(f.task, 60)}: ${[f.agent, f.model, f.effort && `${f.effort} effort`].filter(Boolean).join(" ")}`);
  return all.length ? `Your user's favourites, which come first: ${all.join("; ")}.` : undefined;
}

/** What tells whether someone is worth going back to: model, when it last worked and how full it is. */
export function experience(p: Person, now = Date.now()): string[] {
  const model = [p.model, p.effort].filter(Boolean).join(" ");
  return [...(model ? [model] : []), ...(p.status === "running" ? [] : [`last active ${inWords(now - p.updatedAt)} ago`]), ...(p.full === undefined ? [] : [`${p.full}% full`])];
}

export const HOW_TO_CHOOSE = "Do quick fixes yourself. More work on the same files goes to the helper that did it, if it was active recently and is under half full; writing to it wakes it when it's asleep. A new topic, a review, or a helper that's old or fuller gets a fresh one, because waking rereads its whole conversation. Pick a smaller model or lower effort for clearly described work, and the strongest for hard design or debugging.";

declare module "./together" {
  interface TogetherSettings { favourites?: Favourite[] }
}
