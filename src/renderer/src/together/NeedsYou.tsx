import { useEffect, useState } from "react";
import { WAITS_FOR_RESET } from "@shared/budget";
import { CREW_PAUSED } from "@shared/crews";
import { WAITING_FOR_SPOT } from "@shared/helpers";
import type { Need } from "@shared/together";
import { errorText, useQueue, useZoo } from "./ui";

export function NeedsYou() {
  const { sessions, select, openPane, label } = useZoo();
  const [needs, set] = useState<Need[]>([]), [error, show] = useState("");
  const held = useQueue().filter(q => q.held && q.held !== WAITING_FOR_SPOT && q.held !== CREW_PAUSED && !q.held.startsWith(WAITS_FOR_RESET));
  useEffect(() => {
    window.agents.zoo.call("zoo:needs", {}).then(set).catch(() => {});
    return window.agents.zoo.on("zoo:needs", set);
  }, []);
  const items = [...needs];
  for (const s of Object.values(sessions)) for (const i of s.items) {
    if (i.type === "permission" && !i.decision) items.push({ id: i.id, sessionId: s.info.id,
      title: label(s) + (i.question ? " has a question" : " needs approval"), detail: i.title });
  }
  if (!items.length && !held.length) return null;
  function go(n: Need) {
    if (n.sessionId) select(n.sessionId);
    if (n.pane) openPane(n.pane);
    else if (!n.sessionId) window.agents.zoo.call("helpers:open", { id: n.id, parent: true }).then(select).catch(e => show(errorText(e)));
  }
  return <section className="helper-needs"><strong>Needs you · {items.length + held.length}</strong>
    {items.map(n => <button key={n.id + n.sessionId} onClick={() => go(n)} title={n.detail}>{n.title}<small>{n.detail}</small></button>)}
    {held.map(q => <div key={q.id}><button onClick={() => select(q.sessionId)}>{sessions[q.sessionId] && label(sessions[q.sessionId]!)}<small>{q.held}</small></button>
      <button className="helper-link" onClick={() => window.agents.zoo.call("helpers:continue", { id: q.id }).catch(e => show(errorText(e)))}>Continue</button></div>)}
    {error && <div role="alert">{error}</div>}
  </section>;
}
