import { useRef } from "react";
import { MAX_FAVOURITES, TASK_IDEAS, type Favourite } from "@shared/choosing";
import { AgentPick } from "./HelperRequests";
import { useZooSettings } from "./ui";

/** Settings: the user's favourite agent for a kind of work. Agents read it before they ask for a helper. */
export function Favourites() {
  const [s, set] = useZooSettings();
  const card = useRef<HTMLElement>(null);
  if (!s) return null;
  const list = s.favourites ?? [];
  const change = (i: number, patch: Partial<Favourite>) => set({ favourites: list.map((f, n) => (n === i ? { ...f, ...patch } : f)) });
  const add = (task: string) => {
    set({ favourites: [...list, { task, agent: "claude" }] });
    requestAnimationFrame(() => requestAnimationFrame(() => [...(card.current?.querySelectorAll(".fav-row") ?? [])].at(-1)?.querySelector<HTMLElement>(task ? "select" : "input")?.focus()));
  };
  const ideas = TASK_IDEAS.filter((t) => !list.some((f) => f.task.trim().toLowerCase() === t.toLowerCase()));
  return (
    <section className="set-card" ref={card}>
      <h2>Who should do what?</h2>
      <p className="fav-lead">Found that one agent is better at something? Pick it here, and agents will ask for that one when they need a helper for it. {list.length ? "They decide the rest themselves." : "Leave it empty and they decide themselves."}</p>
      {list.map((f, i) => (
        <div key={i} className="fav-row" role="group" aria-label={f.task || "New task"}>
          <input className="text-input" value={f.task} maxLength={60} placeholder="Kind of work, such as landing pages" aria-label="Kind of work" onChange={(e) => change(i, { task: e.target.value })} />
          <span className="fav-arrow" aria-hidden="true">→</span>
          <AgentPick agent={f.agent} model={f.model ?? ""} effort={f.effort ?? ""} onChange={(agent, model, effort) => change(i, { agent, model: model || undefined, effort: effort || undefined })} />
          <button className="icon-btn" onClick={() => set({ favourites: list.filter((_, n) => n !== i) })} aria-label={`Remove ${f.task || "this one"}`} title="Remove">×</button>
        </div>
      ))}
      {list.length < MAX_FAVOURITES && (
        <div className="fav-ideas" role="group" aria-label="Add a kind of work">
          {ideas.map((t) => <button key={t} className="btn-small" onClick={() => add(t)}>+ {t}</button>)}
          <button className="btn-small" onClick={() => add("")}>+ Something else</button>
        </div>
      )}
    </section>
  );
}
