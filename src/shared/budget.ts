// Plan limits, in words agents can plan with, and when work for an agent should wait for a reset.

import type { AgentId } from "./events";
import type { UsageLimits } from "./commands";
import "./together";

export type Usage = Partial<Record<AgentId, UsageLimits>>;
type Window = UsageLimits["windows"][number];
const NAMES: Record<AgentId, string> = { claude: "Claude", codex: "Codex", grok: "Grok", gemini: "Gemini" };
/** From here on there's hardly room for another task. */
export const NEARLY_SPENT = 95;
/** Waiting for a reset is worth it up to this long; for a longer wait another agent is the better choice. */
const WORTH_WAITING_MS = 5.1 * 3_600_000;
/** The start of the reason a message waits for a reset (the page tells it apart from other holds). */
export const WAITS_FOR_RESET = "Waits for ";

/** What counts right now: a limit that has reset since it was read is empty again, and API keys have none. */
function windows(u: UsageLimits | undefined, now: number): Window[] {
  if (!u || u.billing === "api_key") return [];
  return u.windows.map((w) => (w.resetsAt && w.resetsAt * 1000 <= now ? { label: w.label, usedPct: 0 } : w));
}
/** The limits that cover everything an agent does (not one model's own). */
const spent = (u: UsageLimits | undefined, now: number) => windows(u, now).filter((w) => /^(5-hour|weekly)$/i.test(w.label) && w.usedPct >= NEARLY_SPENT);

export function inWords(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000)), h = Math.floor(min / 60), d = Math.floor(h / 24);
  const n = (x: number, word: string) => `${x} ${word}${x === 1 ? "" : "s"}`;
  return d ? `${n(d, "day")}${h % 24 ? ` ${n(h % 24, "hour")}` : ""}` : h ? `${n(h, "hour")}${min % 60 ? ` ${n(min % 60, "minute")}` : ""}` : n(min, "minute");
}
const clock = (at: number, now: number) => new Date(at).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", ...(new Date(at).toDateString() === new Date(now).toDateString() ? {} : { weekday: "short" }) });

/** When an agent's nearly spent limit resets, if that's soon enough to wait for. */
export function waitUntil(usage: Usage, agent: AgentId, now = Date.now()): { label: string; at: number } | undefined {
  const full = spent(usage[agent], now);
  if (!full.length || full.some((w) => !w.resetsAt)) return;
  const last = full.reduce((a, b) => (b.resetsAt! > a.resetsAt! ? b : a)), at = last.resetsAt! * 1000;
  return at - now <= WORTH_WAITING_MS ? { label: last.label, at } : undefined;
}
export function holdReason(usage: Usage, agent: AgentId, now = Date.now()): string | undefined {
  const w = waitUntil(usage, agent, now);
  return w && `${WAITS_FOR_RESET}${NAMES[agent]}'s ${w.label} limit, which resets at ${clock(w.at, now)}.`;
}
/** A sentence for whoever hands an agent work while it has hardly anything left. */
export function budgetNote(usage: Usage, agent: AgentId, waits: boolean, now = Date.now()): string | undefined {
  const full = spent(usage[agent], now), w = waitUntil(usage, agent, now);
  if (!full.length) return;
  if (w) return `${NAMES[agent]} has nearly used up its ${w.label} limit, which resets at ${clock(w.at, now)} (in ${inWords(w.at - now)}).${waits ? " New work waits and is delivered after that, by itself." : ""}`;
  const long = full.find((x) => x.resetsAt) ?? full[0]!;
  return `${NAMES[agent]} has nearly used up its ${long.label} limit${long.resetsAt ? `, which only resets in ${inWords(long.resetsAt * 1000 - now)}` : ""}. Pick another agent if you can.`;
}
/** One line per provider, for zoo_people. */
export function budgetLines(usage: Usage, now = Date.now()): string[] {
  return (Object.keys(NAMES) as AgentId[]).map((a) => {
    const u = usage[a], list = windows(u, now);
    if (u?.billing === "api_key") return `${a}: paid per use, no plan limit`;
    if (!list.length) return `${a}: not known`;
    const age = now - u!.updatedAt;
    return `${a}: ${list.map((w) => `${w.label} ${w.usedPct}% used${w.resetsAt ? ` (resets in ${inWords(w.resetsAt * 1000 - now)})` : ""}`).join(", ")}${age > 10 * 60_000 ? `, read ${inWords(age)} ago` : ""}`;
  });
}

declare module "./together" {
  interface TogetherSettings {
    /** Letters and tasks between agents wait while the receiver's plan limit is nearly used up and resets soon. */
    limitWaits: boolean;
  }
}
