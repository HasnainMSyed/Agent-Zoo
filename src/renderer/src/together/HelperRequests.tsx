import { useEffect, useState, type ReactNode } from "react";
import type { AgentId } from "@shared/events";
import { AGENT_MODES, type ModelOption } from "@shared/commands";
import { startMode } from "../settings";
import { defaultLabel, effortsFor } from "@shared/models";
import { agents, helperStart, usageWarning, type Request, type HelperState } from "@shared/helpers";
import { AGENT_LABEL, errorText, usePeople, useZoo } from "./ui";
import "./helpers.css";

export function useHelpers() {
  const [state, set] = useState<HelperState>({ helpers: [], requests: [] });
  useEffect(() => {
    window.agents.zoo.call("helpers:state", {}).then(set).catch(() => {});
    return window.agents.zoo.on("helpers:state", set);
  }, []);
  return state;
}

/** Agent, model and effort, as three lists. `without`: agents that can't be picked, and why. */
export function AgentPick({ agent, model, effort, without, onChange }: {
  agent: AgentId; model: string; effort: string; without?: Partial<Record<AgentId, string>>; onChange: (agent: AgentId, model: string, effort: string) => void;
}) {
  const [models, setModels] = useState<ModelOption[] | null>(null);
  useEffect(() => {
    let current = true;
    setModels(null);
    window.agents.zoo.call("zoo:models", { agent }).then(l => { if (current) setModels(l); }, () => { if (current) setModels([]); });
    return () => { current = false; };
  }, [agent]);
  const efforts = effortsFor(models ?? [], model || undefined);
  const known = !model || !models || models.some(m => m.id === model);
  return <>
      <select aria-label="Helper agent" value={agent} onChange={e => onChange(agents.find(a => a === e.target.value)!, "", "")}>
        {agents.map(a => <option key={a} value={a} disabled={Boolean(without?.[a])}>{AGENT_LABEL[a]}{without?.[a] ? ` (${without[a]})` : ""}</option>)}
      </select>
      <select aria-label="Helper model" value={model} disabled={!models} onChange={e => onChange(agent, e.target.value, effortsFor(models ?? [], e.target.value || undefined).includes(effort) ? effort : "")}>
        <option value="">{models ? defaultLabel(models) : "Loading models…"}</option>
        {(!known || !models && model) && <option value={model}>{model}</option>}
        {models?.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
      <select aria-label="Helper effort" value={effort} disabled={!efforts.length && !effort} onChange={e => onChange(agent, model, e.target.value)}>
        <option value="">{efforts.length || effort ? "Default effort" : "No effort levels"}</option>
        {effort && !efforts.includes(effort) && <option value={effort}>{effort}</option>}
        {efforts.map(e => <option key={e} value={e}>{e} effort</option>)}
      </select>
  </>;
}

export function Approval({ r }: { r: Request }) {
  const { usage, prefs } = useZoo();
  const [agent, choose] = useState(r.agent), [model, setModel] = useState(r.model ?? ""), [effort, setEffort] = useState(r.effort ?? "");
  const [reason, setReason] = useState(""), [error, setError] = useState("");
  // Until you pick something, it follows the agent chosen and your settings.
  const [picked, pick] = useState<string>();
  const mode = picked ?? helperStart(agent, r.ceiling, startMode(prefs, agent)), about = AGENT_MODES[agent].find(m => m.id === mode);
  const wide = mode === "full" || mode === "bypassPermissions";
  const warning = usageWarning(usage, agent) ?? (agent === r.agent && r.warning);
  const decide = (allow: boolean) => window.agents.zoo.call("helpers:decide", { id: r.id, agent, model, effort, mode, allow, reason: reason.trim() }).catch(e => setError(errorText(e)));
  return <section className="helper-request">
    <strong>@{r.from} wants a helper{r.name && <>: @{r.name}</>}</strong>
    <div className="helper-task" dir="auto">{r.task}</div>
    <div className="helper-actions">
      <AgentPick agent={agent} model={model} effort={effort} onChange={(a, m, e) => { if (a !== agent) pick(undefined); choose(a); setModel(m); setEffort(e); }} />
    </div>
    <div className="helper-actions helper-may">
      <label>It may <select aria-label="What the helper may do" value={mode ?? ""} onChange={e => pick(e.target.value)}>
        {!mode && <option value="" disabled>Choose…</option>}
        {AGENT_MODES[agent].map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select></label>
      <span className={wide ? "helper-warning" : "muted"}>{about?.description ?? "This chat may only read, and Grok can't work that way. Choose what it may do, or another agent."}</span>
    </div>
    {r.separate && <div>Separate copy from the last commit. Uncommitted changes stay here.</div>}
    {warning && <div className="helper-warning">{warning}</div>}
    <div className="helper-actions">
      <button className="btn-small primary" disabled={!mode} onClick={() => decide(true)}>Allow</button>
      <button className="btn-small" onClick={() => decide(false)}>Decline</button>
      <input placeholder="Reason if declining (optional)" aria-label="Reason for declining" maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} />
    </div>
    {error && <div role="alert">{error}</div>}
  </section>;
}

/** Helpers asked for from the chat on screen. */
export function useHelperRequests(): Request[] {
  const { active } = useZoo(), { requests } = useHelpers();
  const p = usePeople().find(p => p.sessionId === active?.info.id);
  return requests.filter(r => p && r.project === p.project && (r.parentKey ? r.parentKey === p.key : r.from === p.handle));
}

/** The ones you allowed that haven't opened yet. */
export function HelperProgress({ requests }: { requests: Request[] }) {
  return <>{requests.filter(r => r.phase !== "approval").map(r =>
    <div className="helper-actions" key={r.id}>{r.name ? `@${r.name} (${AGENT_LABEL[r.agent]})` : AGENT_LABEL[r.agent]} {r.phase === "queued" ? "is waiting for a spot" : "is starting"}
      <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:stop", { id: r.id })}>Cancel</button></div>)}</>;
}

/** In a helper's chat: the way back to the chat it works for. */
export function BackToLead({ otherwise }: { otherwise: ReactNode }) {
  const { active, select, error } = useZoo(), { helpers } = useHelpers(), people = usePeople();
  const me = people.find(p => p.sessionId === active?.info.id);
  const h = me && helpers.find(h => !h.removed && h.project === me.project && (h.key ? h.key === me.key : h.handle === me.handle));
  if (!active || !h) return otherwise;
  const lead = people.find(p => p.project === h.project && (h.parentKey ? p.key === h.parentKey : p.handle === h.from))?.handle ?? h.from;
  return <button className="helper-link back-to-lead" title={`Go to @${lead}, the chat this helper works for\n${active.info.cwd}`} onClick={() => window.agents.zoo.call("helpers:open", { id: h.id, parent: true }).then(select).catch(e => error(active.info.id, e))}>← Back to @{lead}</button>;
}
