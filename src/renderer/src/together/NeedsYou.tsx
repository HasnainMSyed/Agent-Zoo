import { useEffect, useState } from "react";
import { WAITS_FOR_RESET } from "@shared/budget";
import { CREW_PAUSED } from "@shared/crews";
import { WAITING_FOR_SPOT } from "@shared/helpers";
import type { Need } from "@shared/together";
import { inOrder, type OnBoard } from "@shared/board";
import { Arrows, usePager } from "./Board";
import { useMemory } from "./useMemory";
import { errorText, useQueue, useZoo } from "./ui";

type Item = Need & OnBoard & { held?: string; need?: string };

export function NeedsYou() {
  const { sessions, select, openPane, label } = useZoo();
  const [needs, set] = useState<Need[]>([]), [error, show] = useState(""), since = useMemory();
  const held = useQueue().filter(q => q.held && q.held !== WAITING_FOR_SPOT && q.held !== CREW_PAUSED && !q.held.startsWith(WAITS_FOR_RESET));
  useEffect(() => {
    window.agents.zoo.call("zoo:needs", {}).then(set).catch(() => {});
    return window.agents.zoo.on("zoo:needs", set);
  }, []);
  const items: Item[] = needs.map(n => ({ ...n, id: `${n.id}${n.sessionId ?? ""}`, need: n.id, level: n.level ?? 2, at: n.at ?? since(n.id) }));
  for (const s of Object.values(sessions)) for (const i of s.items) {
    if (i.type === "permission" && !i.decision) items.push({ id: i.id + s.info.id, sessionId: s.info.id, level: 0, at: since(`ask:${s.info.id}:${i.id}`),
      title: label(s) + (i.question ? " has a question" : " needs approval"), detail: i.title });
  }
  for (const q of held) items.push({ id: q.id, sessionId: q.sessionId, held: q.held, level: 2, at: q.createdAt, title: sessions[q.sessionId] ? label(sessions[q.sessionId]!) : "A message", detail: q.held });
  const all = inOrder(items), { at, go: turn } = usePager(all.map(n => n.id)), n = all[at];
  if (!n) return null;
  function go(n: Item) {
    if (n.sessionId) select(n.sessionId);
    if (n.pane) openPane(n.pane);
    else if (!n.sessionId) window.agents.zoo.call("helpers:open", { id: n.need ?? n.id, parent: true }).then(select).catch(e => show(errorText(e)));
  }
  return <section className="helper-needs"><div className="helper-needs-head"><strong>Needs you{all.length > 1 ? "" : " · 1"}</strong><Arrows at={at} count={all.length} go={turn} /></div>
    <button onClick={() => go(n)} title={n.detail}>{n.title}<small>{n.detail}</small></button>
    {n.held && <button className="helper-link" onClick={() => window.agents.zoo.call("helpers:continue", { id: n.id }).catch(e => show(errorText(e)))}>Continue</button>}
    {error && <div role="alert">{error}</div>}
  </section>;
}
