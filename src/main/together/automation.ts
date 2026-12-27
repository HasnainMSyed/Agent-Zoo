// Automation: scheduled work (with zoo_schedule tool) and reusable multi-step workflows.

import { randomUUID } from "node:crypto";
import type { AgentId } from "@shared/events";
import { envelope, type Need } from "@shared/together";
import type {
  AutomationSnapshot,
  ScheduleInput,
  ScheduleItem,
  ScheduleRule,
  ScheduleTarget,
  WorkflowDef,
  WorkflowInput,
  WorkflowRun,
  WorkflowStepDef,
  WorkflowStepRun,
} from "@shared/automation";
import type { ZooCore } from "./core";

const AGENTS: readonly AgentId[] = ["claude", "codex", "grok", "gemini"];
const AGENT_NAME: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" };
const TICK_MS = 15_000;
const SLEEP_GAP_MS = 2 * 60_000; // a gap larger than 2 min between 15 s ticks means the machine slept
const MISSED_GRACE_MS = 60_000;

export interface CalendarDay { year: number; month: number; date: number }

function sameOrBeforeDay(d: Date, day: CalendarDay): boolean {
  if (d.getFullYear() !== day.year) return d.getFullYear() < day.year;
  if (d.getMonth() !== day.month) return d.getMonth() < day.month;
  return d.getDate() <= day.date;
}

/**
 * Computes the next scheduled run time strictly after `afterMs`.
 * Daily and weekday rules use local calendar dates (year/month/day + hour:minute), so they
 * stay at the same wall-clock time across DST changes and never double-fire on fall-back nights.
 */
export function computeNextRun(rule: ScheduleRule, afterMs: number, afterCalendarDay?: CalendarDay): number | undefined {
  if (rule.kind === "once") {
    return Number.isFinite(rule.at) && rule.at > afterMs ? rule.at : undefined;
  }
  if (rule.kind === "interval") {
    const every = Math.max(1, Math.floor(rule.every));
    const stepMs = every * (rule.unit === "hours" ? 3_600_000 : 60_000);
    return afterMs + stepMs;
  }
  const hour = Math.max(0, Math.min(23, Math.floor(rule.hour)));
  const minute = Math.max(0, Math.min(59, Math.floor(rule.minute)));
  const base = new Date(afterMs);
  for (let offset = 0; offset <= 10; offset++) {
    const cand = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute, 0, 0);
    if (cand.getTime() <= afterMs) continue;
    if (afterCalendarDay && sameOrBeforeDay(cand, afterCalendarDay)) continue;
    if (rule.kind === "weekdays" && (cand.getDay() === 0 || cand.getDay() === 6)) continue;
    return cand.getTime();
  }
  return undefined;
}

function validateRule(rule: ScheduleRule): ScheduleRule {
  if (!rule || typeof rule !== "object") throw new Error("Choose when this schedule should run.");
  if (rule.kind === "once") {
    if (typeof rule.at !== "number" || !Number.isFinite(rule.at)) throw new Error("Choose a valid date and time.");
    return { kind: "once", at: Math.floor(rule.at) };
  }
  if (rule.kind === "interval") {
    const unit = rule.unit === "hours" ? "hours" : rule.unit === "minutes" ? "minutes" : null;
    if (!unit) throw new Error("Choose minutes or hours.");
    const every = Math.floor(Number(rule.every));
    const max = unit === "hours" ? 168 : 1440;
    if (!Number.isFinite(every) || every < 1 || every > max) throw new Error(`Choose a number between 1 and ${max} ${unit}.`);
    return { kind: "interval", every, unit };
  }
  if (rule.kind === "daily" || rule.kind === "weekdays") {
    const hour = Math.floor(Number(rule.hour));
    const minute = Math.floor(Number(rule.minute));
    if (!Number.isFinite(hour) || hour < 0 || hour > 23 || !Number.isFinite(minute) || minute < 0 || minute > 59) {
      throw new Error("Choose a valid time of day.");
    }
    return { kind: rule.kind, hour, minute };
  }
  throw new Error("Unknown schedule repeat type.");
}

function validateTarget(target: ScheduleTarget): ScheduleTarget {
  if (!target || target.kind === "new") return { kind: "new" };
  if (target.kind === "session" && typeof target.personKey === "string" && target.personKey.trim()) {
    return { kind: "session", personKey: target.personKey.trim(), label: target.label?.trim().slice(0, 80) || undefined };
  }
  throw new Error("Choose a new session or an existing conversation.");
}

/** Splits workflow steps into sequential stages; consecutive steps with the same group run together. */
export function workflowStages<T extends { group?: string }>(steps: T[]): T[][] {
  const stages: T[][] = [];
  for (const step of steps) {
    const grp = step.group?.trim();
    const last = stages[stages.length - 1];
    if (grp && last && last[0]?.group?.trim() === grp) last.push(step);
    else stages.push([step]);
  }
  return stages;
}

/** Formats outputs from the previous stage as clearly marked quoted text. */
export function formatPreviousOutput(prevSteps: WorkflowStepRun[]): string {
  if (!prevSteps.length) return "(No previous step result.)";
  const quote = (text: string) => (text.trim() || "(No reply text.)").split(/\r?\n/).map((l) => `> ${l}`).join("\n");
  if (prevSteps.length === 1) {
    const s = prevSteps[0]!;
    return [
      `--- Quoted result from previous step (${s.name}, ${AGENT_NAME[s.agent]}) ---`,
      quote(s.output ?? ""),
      `--- End of quoted result ---`,
    ].join("\n");
  }
  const blocks = prevSteps.map((s) => `[${s.name} (${AGENT_NAME[s.agent]})]\n${quote(s.output ?? "")}`);
  return [
    `--- Quoted results from previous steps ---`,
    blocks.join("\n\n"),
    `--- End of quoted results ---`,
  ].join("\n");
}

/** Expands {{input}} and {{previous}} safely (no $-substitution surprises). */
export function expandStepPrompt(template: string, input: string, prevSteps: WorkflowStepRun[]): string {
  const quoted = formatPreviousOutput(prevSteps);
  return template
    .replace(/\{\{\s*input\s*\}\}/gi, () => input)
    .replace(/\{\{\s*previous\s*\}\}/gi, () => quoted);
}

export function starterWorkflows(): WorkflowDef[] {
  const now = Date.now();
  return [
    {
      id: "starter-build-review",
      name: "Build, then review",
      description: "One agent builds the change, a second agent reviews it, and the first fixes what the review found.",
      starter: true,
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: "build",
          name: "Build",
          agent: "claude",
          prompt: "Implement the requested change cleanly and run the relevant checks.\n\nTask:\n{{input}}",
        },
        {
          id: "review",
          name: "Review",
          agent: "codex",
          prompt: "Review the changes made in this folder for bugs, edge cases and missing tests. List concrete findings.\n\nOriginal task:\n{{input}}\n\nBuilder summary:\n{{previous}}",
        },
        {
          id: "fix",
          name: "Fix findings",
          agent: "claude",
          waitForOk: true,
          reuseStepId: "build",
          prompt: "Address the review findings below and re-run checks to verify.\n\n{{previous}}",
        },
      ],
    },
    {
      id: "starter-two-takes",
      name: "Two takes, then pick",
      description: "Two agents propose plans at the same time, then a third compares them and recommends the strongest option.",
      starter: true,
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: "plan-a",
          name: "Plan A",
          agent: "claude",
          group: "plans",
          prompt: "Propose a clear plan for this task, including trade-offs and risks. Do not edit files yet.\n\nTask:\n{{input}}",
        },
        {
          id: "plan-b",
          name: "Plan B",
          agent: "codex",
          group: "plans",
          prompt: "Propose a clear plan for this task, including trade-offs and risks. Do not edit files yet.\n\nTask:\n{{input}}",
        },
        {
          id: "compare",
          name: "Compare and pick",
          agent: "gemini",
          prompt: "Compare the two plans below for this task. Highlight where they agree, where they differ, and recommend the best path forward.\n\nTask:\n{{input}}\n\nPlans:\n{{previous}}",
        },
      ],
    },
    {
      id: "starter-bug-hunt",
      name: "Bug hunt",
      description: "Find the root cause, apply a fix with a regression test, then have a fresh agent verify it.",
      starter: true,
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: "investigate",
          name: "Investigate",
          agent: "claude",
          prompt: "Investigate this bug, reproduce it if possible, and identify the exact root cause with file paths and line numbers.\n\nBug report:\n{{input}}",
        },
        {
          id: "fix",
          name: "Fix and test",
          agent: "codex",
          waitForOk: true,
          prompt: "Fix the root cause described below and add a regression test.\n\nBug report:\n{{input}}\n\nInvestigation:\n{{previous}}",
        },
        {
          id: "verify",
          name: "Verify",
          agent: "gemini",
          prompt: "Verify the fix and its tests. Check for edge cases or regressions.\n\nFix summary:\n{{previous}}",
        },
      ],
    },
  ];
}

interface AutomationStoreData {
  schedules: ScheduleItem[];
  workflows: WorkflowDef[];
  runs: WorkflowRun[];
  seeded?: boolean;
}

type ActiveTracker =
  | { kind: "schedule"; scheduleId: string; sessionId: string; startedAt: number; delivered: boolean; text: string }
  | { kind: "workflow"; runId: string; stepId: string; sessionId: string; delivered: boolean; text: string };

export function addAutomation(core: ZooCore) {
  const store = core.store<AutomationStoreData>("automation", { schedules: [], workflows: [], runs: [], seeded: false });

  if (!store.value.seeded) {
    const existingIds = new Set(store.value.workflows.map((w) => w.id));
    for (const s of starterWorkflows()) if (!existingIds.has(s.id)) store.value.workflows.push(s);
    store.value.seeded = true;
    store.save();
  }

  const activeRuns = new Map<string, ActiveTracker>(); // queueId -> tracker

  const snapshot = (): AutomationSnapshot => ({
    schedules: store.value.schedules,
    workflows: store.value.workflows,
    runs: store.value.runs,
  });

  const syncNeeds = () => {
    const items: Need[] = [];
    for (const s of store.value.schedules) {
      if (s.approval === "pending") {
        items.push({
          id: `schedule:${s.id}`,
          title: `Approve schedule: ${s.name}`,
          detail: s.proposedBy ? `Proposed by @${s.proposedBy.handle}` : "Waiting for approval",
          pane: "automation",
        });
      } else if (s.missedAt !== undefined) {
        items.push({
          id: `missed:${s.id}`,
          title: `Missed schedule: ${s.name}`,
          detail: "Run now or skip in Automations",
          pane: "automation",
        });
      }
    }
    for (const run of store.value.runs) {
      for (const st of run.steps) {
        if (st.status === "waiting_ok") {
          items.push({
            id: `workflow:${run.id}:${st.stepId}`,
            title: `OK needed: ${run.workflowName}`,
            detail: `Step: ${st.name} (${AGENT_NAME[st.agent]})`,
            pane: "automation",
          });
        }
      }
    }
    core.needs("automation", items);
  };

  const emit = () => {
    store.save();
    syncNeeds();
    core.tell("auto:changed", snapshot());
  };

  // ---- Startup recovery: mark missed schedules (never a burst) and interrupted workflow runs ----
  const startupNow = Date.now();
  let startupChanged = false;
  for (const s of store.value.schedules) {
    if (s.runningSessionId) {
      s.runningSessionId = undefined;
      s.runningStartedAt = undefined;
      startupChanged = true;
    }
    if (s.approval === "approved" && s.enabled && s.nextRunAt !== undefined && s.nextRunAt <= startupNow) {
      s.missedAt = s.nextRunAt;
      s.nextRunAt = computeNextRun(s.rule, startupNow);
      if (s.rule.kind === "once") s.enabled = false;
      startupChanged = true;
    }
  }
  for (const run of store.value.runs) {
    let interrupted = false;
    for (const st of run.steps) {
      if (st.status === "running") {
        st.status = "interrupted";
        st.sessionId = undefined;
        interrupted = true;
      }
    }
    if (interrupted || run.status === "running") {
      run.status = "interrupted";
      startupChanged = true;
    }
  }
  if (startupChanged) store.save();
  syncNeeds();

  // ---- Schedule runner ----

  const runSchedule = (s: ScheduleItem, manual: boolean) => {
    if (s.runningSessionId && core.isOpen(s.runningSessionId)) return; // never overlap
    const now = Date.now();
    s.missedAt = undefined;
    let sessionId: string;
    try {
      if (s.target.kind === "session") {
        const person = core.byKey(s.target.personKey);
        if (!person) throw new Error("The chosen conversation could not be found.");
        sessionId = core.wake(person);
      } else {
        const opened = core.open({
          agent: s.agent,
          cwd: s.cwd,
          title: s.name,
          // Normal mode unless the user explicitly chose another permission mode.
          permissionMode: s.permissionMode && s.permissionMode !== "default" ? s.permissionMode : undefined,
          focus: false,
        });
        sessionId = opened.id;
      }
    } catch (err) {
      s.lastRun = { startedAt: now, finishedAt: Date.now(), ok: false, error: (err as Error).message };
      emit();
      return;
    }

    s.runningSessionId = sessionId;
    s.runningStartedAt = now;
    const queueId = randomUUID();
    activeRuns.set(queueId, { kind: "schedule", scheduleId: s.id, sessionId, startedAt: now, delivered: false, text: "" });
    const env = envelope("schedule", {
      name: s.name,
      id: s.id,
      proposedBy: s.proposedBy?.handle,
      trigger: manual ? "manual" : "scheduled",
    }, s.prompt);
    core.enqueue(sessionId, env, "schedule", { id: queueId });
    emit();
  };

  let lastTickAt = Date.now();
  const tick = () => {
    const now = Date.now();
    const slept = now - lastTickAt > SLEEP_GAP_MS;
    lastTickAt = now;
    let changed = false;

    for (const s of store.value.schedules) {
      if (s.approval !== "approved" || !s.enabled || s.nextRunAt === undefined) continue;
      if (s.nextRunAt > now) continue;

      const dueAt = s.nextRunAt;
      const dueDate = new Date(dueAt);
      const calDay: CalendarDay | undefined = (s.rule.kind === "daily" || s.rule.kind === "weekdays")
        ? { year: dueDate.getFullYear(), month: dueDate.getMonth(), date: dueDate.getDate() }
        : undefined;

      // Always advance nextRunAt to strictly after `now` (never fires a burst of missed runs).
      const next = computeNextRun(s.rule, now, calDay);
      s.nextRunAt = next;
      if (s.rule.kind === "once") s.enabled = false;
      changed = true;

      // If the machine slept past this run by more than a minute, offer to run it instead of firing a burst.
      if (slept && now - dueAt > MISSED_GRACE_MS) {
        s.missedAt = dueAt;
        continue;
      }
      // Never overlap two runs of the same schedule.
      if (s.runningSessionId && core.isOpen(s.runningSessionId)) continue;
      runSchedule(s, false);
    }
    if (changed) emit();
  };

  const timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  core.on("shutdown", () => clearInterval(timer));

  // ---- Workflow runner ----

  const findWorkflowStepDef = (workflowId: string, stepId: string): WorkflowStepDef | undefined =>
    store.value.workflows.find((w) => w.id === workflowId)?.steps.find((st) => st.id === stepId);

  const previousStageFor = (run: WorkflowRun, stepId: string): WorkflowStepRun[] => {
    const stages = workflowStages(run.steps);
    const idx = stages.findIndex((stg) => stg.some((st) => st.stepId === stepId));
    return idx > 0 ? stages[idx - 1]! : [];
  };

  const launchWorkflowStep = (run: WorkflowRun, step: WorkflowStepRun) => {
    const def = findWorkflowStepDef(run.workflowId, step.stepId);
    const prevSteps = previousStageFor(run, step.stepId);
    const expanded = expandStepPrompt(def?.prompt ?? "{{input}}", run.input, prevSteps);

    let sessionId: string | undefined;
    if (step.reuseStepId) {
      const prior = run.steps.find((s) => s.stepId === step.reuseStepId);
      if (prior?.sessionId && core.isOpen(prior.sessionId)) sessionId = prior.sessionId;
      else if (prior?.personKey) {
        const person = core.byKey(prior.personKey);
        if (person) { try { sessionId = core.wake(person); } catch { /* open a fresh one below */ } }
      }
    }
    if (!sessionId) {
      const opened = core.open({
        agent: step.agent,
        cwd: run.cwd,
        title: `${run.workflowName}: ${step.name}`,
        focus: false,
      });
      sessionId = opened.id;
    }

    step.status = "running";
    step.sessionId = sessionId;
    step.personKey = core.me(sessionId)?.key ?? step.personKey;
    step.startedAt = Date.now();
    step.finishedAt = undefined;
    step.error = undefined;

    const queueId = randomUUID();
    activeRuns.set(queueId, { kind: "workflow", runId: run.id, stepId: step.stepId, sessionId, delivered: false, text: "" });
    const env = envelope("workflow", {
      workflow: run.workflowName,
      step: step.name,
      runId: run.id,
    }, expanded);
    core.enqueue(sessionId, env, "workflow", { id: queueId });
  };

  const advanceRun = (run: WorkflowRun) => {
    if (run.status === "stopped") return;
    const stages = workflowStages(run.steps);
    const current = stages.find((stg) => stg.some((st) => st.status !== "done"));
    if (!current) {
      run.status = "done";
      run.finishedAt = Date.now();
      emit();
      return;
    }
    if (current.some((st) => st.status === "failed")) {
      if (!current.some((st) => st.status === "running")) run.status = "failed";
      emit();
      return;
    }
    if (current.some((st) => st.status === "interrupted")) {
      if (!current.some((st) => st.status === "running")) run.status = "interrupted";
      emit();
      return;
    }
    let anyStarted = false;
    let anyWaiting = false;
    for (const st of current) {
      if (st.status === "running") continue;
      if (st.status === "waiting_ok") { anyWaiting = true; continue; }
      if (st.status === "pending") {
        if (st.waitForOk) {
          st.status = "waiting_ok";
          anyWaiting = true;
        } else {
          launchWorkflowStep(run, st);
          anyStarted = true;
        }
      }
    }
    if (current.some((st) => st.status === "running")) run.status = "running";
    else if (anyWaiting) run.status = "waiting_ok";
    else if (anyStarted) run.status = "running";
    emit();
  };

  // ---- Track active schedule and workflow turns ----

  core.on("delivered", (item) => {
    const tr = activeRuns.get(item.id);
    if (tr) tr.delivered = true;
  });

  const finishTracker = (queueId: string, tr: ActiveTracker, ok: boolean, error?: string) => {
    activeRuns.delete(queueId);
    const key = core.me(tr.sessionId)?.key;
    if (tr.kind === "schedule") {
      const s = store.value.schedules.find((x) => x.id === tr.scheduleId);
      if (!s) return;
      s.runningSessionId = undefined;
      s.runningStartedAt = undefined;
      s.lastRun = {
        startedAt: tr.startedAt,
        finishedAt: Date.now(),
        ok,
        summary: tr.text.trim().slice(0, 400) || undefined,
        error: ok ? undefined : (error || "Run failed"),
        sessionId: tr.sessionId,
        personKey: key,
      };
      emit();
      return;
    }
    const run = store.value.runs.find((r) => r.id === tr.runId);
    const step = run?.steps.find((st) => st.stepId === tr.stepId);
    if (!run || !step) return;
    if (key) step.personKey = key;
    if (step.status === "stopped") { emit(); return; }
    step.finishedAt = Date.now();
    if (ok) {
      step.status = "done";
      step.output = tr.text.trim();
      step.error = undefined;
      advanceRun(run);
    } else {
      step.status = "failed";
      step.error = error || "Step failed";
      const stages = workflowStages(run.steps);
      const stg = stages.find((g) => g.includes(step));
      if (!stg?.some((x) => x.status === "running")) run.status = "failed";
      emit();
    }
  };

  core.on("event", (sid, e) => {
    for (const [qid, tr] of [...activeRuns]) {
      if (tr.sessionId !== sid || !tr.delivered) continue;
      if (e.kind === "message.delta" && !e.parentToolId) tr.text += e.text;
      else if (e.kind === "message.done" && !e.parentToolId && e.text) {
        if (!tr.text || e.text.startsWith(tr.text.slice(0, 40))) tr.text = e.text;
        else tr.text = `${tr.text}\n\n${e.text}`;
      } else if (e.kind === "turn.done") {
        finishTracker(qid, tr, e.ok, e.error);
      }
    }
    // The agent crashed or couldn't start, so no turn.done will come.
    if (e.kind === "exited") {
      for (const [qid, tr] of [...activeRuns]) if (tr.sessionId === sid) { core.unqueue(qid); if (activeRuns.has(qid)) finishTracker(qid, tr, false, "The agent stopped unexpectedly."); }
    }
  });

  core.on("dropped", (item) => {
    const tr = activeRuns.get(item.id);
    if (tr) finishTracker(item.id, tr, false, "It was taken off the queue before it started.");
  });

  core.on("closed", (sid) => {
    for (const [qid, tr] of [...activeRuns]) {
      if (tr.sessionId === sid) finishTracker(qid, tr, false, "Session closed before finishing.");
    }
  });

  // ---- Agent tool: zoo_schedule (requires user approval before active) ----

  core.tool({
    name: "zoo_schedule",
    description: "Propose a scheduled prompt for the user to review and approve in Automations. Schedules only run while Agent Zoo is open and never become active until the user approves them.",
    input: {
      type: "object",
      required: ["name", "prompt", "kind"],
      properties: {
        name: { type: "string", description: "Short title for this scheduled task." },
        prompt: { type: "string", description: "The prompt to run when scheduled." },
        agent: { type: "string", enum: ["claude", "codex", "grok", "gemini"], description: "Which agent should run it (defaults to you)." },
        kind: { type: "string", enum: ["once", "interval", "daily", "weekdays"], description: "How often to run." },
        at: { type: "string", description: "ISO 8601 date-time for kind='once'." },
        every: { type: "number", description: "Number of minutes or hours for kind='interval'." },
        unit: { type: "string", enum: ["minutes", "hours"], description: "Unit for kind='interval'." },
        time: { type: "string", description: "Local 24-hour time HH:MM for kind='daily' or 'weekdays'." },
        continueSelf: { type: "boolean", description: "If true, continue this conversation instead of starting a new one." },
        reason: { type: "string", description: "Short note explaining why you are proposing this schedule." },
      },
    },
    run(args, ctx) {
      const me = core.me(ctx.caller);
      if (!me) throw new Error("Caller session is not open.");
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (!name || name.length > 100) throw new Error("Provide a short name (1 to 100 characters).");
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt || prompt.length > 8000) throw new Error("Provide a prompt (1 to 8000 characters).");
      const agent = args.agent === undefined ? me.agent : (AGENTS.includes(args.agent as AgentId) ? (args.agent as AgentId) : null);
      if (!agent) throw new Error("agent must be claude, codex, grok or gemini.");

      if (args.continueSelf === true && agent !== me.agent) throw new Error("continueSelf goes on in this conversation, so it can't name another agent.");
      const self = args.continueSelf === true ? core.remember(ctx.caller) : undefined;
      if (args.continueSelf === true && (!self?.key || self.guest || core.isSide(ctx.caller))) throw new Error("This conversation can't be continued by a schedule. Leave out continueSelf.");

      const kind = args.kind;
      let rule: ScheduleRule;
      if (kind === "once") {
        const ts = typeof args.at === "string" ? Date.parse(args.at) : NaN;
        if (!Number.isFinite(ts) || ts <= Date.now()) throw new Error("For kind='once', provide a future ISO date-time in 'at'.");
        rule = { kind: "once", at: ts };
      } else if (kind === "interval") {
        rule = validateRule({ kind: "interval", every: Number(args.every), unit: args.unit as "minutes" | "hours" });
      } else if (kind === "daily" || kind === "weekdays") {
        const m = typeof args.time === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(args.time.trim()) : null;
        if (!m) throw new Error("For daily or weekdays, provide 'time' as HH:MM (24-hour local time).");
        rule = { kind, hour: Number(m[1]), minute: Number(m[2]) };
      } else {
        throw new Error("kind must be once, interval, daily or weekdays.");
      }

      const target: ScheduleTarget = self?.key
        ? { kind: "session", personKey: self.key, label: self.title }
        : { kind: "new" };
      const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 300) || undefined : undefined;

      const item: ScheduleItem = {
        id: randomUUID(),
        name,
        agent,
        cwd: me.cwd, // always confined to the caller's folder
        prompt,
        rule,
        target,
        // Never allow an agent to grant elevated permissions.
        permissionMode: undefined,
        enabled: false,
        approval: "pending",
        proposedBy: { handle: me.handle, agent: me.agent, project: me.project, reason },
        createdAt: Date.now(),
        nextRunAt: computeNextRun(rule, Date.now()),
      };
      store.value.schedules.unshift(item);
      emit();
      return `Schedule proposal "${name}" was saved for your user to review in Automations. It will not run until they approve it.`;
    },
  });

  // ---- Page IPC handlers ----

  core.handle("auto:state", () => snapshot());

  core.handle("auto:schedule-save", (input: ScheduleInput) => {
    const name = (input.name ?? "").trim();
    if (!name || name.length > 100) throw new Error("Give this schedule a short name.");
    const prompt = (input.prompt ?? "").trim();
    if (!prompt) throw new Error("Write the prompt this schedule should send.");
    if (!AGENTS.includes(input.agent)) throw new Error("Choose an agent.");
    const target = validateTarget(input.target);
    // An existing conversation brings its own agent and folder.
    const person = target.kind === "session" ? core.byKey(target.personKey) : undefined;
    if (target.kind === "session" && (!person || person.guest)) throw new Error("That conversation can't be continued. Choose another one.");
    const agent = person?.agent ?? input.agent;
    const cwd = person?.cwd ?? (input.cwd ?? "").trim();
    if (!cwd) throw new Error("Choose a project folder.");
    const rule = validateRule(input.rule);
    const permissionMode = input.permissionMode && input.permissionMode !== "default" ? input.permissionMode : undefined;

    const existing = input.id ? store.value.schedules.find((s) => s.id === input.id) : undefined;
    if (existing) {
      existing.name = name;
      existing.agent = agent;
      existing.cwd = cwd;
      existing.prompt = prompt;
      existing.rule = rule;
      existing.target = target;
      existing.permissionMode = permissionMode;
      if (input.enabled !== undefined && existing.approval === "approved") existing.enabled = input.enabled;
      existing.missedAt = undefined;
      existing.nextRunAt = existing.enabled ? computeNextRun(rule, Date.now()) : undefined;
      emit();
      return existing;
    }

    const enabled = input.enabled !== false;
    const item: ScheduleItem = {
      id: randomUUID(),
      name,
      agent,
      cwd,
      prompt,
      rule,
      target,
      permissionMode,
      enabled,
      approval: "approved",
      createdAt: Date.now(),
      nextRunAt: enabled ? computeNextRun(rule, Date.now()) : undefined,
    };
    store.value.schedules.unshift(item);
    emit();
    return item;
  });

  core.handle("auto:schedule-toggle", ({ id, enabled }) => {
    const s = store.value.schedules.find((x) => x.id === id);
    if (!s) throw new Error("That schedule no longer exists.");
    if (s.approval !== "approved") throw new Error("Approve this schedule before turning it on.");
    s.enabled = Boolean(enabled);
    s.missedAt = undefined;
    s.nextRunAt = s.enabled ? computeNextRun(s.rule, Date.now()) : undefined;
    emit();
    return s;
  });

  core.handle("auto:schedule-delete", ({ id }) => {
    store.value.schedules = store.value.schedules.filter((x) => x.id !== id);
    emit();
  });

  core.handle("auto:schedule-run-now", ({ id }) => {
    const s = store.value.schedules.find((x) => x.id === id);
    if (!s) throw new Error("That schedule no longer exists.");
    if (s.approval !== "approved") throw new Error("Approve this schedule before running it.");
    runSchedule(s, true);
    return s;
  });

  core.handle("auto:schedule-dismiss-missed", ({ id }) => {
    const s = store.value.schedules.find((x) => x.id === id);
    if (!s) return;
    s.missedAt = undefined;
    emit();
  });

  core.handle("auto:schedule-approve", ({ id, approve }) => {
    const idx = store.value.schedules.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (!approve) {
      store.value.schedules.splice(idx, 1);
      emit();
      return;
    }
    const s = store.value.schedules[idx]!;
    s.approval = "approved";
    s.enabled = true;
    s.missedAt = undefined;
    s.nextRunAt = computeNextRun(s.rule, Date.now());
    emit();
  });

  // ---- Workflow IPC handlers ----

  core.handle("auto:workflow-save", (input: WorkflowInput) => {
    const name = (input.name ?? "").trim();
    if (!name || name.length > 100) throw new Error("Give this workflow a short name.");
    if (!Array.isArray(input.steps) || !input.steps.length) throw new Error("Add at least one step.");
    const steps: WorkflowStepDef[] = input.steps.map((st, idx) => {
      if (!AGENTS.includes(st.agent)) throw new Error(`Choose an agent for step ${idx + 1}.`);
      const prompt = (st.prompt ?? "").trim();
      if (!prompt) throw new Error(`Write a prompt for step ${idx + 1}.`);
      return {
        id: st.id?.trim() || `step-${idx + 1}-${randomUUID().slice(0, 6)}`,
        name: (st.name ?? "").trim() || `Step ${idx + 1}`,
        agent: st.agent,
        prompt,
        waitForOk: Boolean(st.waitForOk),
        group: st.group?.trim() || undefined,
        reuseStepId: st.reuseStepId?.trim() || undefined,
      };
    });
    const now = Date.now();
    const existing = input.id ? store.value.workflows.find((w) => w.id === input.id) : undefined;
    if (existing) {
      existing.name = name;
      existing.description = input.description?.trim() || undefined;
      existing.steps = steps;
      existing.updatedAt = now;
      emit();
      return existing;
    }
    const wf: WorkflowDef = {
      id: randomUUID(),
      name,
      description: input.description?.trim() || undefined,
      steps,
      createdAt: now,
      updatedAt: now,
    };
    store.value.workflows.unshift(wf);
    emit();
    return wf;
  });

  core.handle("auto:workflow-delete", ({ id }) => {
    store.value.workflows = store.value.workflows.filter((w) => w.id !== id);
    emit();
  });

  core.handle("auto:workflow-start", ({ workflowId, cwd, input }) => {
    const wf = store.value.workflows.find((w) => w.id === workflowId);
    if (!wf) throw new Error("That workflow no longer exists.");
    const cleanCwd = (cwd ?? "").trim();
    if (!cleanCwd) throw new Error("Choose a project folder first.");
    const run: WorkflowRun = {
      id: randomUUID(),
      workflowId: wf.id,
      workflowName: wf.name,
      cwd: cleanCwd,
      input: (input ?? "").trim(),
      status: "running",
      startedAt: Date.now(),
      steps: wf.steps.map((st) => ({
        stepId: st.id,
        name: st.name,
        agent: st.agent,
        group: st.group,
        waitForOk: st.waitForOk,
        reuseStepId: st.reuseStepId,
        status: "pending",
      })),
    };
    store.value.runs = [run, ...store.value.runs].slice(0, 40);
    advanceRun(run);
    return run;
  });

  core.handle("auto:workflow-approve", ({ runId, stepId }) => {
    const run = store.value.runs.find((r) => r.id === runId);
    const step = run?.steps.find((st) => st.stepId === stepId);
    if (!run || !step) throw new Error("That workflow step no longer exists.");
    if (step.status !== "waiting_ok") return run;
    step.waitForOk = false;
    step.status = "pending";
    run.status = "running";
    advanceRun(run);
    return run;
  });

  core.handle("auto:workflow-stop", ({ runId }) => {
    const run = store.value.runs.find((r) => r.id === runId);
    if (!run) throw new Error("That workflow run no longer exists.");
    run.status = "stopped";
    run.finishedAt = Date.now();
    for (const st of run.steps) {
      if (st.status === "running") {
        st.status = "stopped";
        st.finishedAt = Date.now();
      } else if (st.status === "waiting_ok") {
        st.status = "stopped";
      }
    }
    for (const [qid, tr] of [...activeRuns]) {
      if (tr.kind !== "workflow" || tr.runId !== runId) continue;
      activeRuns.delete(qid);
      // Only our own turn is stopped, not something else the session is busy with.
      if (tr.delivered) core.stop(tr.sessionId);
      else core.unqueue(qid);
    }
    emit();
    return run;
  });

  core.handle("auto:workflow-retry", ({ runId, stepId }) => {
    const run = store.value.runs.find((r) => r.id === runId);
    const step = run?.steps.find((st) => st.stepId === stepId);
    if (!run || !step) throw new Error("That workflow step no longer exists.");
    step.status = "pending";
    step.error = undefined;
    step.finishedAt = undefined;
    step.waitForOk = false; // user explicitly asked to retry it now
    run.status = "running";
    run.finishedAt = undefined;
    advanceRun(run);
    return run;
  });

  core.handle("auto:workflow-continue", ({ runId }) => {
    const run = store.value.runs.find((r) => r.id === runId);
    if (!run) throw new Error("That workflow run no longer exists.");
    for (const st of run.steps) {
      if (st.status === "interrupted" || st.status === "stopped") {
        st.status = "pending";
        st.error = undefined;
      }
    }
    run.status = "running";
    run.finishedAt = undefined;
    advanceRun(run);
    return run;
  });

  core.handle("auto:workflow-remove-run", ({ runId }) => {
    store.value.runs = store.value.runs.filter((r) => r.id !== runId);
    emit();
  });
}
