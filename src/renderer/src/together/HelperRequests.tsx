import { useEffect, useState } from "react";
import type { AgentId } from "@shared/events";
import type { ModelOption } from "@shared/commands";
import { effortsFor } from "@shared/models";
import { agents, helperMode, usageWarning, type Request, type HelperState } from "@shared/helpers";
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
        <option value="">{models ? "Default model" : "Loading models…"}</option>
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

function Approval({ r }: { r: Request }) {
  const { usage } = useZoo();
  const [agent, choose] = useState(r.agent), [model, setModel] = useState(r.model ?? ""), [effort, setEffort] = useState(r.effort ?? "");
  const [reason, setReason] = useState(""), [error, setError] = useState("");
  const mode = helperMode(agent, r.ceiling);
  const warning = usageWarning(usage, agent) ?? (agent === r.agent && r.warning);
  const decide = (allow: boolean) => window.agents.zoo.call("helpers:decide", { id: r.id, agent, model, effort, allow, reason: reason.trim() }).catch(e => setError(errorText(e)));
  return <section className="helper-request">
    <strong>@{r.from} wants a helper{r.name && <>: @{r.name}</>}</strong>
    <div className="helper-task" dir="auto">{r.task}</div>
    <div className="helper-actions">
      <AgentPick agent={agent} model={model} effort={effort} onChange={(a, m, e) => { choose(a); setModel(m); setEffort(e); }} />
    </div>
    <div className="muted">{!mode ? "Grok can't work read only here. Choose another agent." :
      agent === "codex" && mode === "read-only" ? "Can read files. Asks before edits and commands." :
      mode === "plan" ? <span className="helper-warning">Can only read, not change files, because this session {agent === "gemini" && r.ceiling === 1 ? "asks before edits and Gemini can't do that" : "may not edit either"}. To let it work on files, decline, change this session's mode and ask again.</span> : mode === "auto" ? "Can edit and run commands in this folder" :
      agent === "gemini" || mode === "acceptEdits" ? "Can edit files here. Asks before commands." : "Asks before edits and commands"}</div>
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

export function HelperRequests() {
  const { active } = useZoo(), { requests } = useHelpers();
  const p = usePeople().find(p => p.sessionId === active?.info.id);
  const here = requests.filter(r => p && r.project === p.project && (r.parentKey ? r.parentKey === p.key : r.from === p.handle));
  return here.length ? <div className="helper-requests">{here.map(r => r.phase === "approval" ? <Approval key={r.id} r={r} /> :
    <div className="helper-actions" key={r.id}>{r.name ? `@${r.name} (${AGENT_LABEL[r.agent]})` : AGENT_LABEL[r.agent]} {r.phase === "queued" ? "is waiting for a spot" : "is starting"}
      <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:stop", { id: r.id })}>Cancel</button></div>)}</div> : null;
}
