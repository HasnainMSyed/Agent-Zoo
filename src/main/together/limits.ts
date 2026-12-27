import type { ZooCore } from "./core";
import type { Person } from "@shared/together";
import { parseEnvelope } from "@shared/together";

export function addLimits(core: ZooCore) {
  core.defaults({ helperLimit: 4, exchangeLimit: 12 });
  const exchanges = new Map<string, number>(), failures = new Map<string, number>();
  const allowed = new Set<string>();
  const reset = (project: string) => exchanges.delete(project);
  function depth(p: Person) {
    let n = 0, next: Person | undefined = p;
    while (next?.parent && n <= 3) { n++; next = core.find(p.project, next.parent); }
    return n;
  }
  core.gate(item => {
    if (item.source !== "mail" && item.source !== "helper" || allowed.has(item.id)) return;
    const p = core.me(item.sessionId);
    if (!p) return;
    if ((exchanges.get(p.project) ?? 0) >= core.settings.value.exchangeLimit)
      return "Agents have been exchanging messages without you.";
    if (parseEnvelope(item.text)?.kind === "helper-task") {
      if ((failures.get(p.project) ?? 0) >= 3) return "Helpers failed to start three times.";
      if (depth(p) > 3) return "This helper is more than three levels deep.";
    }
  });
  core.on("dropped", item => allowed.delete(item.id));
  core.on("delivered", item => {
    allowed.delete(item.id);
    const p = core.me(item.sessionId);
    if (!p) return;
    if (item.source === "user") reset(p.project);
    if (item.source === "mail" || item.source === "helper") exchanges.set(p.project, (exchanges.get(p.project) ?? 0) + 1);
  });
  core.on("user", (id, cmd) => {
    const p = core.me(id);
    if (p && ["send", "permission", "slash"].includes(cmd.kind)) reset(p.project);
  });
  core.handle("helpers:continue", ({ id }) => {
    const item = core.queued().find(q => q.id === id && q.held);
    if (!item) return;
    const p = core.me(item.sessionId)!;
    reset(p.project);
    failures.delete(p.project);
    allowed.add(id);
    core.pump();
  });
  return { reset, failed(project: string) { failures.set(project, (failures.get(project) ?? 0) + 1); }, started(project: string) { failures.delete(project); } };
}
