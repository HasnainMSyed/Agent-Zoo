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
/** "15:00" today, "Tue 15:00" this week, and with the date from a week away on, when the weekday alone could mean today. */
export function clock(at: number, now = Date.now()): string {
  const d = new Date(at), today = d.toDateString() === new Date(now).toDateString();
  return d.toLocaleString(undefined, { hour: "numeric", minute: "2-digit", ...(today ? {} : { weekday: "short" }), ...(at - now > 6 * 86_400_000 ? { month: "short", day: "numeric" } : {}) });
}
/** When a limit starts again, written out: "Resets Tue 3:00 PM, in 2 days 4 hours". */
export function resetLine(w: { usedPct: number; resetsAt?: number }, now = Date.now()): string {
  // Providers only give a time once a limit is being used.
  if (!w.resetsAt) return w.usedPct ? "Reset time not known yet" : "Starts when you use it";
  const at = w.resetsAt * 1000;
  return at <= now ? "Has reset" : `Resets ${clock(at, now)}, in ${inWords(at - now)}`;
}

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
  return `${NAMES[agent]} has nearly used up its ${long.label} limit${long.resetsAt ? `, which only resets ${clock(long.resetsAt * 1000, now)}, in ${inWords(long.resetsAt * 1000 - now)}` : ""}. Pick another agent if you can.`;
}
/** One line per provider, for zoo_people. */
export function budgetLines(usage: Usage, now = Date.now()): string[] {
  return (Object.keys(NAMES) as AgentId[]).map((a) => {
    const u = usage[a], list = windows(u, now);
    if (u?.billing === "api_key") return `${a}: paid per use, no plan limit`;
    if (!list.length) return `${a}: not known`;
    const age = now - u!.updatedAt;
    return `${a}: ${list.map((w) => `${w.label} ${w.usedPct}% used${w.resetsAt ? ` (resets ${clock(w.resetsAt * 1000, now)}, in ${inWords(w.resetsAt * 1000 - now)})` : ""}`).join(", ")}${age > 10 * 60_000 ? `, read ${inWords(age)} ago` : ""}`;
  });
}

const WEEK = 7 * 24 * 3_600_000;
/** What's left of a week is worth hurrying for when it's at least this much and gone within two days. */
const WORTH_USING = 15, SOON = 48 * 3_600_000;
/**
 * Who to give work to, best first. It compares what's left of each week with the time left to use it:
 * 68% left with a tenth of the week to go would mostly expire, 37% left with half of it to go has to last.
 */
export function useOrder(usage: Usage, now = Date.now()): string[] {
  return (Object.keys(NAMES) as AgentId[]).flatMap((a) => {
    const list = windows(usage[a], now), find = (label: RegExp) => list.find((w) => label.test(w.label));
    const week = find(/^weekly$/i), short = find(/^5-hour$/i);
    if (!week && !short) return [];
    const full = spent(usage[a], now);
    if (full.length) {
      const wait = full.every((w) => w.resetsAt) ? Math.max(...full.map((w) => w.resetsAt!)) * 1000 - now : 0;
      return [{ score: -1, line: `${a}: nearly used up${wait ? `, free again ${clock(now + wait, now)}, in ${inWords(wait)}` : ""}` }];
    }
    const left = 100 - (week ?? short!).usedPct, time = week?.resetsAt ? week.resetsAt * 1000 - now : undefined;
    // Without a reset time, or right after a reset, a week is simply taken as it is.
    const pace = !week ? 1 : left / 100 / (time === undefined ? 1 : Math.min(1, Math.max(time / WEEK, 0.01)));
    const hurry = time !== undefined && time <= SOON && left >= WORTH_USING && pace >= 1.5;
    if (short && short.usedPct >= 80) {
      const until = short.resetsAt ? `for ${inWords(short.resetsAt * 1000 - now)}` : "for now";
      return [{ score: pace / 1000, line: `${a}: only ${100 - short.usedPct}% of its 5 hours left ${until}, so short tasks until then${hurry ? `, and after that a lot: ${left}% of its week expires in ${inWords(time)}` : ""}` }];
    }
    const say = hurry ? `use it first and a lot, ${left}% of its week expires in ${inWords(time)}`
      : pace >= 1.2 && left >= WORTH_USING ? "more left than its week needs, use it freely"
      : pace >= 0.9 ? "on pace" : "ahead of its week, keep it for what it does best";
    return [{ score: (hurry ? 100 : 0) + pace, line: `${a}: ${say}` }];
  }).sort((x, y) => y.score - x.score).map((x) => x.line);
}

declare module "./together" {
  interface TogetherSettings {
    /** Letters and tasks between agents wait while the receiver's plan limit is nearly used up and resets soon. */
    limitWaits: boolean;
  }
}
