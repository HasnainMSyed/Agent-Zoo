// Keeps agents from spending without the user: a crew pauses after many letters in a row, helpers
// that keep failing stop being started, and work waits while its receiver's plan limit is nearly used up.

import { holdReason, WAITS_FOR_RESET } from "@shared/budget";
import { CREW_PAUSED, crewKey, type PausedCrew } from "@shared/crews";
import type { Person, QueueItem } from "@shared/together";
import { parseEnvelope } from "@shared/together";
import type { ZooCore } from "./core";

export function addLimits(core: ZooCore) {
  // Until 0.5.3 this was one count for the whole project, 12 by default. A number the user chose stays.
  const before = (core.settings.value as { exchangeLimit?: number }).exchangeLimit;
  core.defaults({ helperLimit: 4, crewLimit: before && before !== 12 ? before : 30, limitWaits: true, tidyCopies: false });
  /** Crew → the letters since the user last had a say. Copies of one letter to a group count once. */
  const letters = new Map<string, Set<string>>(), failures = new Map<string, number>();
  const allowed = new Set<string>(), prompt = new Set<string>();
  const count = (key: string) => letters.get(key)?.size ?? 0;
  const reset = (p: Person) => letters.delete(core.crews.key(p));
  const tally = (item: QueueItem) => item.tally ?? item.id;
  const between = (item: QueueItem) => item.source === "mail" || item.source === "helper";
  const fromUser = (item: QueueItem) => { const e = item.source === "mail" ? parseEnvelope(item.text) : undefined; return e?.attrs.from === "you" && !e.attrs.agent; };
  function depth(p: Person) {
    let n = 0, next: Person | undefined = p;
    while (next?.parent && n <= 3) { n++; next = core.find(p.project, next.parent); }
    return n;
  }
  core.gate(item => {
    if (!between(item) || allowed.has(item.id) || fromUser(item)) return;
    const p = core.me(item.sessionId);
    if (!p) return;
    const env = parseEnvelope(item.text), key = core.crews.key(p);
    // "Stop, you're overwriting my file" is worth nothing later. mail.ts limits how many an agent may send.
    if (env?.kind === "mail" && env.attrs.urgent) return;
    if (count(key) >= core.settings.value.crewLimit && !letters.get(key)!.has(tally(item)) && !core.crews.isAlways(key)) return CREW_PAUSED;
    if (env?.kind === "helper-task") {
      if ((failures.get(p.project) ?? 0) >= 3) return "Helpers failed to start three times.";
      if (depth(p) > 3) return "This helper is more than three levels deep.";
    }
    // Finishing a report takes little and saves the work.
    if (core.settings.value.limitWaits && !prompt.has(item.id) && env?.kind !== "helper-reminder") return holdReason(core.usage(), p.agent);
  });
  const forget = (item: QueueItem) => { allowed.delete(item.id); prompt.delete(item.id); };
  core.on("dropped", forget);
  core.on("delivered", item => {
    forget(item);
    const p = core.me(item.sessionId);
    if (!p) return;
    if (item.source === "user" || fromUser(item)) reset(p);
    else if (between(item)) {
      const key = core.crews.key(p);
      letters.set(key, (letters.get(key) ?? new Set()).add(tally(item)));
    }
  });
  core.on("user", (id, cmd) => {
    const p = core.me(id);
    if (p && ["send", "permission", "slash"].includes(cmd.kind)) reset(p);
  });
  core.on("queue", items => {
    const by = new Map<string, PausedCrew>();
    for (const q of items) {
      const p = q.held === CREW_PAUSED ? core.me(q.sessionId) : undefined;
      if (!p) continue;
      const crew = core.crews.of(p), key = crewKey(p.project, crew);
      const c = by.get(key) ?? { project: p.project, crew, count: count(key), waiting: 0 };
      c.waiting++;
      by.set(key, c);
    }
    core.crews.setPaused([...by.values()]);
  });
  core.handle("crews:resume", ({ project, crew, always }) => {
    const key = crewKey(project, crew);
    if (always !== undefined) core.crews.setAlways(key, always);
    letters.delete(key);
    core.pump();
  });
  core.handle("helpers:continue", ({ id }) => {
    const item = core.queued().find(q => q.id === id && q.held);
    if (!item) return;
    const p = core.me(item.sessionId)!;
    if (!item.held!.startsWith(WAITS_FOR_RESET)) { reset(p); failures.delete(p.project); }
    allowed.add(id);
    core.pump();
  });
  // A reset sends no event, and a long timer stops while the computer sleeps.
  const clock = setInterval(() => { if (core.queued().some(q => q.held?.startsWith(WAITS_FOR_RESET))) core.pump(); }, 20_000);
  clock.unref();
  core.on("shutdown", () => clearInterval(clock));
  return {
    reset,
    /** The user asked for this one themselves: it doesn't wait for a plan limit. */
    dontWait(id: string) { prompt.add(id); },
    failed(project: string) { failures.set(project, (failures.get(project) ?? 0) + 1); }, started(project: string) { failures.delete(project); },
  };
}
