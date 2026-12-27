// Scheduled work and reusable workflows.
// Drawn inside the side panel; `visible` is false while it stays mounted but hidden.

import { useEffect, useState } from "react";
import type { AgentId } from "@shared/events";
import { CODEX_MODES, GEMINI_MODES, PERMISSION_MODES } from "@shared/commands";
import type {
  AutomationSnapshot,
  ScheduleInput,
  ScheduleItem,
  ScheduleRule,
  WorkflowDef,
  WorkflowInput,
  WorkflowRun,
  WorkflowStepRun,
} from "@shared/automation";
import "@shared/automation";
import { AGENT_LABEL, errorText, usePeople, useZoo } from "./ui";
import "./automation.css";

const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];

function pad2(n: number) { return String(n).padStart(2, "0"); }
function fmtClock(h: number, m: number) { return `${pad2(h)}:${pad2(m)}`; }
function fmtDateTime(ms: number) {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function toLocalInput(ms: number) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function describeRule(r: ScheduleRule): string {
  if (r.kind === "once") return `Once on ${fmtDateTime(r.at)}`;
  if (r.kind === "interval") return `Every ${r.every} ${r.every === 1 ? r.unit.slice(0, -1) : r.unit}`;
  if (r.kind === "daily") return `Daily at ${fmtClock(r.hour, r.minute)}`;
  return `Weekdays at ${fmtClock(r.hour, r.minute)}`;
}
function folderName(p: string) { return p.split(/[\\/]/).filter(Boolean).pop() || p; }

function modesForAgent(agent: AgentId) {
  if (agent === "claude") return PERMISSION_MODES;
  if (agent === "codex") return CODEX_MODES;
  if (agent === "gemini") return GEMINI_MODES;
  return [];
}

function groupStages<T extends { group?: string }>(steps: T[]): T[][] {
  const out: T[][] = [];
  for (const s of steps) {
    const g = s.group?.trim();
    const prev = out[out.length - 1];
    if (g && prev && prev[0]?.group?.trim() === g) prev.push(s);
    else out.push([s]);
  }
  return out;
}

const RUN_STATUS_LABEL: Record<WorkflowRun["status"], string> = {
  running: "Running",
  waiting_ok: "Waiting for OK",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
};
const STEP_STATUS_LABEL: Record<WorkflowStepRun["status"], string> = {
  pending: "Waiting",
  waiting_ok: "Needs your OK",
  running: "Running",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
};

export function AutomationPane(_: { visible: boolean }) {
  const zoo = useZoo();
  const people = usePeople();
  const [tab, setTab] = useState<"schedules" | "workflows">("schedules");
  const [data, setData] = useState<AutomationSnapshot>({ schedules: [], workflows: [], runs: [] });
  const [error, setError] = useState("");
  const [editingSchedule, setEditingSchedule] = useState<ScheduleItem | "new" | null>(null);
  const [editingWorkflow, setEditingWorkflow] = useState<WorkflowDef | "new" | null>(null);
  const [runPickerId, setRunPickerId] = useState<string | null>(null);

  useEffect(() => {
    window.agents.zoo.call("auto:state", {}).then(setData).catch(() => {});
    return window.agents.zoo.on("auto:changed", setData);
  }, []);

  const defaultCwd = zoo.active?.info.cwd || zoo.past.find((p) => !p.cloud)?.cwd || "";
  const pendingSchedules = data.schedules.filter((s) => s.approval === "pending");
  const activeSchedules = data.schedules.filter((s) => s.approval === "approved");
  const waitingSteps = data.runs.reduce((n, r) => n + r.steps.filter((s) => s.status === "waiting_ok").length, 0);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); } catch (err) { setError(errorText(err)); }
  };

  return (
    <div className="auto-pane">
      <div className="auto-tabs" role="tablist" aria-label="Automations">
        <button role="tab" aria-selected={tab === "schedules"} onClick={() => setTab("schedules")}>
          Schedules
          {pendingSchedules.length > 0 && <span className="auto-badge warn">{pendingSchedules.length}</span>}
        </button>
        <button role="tab" aria-selected={tab === "workflows"} onClick={() => setTab("workflows")}>
          Workflows
          {waitingSteps > 0 && <span className="auto-badge warn">{waitingSteps}</span>}
        </button>
      </div>

      {error && <p className="panel-error" role="alert">{error}</p>}

      {tab === "schedules" ? (
        <div className="auto-section">
          <div className="auto-bar">
            <p className="muted small auto-note">Runs only while Agent Zoo is open. Missed runs are offered to run when you return.</p>
            {!editingSchedule && (
              <button className="btn-small primary" onClick={() => setEditingSchedule("new")}>+ New schedule</button>
            )}
          </div>

          {editingSchedule && (
            <ScheduleForm
              initial={editingSchedule === "new" ? undefined : editingSchedule}
              defaultCwd={defaultCwd}
              people={people.filter((p) => p.key && !p.guest)}
              onCancel={() => setEditingSchedule(null)}
              onSave={(input) => act(async () => {
                await window.agents.zoo.call("auto:schedule-save", input);
                setEditingSchedule(null);
              })}
            />
          )}

          {pendingSchedules.length > 0 && (
            <div className="auto-group">
              <div className="auto-group-title">Proposed by agents (needs your approval)</div>
              {pendingSchedules.map((s) => (
                <article key={s.id} className="auto-item pending">
                  <div className="auto-item-head">
                    <span className={`dot mini agent-${s.agent}`} aria-hidden="true" />
                    <strong>{s.name}</strong>
                    <span className="auto-pill warn">Pending approval</span>
                  </div>
                  {s.proposedBy && (
                    <div className="auto-proposed">
                      Proposed by <strong>@{s.proposedBy.handle}</strong> ({AGENT_LABEL[s.proposedBy.agent]})
                      {s.proposedBy.reason ? ` · ${s.proposedBy.reason}` : ""}
                    </div>
                  )}
                  <div className="auto-meta">
                    <span>{AGENT_LABEL[s.agent]}</span>
                    <span>{describeRule(s.rule)}</span>
                    <span title={s.cwd}>{folderName(s.cwd)}</span>
                    <span>{s.target.kind === "session" ? `Continues ${s.target.label || "session"}` : "New session"}</span>
                  </div>
                  <p className="auto-prompt">{s.prompt}</p>
                  <div className="auto-actions">
                    <button className="btn-small primary" onClick={() => act(() => window.agents.zoo.call("auto:schedule-approve", { id: s.id, approve: true }))}>Approve and turn on</button>
                    <button className="btn-small" onClick={() => act(() => window.agents.zoo.call("auto:schedule-approve", { id: s.id, approve: false }))}>Reject</button>
                  </div>
                </article>
              ))}
            </div>
          )}

          {activeSchedules.length === 0 && !editingSchedule && pendingSchedules.length === 0 && (
            <p className="muted small auto-empty">No scheduled prompts yet. Create one to run a prompt on a timer, daily, or on weekdays.</p>
          )}

          <div className="auto-list">
            {activeSchedules.map((s) => {
              const running = Boolean(s.runningSessionId);
              const lastOpen = s.lastRun?.sessionId && zoo.sessions[s.lastRun.sessionId];
              return (
                <article key={s.id} className={`auto-item ${s.enabled ? "" : "is-off"}`}>
                  <div className="auto-item-head">
                    <span className={`dot mini agent-${s.agent}`} aria-hidden="true" />
                    <strong>{s.name}</strong>
                    <button role="switch" aria-checked={s.enabled} aria-label={s.enabled ? "Turn off" : "Turn on"}
                      className={`toggle auto-toggle ${s.enabled ? "on" : ""}`}
                      onClick={() => act(() => window.agents.zoo.call("auto:schedule-toggle", { id: s.id, enabled: !s.enabled }))}>
                      <span />
                    </button>
                  </div>

                  {s.proposedBy && (
                    <div className="auto-proposed">Proposed by <strong>@{s.proposedBy.handle}</strong></div>
                  )}

                  <div className="auto-meta">
                    <span>{AGENT_LABEL[s.agent]}</span>
                    <span>{describeRule(s.rule)}</span>
                    <span title={s.cwd}>{folderName(s.cwd)}</span>
                    <span>{s.target.kind === "session" ? `Continues ${s.target.label || "session"}` : "New session"}</span>
                    {s.permissionMode && <span>Mode: {s.permissionMode}</span>}
                  </div>

                  <p className="auto-prompt">{s.prompt}</p>

                  {s.missedAt !== undefined && (
                    <div className="auto-missed">
                      <span>Missed a run at {fmtDateTime(s.missedAt)} while Agent Zoo was closed.</span>
                      <div className="auto-actions">
                        <button className="btn-small primary" disabled={running}
                          onClick={() => act(() => window.agents.zoo.call("auto:schedule-run-now", { id: s.id }))}>Run now</button>
                        <button className="btn-small" onClick={() => act(() => window.agents.zoo.call("auto:schedule-dismiss-missed", { id: s.id }))}>Skip</button>
                      </div>
                    </div>
                  )}

                  <div className="auto-times">
                    {running ? (
                      <span className="auto-pill running">Running now</span>
                    ) : s.enabled && s.nextRunAt ? (
                      <span className="muted tiny">Next run: {fmtDateTime(s.nextRunAt)}</span>
                    ) : (
                      <span className="muted tiny">Off</span>
                    )}
                    {s.lastRun && (
                      <span className={`tiny ${s.lastRun.ok === false ? "auto-err" : "muted"}`}>
                        Last: {s.lastRun.ok === false ? `Failed (${s.lastRun.error || "error"})` : "Finished"}{s.lastRun.finishedAt ? ` · ${fmtDateTime(s.lastRun.finishedAt)}` : ""}
                      </span>
                    )}
                  </div>

                  {s.lastRun?.summary && <p className="auto-summary">{s.lastRun.summary}</p>}

                  <div className="auto-actions">
                    <button className="btn-small" disabled={running}
                      onClick={() => act(() => window.agents.zoo.call("auto:schedule-run-now", { id: s.id }))}>
                      {running ? "Running…" : "Run now"}
                    </button>
                    {running && s.runningSessionId && zoo.sessions[s.runningSessionId] && (
                      <button className="btn-small" onClick={() => zoo.select(s.runningSessionId!)}>Open chat</button>
                    )}
                    {!running && lastOpen && (
                      <button className="btn-small" onClick={() => zoo.select(s.lastRun!.sessionId!)}>Last chat</button>
                    )}
                    <button className="btn-small" onClick={() => setEditingSchedule(s)}>Edit</button>
                    <button className="btn-small" onClick={() => act(() => window.agents.zoo.call("auto:schedule-delete", { id: s.id }))}>Delete</button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="auto-section">
          <div className="auto-bar">
            <p className="muted small auto-note">Run a reusable list of steps across agents. Each agent opens as a normal session in the sidebar.</p>
            {!editingWorkflow && (
              <button className="btn-small primary" onClick={() => setEditingWorkflow("new")}>+ New workflow</button>
            )}
          </div>

          {editingWorkflow && (
            <WorkflowForm
              initial={editingWorkflow === "new" ? undefined : editingWorkflow}
              onCancel={() => setEditingWorkflow(null)}
              onSave={(input) => act(async () => {
                await window.agents.zoo.call("auto:workflow-save", input);
                setEditingWorkflow(null);
              })}
            />
          )}

          {data.runs.length > 0 && (
            <div className="auto-group">
              <div className="auto-group-title">Runs</div>
              {data.runs.map((run) => (
                <article key={run.id} className={`auto-run status-${run.status}`}>
                  <div className="auto-item-head">
                    <strong>{run.workflowName}</strong>
                    <span className={`auto-pill ${run.status}`}>{RUN_STATUS_LABEL[run.status]}</span>
                    <span className="muted tiny" title={run.cwd}>{folderName(run.cwd)}</span>
                    {(run.status === "done" || run.status === "failed" || run.status === "stopped") && (
                      <button className="icon-btn auto-run-del" aria-label="Remove run"
                        onClick={() => act(() => window.agents.zoo.call("auto:workflow-remove-run", { runId: run.id }))}>×</button>
                    )}
                  </div>
                  {run.input && <p className="auto-run-input">{run.input}</p>}
                  {run.status === "interrupted" && (
                    <p className="auto-interrupted-note">Interrupted when Agent Zoo closed. Continue to pick up from the unfinished step.</p>
                  )}

                  <ol className="auto-stages">
                    {groupStages(run.steps).map((stage, sIdx) => (
                      <li key={sIdx} className={`auto-stage ${stage.length > 1 ? "parallel" : ""}`}>
                        {stage.length > 1 && <span className="auto-parallel-tag">At the same time</span>}
                        {stage.map((st) => (
                          <div key={st.stepId} className={`auto-step-row st-${st.status}`}>
                            <span className={`dot mini agent-${st.agent}`} aria-hidden="true" />
                            <div className="auto-step-main">
                              <div className="auto-step-top">
                                <strong>{st.name}</strong>
                                <span className="muted tiny">{AGENT_LABEL[st.agent]}</span>
                                <span className={`auto-step-state st-${st.status}`}>{STEP_STATUS_LABEL[st.status]}</span>
                              </div>
                              {st.error && <div className="auto-err tiny">{st.error}</div>}
                            </div>
                            <div className="auto-step-actions">
                              {st.sessionId && zoo.sessions[st.sessionId] && (
                                <button className="btn-small" onClick={() => zoo.select(st.sessionId!)}>Chat</button>
                              )}
                              {st.status === "waiting_ok" && (
                                <button className="btn-small primary"
                                  onClick={() => act(() => window.agents.zoo.call("auto:workflow-approve", { runId: run.id, stepId: st.stepId }))}>
                                  Give OK
                                </button>
                              )}
                              {st.status === "failed" && (
                                <button className="btn-small primary"
                                  onClick={() => act(() => window.agents.zoo.call("auto:workflow-retry", { runId: run.id, stepId: st.stepId }))}>
                                  Retry
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </li>
                    ))}
                  </ol>

                  <div className="auto-actions">
                    {(run.status === "running" || run.status === "waiting_ok") && (
                      <button className="btn-small" onClick={() => act(() => window.agents.zoo.call("auto:workflow-stop", { runId: run.id }))}>Stop</button>
                    )}
                    {(run.status === "interrupted" || run.status === "stopped") && (
                      <button className="btn-small primary" onClick={() => act(() => window.agents.zoo.call("auto:workflow-continue", { runId: run.id }))}>Continue</button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}

          <div className="auto-group">
            <div className="auto-group-title">Workflows</div>
            <div className="auto-list">
              {data.workflows.map((wf) => (
                <article key={wf.id} className="auto-item">
                  <div className="auto-item-head">
                    <strong>{wf.name}</strong>
                    {wf.starter && <span className="auto-pill">Starter</span>}
                  </div>
                  {wf.description && <p className="muted small auto-desc">{wf.description}</p>}
                  <div className="auto-wf-steps">
                    {groupStages(wf.steps).map((stage, i) => (
                      <span key={i} className={`auto-wf-chip ${stage.length > 1 ? "parallel" : ""}`}>
                        {stage.map((st, j) => (
                          <span key={st.id} className="auto-wf-step">
                            {j > 0 && <span className="muted">+</span>}
                            <span className={`dot mini agent-${st.agent}`} aria-hidden="true" />
                            {st.name}{st.waitForOk ? " (OK)" : ""}
                          </span>
                        ))}
                      </span>
                    ))}
                  </div>

                  {runPickerId === wf.id ? (
                    <RunWorkflowBox
                      defaultCwd={defaultCwd}
                      onCancel={() => setRunPickerId(null)}
                      onStart={(cwd, input) => act(async () => {
                        await window.agents.zoo.call("auto:workflow-start", { workflowId: wf.id, cwd, input });
                        setRunPickerId(null);
                      })}
                    />
                  ) : (
                    <div className="auto-actions">
                      <button className="btn-small primary" onClick={() => setRunPickerId(wf.id)}>Run</button>
                      <button className="btn-small" onClick={() => setEditingWorkflow(wf)}>Edit</button>
                      <button className="btn-small" onClick={() => act(() => window.agents.zoo.call("auto:workflow-delete", { id: wf.id }))}>Delete</button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function RunWorkflowBox({ defaultCwd, onStart, onCancel }: {
  defaultCwd: string;
  onStart: (cwd: string, input: string) => void;
  onCancel: () => void;
}) {
  const [cwd, setCwd] = useState(defaultCwd);
  const [input, setInput] = useState("");
  const pickFolder = async () => { const f = await window.agents.pickFolder(); if (f) setCwd(f); };
  return (
    <div className="auto-run-box">
      <div className="auto-folder-row">
        <span className="auto-folder-path" title={cwd}>{cwd || "No folder selected"}</span>
        <button type="button" className="btn-small" onClick={pickFolder}>Choose folder</button>
      </div>
      <textarea rows={3} value={input} placeholder="Describe the task, feature or bug ({{input}})…"
        onChange={(e) => setInput(e.target.value)} />
      <div className="auto-actions">
        <button className="btn-small primary" disabled={!cwd.trim()} onClick={() => onStart(cwd, input)}>Start workflow</button>
        <button className="btn-small" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function ScheduleForm({ initial, defaultCwd, people, onSave, onCancel }: {
  initial?: ScheduleItem;
  defaultCwd: string;
  people: { key?: string; handle: string; agent: AgentId; title: string; cwd: string }[];
  onSave: (input: ScheduleInput) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [agent, setAgent] = useState<AgentId>(initial?.agent ?? "claude");
  const [cwd, setCwd] = useState(initial?.cwd ?? defaultCwd);
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [kind, setKind] = useState<ScheduleRule["kind"]>(initial?.rule.kind ?? "daily");
  const [atLocal, setAtLocal] = useState(() => toLocalInput(initial?.rule.kind === "once" ? initial.rule.at : Date.now() + 3_600_000));
  const [every, setEvery] = useState(initial?.rule.kind === "interval" ? initial.rule.every : 30);
  const [unit, setUnit] = useState<"minutes" | "hours">(initial?.rule.kind === "interval" ? initial.rule.unit : "minutes");
  const [time, setTime] = useState(initial?.rule.kind === "daily" || initial?.rule.kind === "weekdays" ? fmtClock(initial.rule.hour, initial.rule.minute) : "09:00");
  const [targetKind, setTargetKind] = useState<"new" | "session">(initial?.target.kind ?? "new");
  const [personKey, setPersonKey] = useState(initial?.target.kind === "session" ? initial.target.personKey : (people[0]?.key ?? ""));
  const [permissionMode, setPermissionMode] = useState(initial?.permissionMode ?? "");

  const modes = modesForAgent(agent);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let rule: ScheduleRule;
    if (kind === "once") {
      rule = { kind: "once", at: Date.parse(atLocal) };
    } else if (kind === "interval") {
      rule = { kind: "interval", every: Number(every), unit };
    } else {
      const [h, m] = time.split(":").map(Number);
      rule = { kind, hour: h || 0, minute: m || 0 };
    }
    const chosen = people.find((p) => p.key === personKey);
    onSave({
      id: initial?.id,
      name,
      agent,
      cwd,
      prompt,
      rule,
      target: targetKind === "session" && personKey ? { kind: "session", personKey, label: chosen?.title || chosen?.handle } : { kind: "new" },
      permissionMode: targetKind === "new" && permissionMode ? permissionMode : undefined,
      enabled: initial ? initial.enabled : true,
    });
  };

  return (
    <form className="auto-form" onSubmit={submit}>
      <strong>{initial ? "Edit schedule" : "New schedule"}</strong>
      <label className="auto-field">
        <span>Name</span>
        <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily check-in" required />
      </label>
      <div className="auto-row-2">
        <label className="auto-field">
          <span>Agent</span>
          <select className="text-input" value={agent} onChange={(e) => { setAgent(e.target.value as AgentId); setPermissionMode(""); }}>
            {AGENTS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
          </select>
        </label>
        <label className="auto-field">
          <span>When</span>
          <select className="text-input" value={kind} onChange={(e) => setKind(e.target.value as ScheduleRule["kind"])}>
            <option value="once">Once at a time</option>
            <option value="interval">Every N minutes or hours</option>
            <option value="daily">Daily</option>
            <option value="weekdays">Weekdays (Mon to Fri)</option>
          </select>
        </label>
      </div>

      {kind === "once" && (
        <label className="auto-field">
          <span>Date and time</span>
          <input className="text-input" type="datetime-local" value={atLocal} onChange={(e) => setAtLocal(e.target.value)} required />
        </label>
      )}
      {kind === "interval" && (
        <div className="auto-row-2">
          <label className="auto-field">
            <span>Every</span>
            <input className="text-input" type="number" min={1} max={unit === "hours" ? 168 : 1440} value={every} onChange={(e) => setEvery(Number(e.target.value))} required />
          </label>
          <label className="auto-field">
            <span>Unit</span>
            <select className="text-input" value={unit} onChange={(e) => setUnit(e.target.value as "minutes" | "hours")}>
              <option value="minutes">Minutes</option>
              <option value="hours">Hours</option>
            </select>
          </label>
        </div>
      )}
      {(kind === "daily" || kind === "weekdays") && (
        <label className="auto-field">
          <span>Time (local)</span>
          <input className="text-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </label>
      )}

      <div className="auto-field">
        <span>Folder</span>
        <div className="auto-folder-row">
          <input className="text-input" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/path/to/project" required />
          <button type="button" className="btn-small" onClick={async () => { const f = await window.agents.pickFolder(); if (f) setCwd(f); }}>Browse</button>
        </div>
      </div>

      <div className="auto-row-2">
        <label className="auto-field">
          <span>Session</span>
          <select className="text-input" value={targetKind} onChange={(e) => setTargetKind(e.target.value as "new" | "session")}>
            <option value="new">Start a new session</option>
            <option value="session" disabled={people.length === 0}>Continue a conversation</option>
          </select>
        </label>
        {targetKind === "session" ? (
          <label className="auto-field">
            <span>Conversation</span>
            <select className="text-input" value={personKey} onChange={(e) => setPersonKey(e.target.value)}>
              {people.map((p) => <option key={p.key} value={p.key}>@{p.handle} · {p.title}</option>)}
            </select>
          </label>
        ) : modes.length > 0 ? (
          <label className="auto-field">
            <span>Permission mode</span>
            <select className="text-input" value={permissionMode} onChange={(e) => setPermissionMode(e.target.value)}>
              <option value="">Normal mode (default)</option>
              {modes.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        ) : <div />}
      </div>

      <label className="auto-field">
        <span>Prompt</span>
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should the agent do?" required />
      </label>

      <div className="auto-actions">
        <button type="submit" className="btn-small primary">Save schedule</button>
        <button type="button" className="btn-small" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

interface EditableStep {
  id?: string;
  name: string;
  agent: AgentId;
  prompt: string;
  waitForOk: boolean;
  parallelWithPrev: boolean;
  reuseStepId?: string;
}

function WorkflowForm({ initial, onSave, onCancel }: {
  initial?: WorkflowDef;
  onSave: (input: WorkflowInput) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [steps, setSteps] = useState<EditableStep[]>(() =>
    initial?.steps.length
      ? initial.steps.map((st, i, arr) => ({
          id: st.id,
          name: st.name,
          agent: st.agent,
          prompt: st.prompt,
          waitForOk: Boolean(st.waitForOk),
          parallelWithPrev: Boolean(i > 0 && st.group && arr[i - 1]?.group === st.group),
          reuseStepId: st.reuseStepId,
        }))
      : [
          { name: "Step 1", agent: "claude", prompt: "{{input}}", waitForOk: false, parallelWithPrev: false },
          { name: "Step 2", agent: "codex", prompt: "Review the result below:\n\n{{previous}}", waitForOk: false, parallelWithPrev: false },
        ],
  );

  const updateStep = (i: number, patch: Partial<EditableStep>) =>
    setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const moveStep = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(i, 1);
      next.splice(j, 0, item!);
      if (next[0]) next[0] = { ...next[0], parallelWithPrev: false };
      return next;
    });
  };
  const removeStep = (i: number) => setSteps((prev) => {
    const next = prev.filter((_, idx) => idx !== i);
    if (next[0]) next[0] = { ...next[0], parallelWithPrev: false };
    return next;
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let groupNum = 0;
    const groups: (string | undefined)[] = steps.map(() => undefined);
    for (let i = 1; i < steps.length; i++) {
      if (steps[i]!.parallelWithPrev) {
        const g = groups[i - 1] ?? `g${++groupNum}`;
        groups[i - 1] = g;
        groups[i] = g;
      }
    }
    onSave({
      id: initial?.id,
      name,
      description,
      steps: steps.map((st, i) => ({
        id: st.id,
        name: st.name,
        agent: st.agent,
        prompt: st.prompt,
        waitForOk: st.waitForOk,
        group: groups[i],
        reuseStepId: st.reuseStepId,
      })),
    });
  };

  return (
    <form className="auto-form" onSubmit={submit}>
      <strong>{initial ? "Edit workflow" : "New workflow"}</strong>
      <label className="auto-field">
        <span>Name</span>
        <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Feature build and check" required />
      </label>
      <label className="auto-field">
        <span>Short description (optional)</span>
        <input className="text-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this workflow is for" />
      </label>

      <div className="auto-steps-edit">
        {steps.map((st, i) => (
          <div key={i} className="auto-step-card">
            <div className="auto-step-card-head">
              <span className="muted tiny">Step {i + 1}</span>
              <div className="auto-step-card-btns">
                <button type="button" className="icon-btn" disabled={i === 0} onClick={() => moveStep(i, -1)} aria-label="Move step up">↑</button>
                <button type="button" className="icon-btn" disabled={i === steps.length - 1} onClick={() => moveStep(i, 1)} aria-label="Move step down">↓</button>
                <button type="button" className="icon-btn" disabled={steps.length <= 1} onClick={() => removeStep(i)} aria-label="Remove step">×</button>
              </div>
            </div>
            <div className="auto-row-2">
              <input className="text-input" value={st.name} onChange={(e) => updateStep(i, { name: e.target.value })} placeholder="Step name" required />
              <select className="text-input" value={st.agent} onChange={(e) => updateStep(i, { agent: e.target.value as AgentId })}>
                {AGENTS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
              </select>
            </div>
            <textarea rows={2} value={st.prompt} onChange={(e) => updateStep(i, { prompt: e.target.value })}
              placeholder="Prompt (use {{input}} and {{previous}})" required />
            <div className="auto-checks">
              <label><input type="checkbox" checked={st.waitForOk} onChange={(e) => updateStep(i, { waitForOk: e.target.checked })} /> Wait for my OK before this step</label>
              {i > 0 && (
                <label><input type="checkbox" checked={st.parallelWithPrev} onChange={(e) => updateStep(i, { parallelWithPrev: e.target.checked })} /> Run at the same time as step {i}</label>
              )}
            </div>
          </div>
        ))}
        <button type="button" className="btn-small" onClick={() => setSteps((prev) => [...prev, { name: `Step ${prev.length + 1}`, agent: "claude", prompt: "{{previous}}", waitForOk: false, parallelWithPrev: false }])}>
          + Add step
        </button>
      </div>
      <p className="muted tiny auto-hint">Tip: use <code>{"{{input}}"}</code> for what you type when starting, and <code>{"{{previous}}"}</code> for the quoted result of the step before.</p>

      <div className="auto-actions">
        <button type="submit" className="btn-small primary">Save workflow</button>
        <button type="button" className="btn-small" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
