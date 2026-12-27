// Automation features: scheduled work and reusable workflows.

import type { AgentId } from "./events";
import "./together";

export type ScheduleRule =
  | { kind: "once"; at: number }
  | { kind: "interval"; every: number; unit: "minutes" | "hours" }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekdays"; hour: number; minute: number };

export type ScheduleTarget =
  | { kind: "new" }
  | { kind: "session"; personKey: string; label?: string };

export interface ScheduleRunResult {
  startedAt: number;
  finishedAt?: number;
  ok?: boolean;
  summary?: string;
  error?: string;
  sessionId?: string;
  personKey?: string;
}

export interface ScheduleProposal {
  handle: string;
  agent: AgentId;
  project: string;
  reason?: string;
}

export interface ScheduleItem {
  id: string;
  name: string;
  agent: AgentId;
  cwd: string;
  prompt: string;
  rule: ScheduleRule;
  target: ScheduleTarget;
  /** Undefined means the agent's normal permission mode. */
  permissionMode?: string;
  enabled: boolean;
  approval: "approved" | "pending";
  proposedBy?: ScheduleProposal;
  createdAt: number;
  nextRunAt?: number;
  runningSessionId?: string;
  runningStartedAt?: number;
  missedAt?: number;
  lastRun?: ScheduleRunResult;
}

export interface ScheduleInput {
  id?: string;
  name: string;
  agent: AgentId;
  cwd: string;
  prompt: string;
  rule: ScheduleRule;
  target: ScheduleTarget;
  permissionMode?: string;
  enabled?: boolean;
}

export interface WorkflowStepDef {
  id: string;
  name: string;
  agent: AgentId;
  prompt: string;
  waitForOk?: boolean;
  /** Adjacent steps sharing a group name run at the same time. */
  group?: string;
  /** Optional step id whose session should be continued for this step. */
  reuseStepId?: string;
}

export interface WorkflowDef {
  id: string;
  name: string;
  description?: string;
  starter?: boolean;
  steps: WorkflowStepDef[];
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowInput {
  id?: string;
  name: string;
  description?: string;
  steps: Omit<WorkflowStepDef, "id"> & { id?: string } extends never ? never : Array<{
    id?: string;
    name: string;
    agent: AgentId;
    prompt: string;
    waitForOk?: boolean;
    group?: string;
    reuseStepId?: string;
  }>;
}

export type StepRunStatus = "pending" | "waiting_ok" | "running" | "done" | "failed" | "stopped" | "interrupted";
export type WorkflowRunStatus = "running" | "waiting_ok" | "done" | "failed" | "stopped" | "interrupted";

export interface WorkflowStepRun {
  stepId: string;
  name: string;
  agent: AgentId;
  group?: string;
  waitForOk?: boolean;
  reuseStepId?: string;
  status: StepRunStatus;
  sessionId?: string;
  personKey?: string;
  startedAt?: number;
  finishedAt?: number;
  output?: string;
  error?: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  cwd: string;
  input: string;
  status: WorkflowRunStatus;
  startedAt: number;
  finishedAt?: number;
  steps: WorkflowStepRun[];
}

export interface AutomationSnapshot {
  schedules: ScheduleItem[];
  workflows: WorkflowDef[];
  runs: WorkflowRun[];
}

declare module "./together" {
  interface ZooCalls {
    "auto:state": { in: Record<string, never>; out: AutomationSnapshot };
    "auto:schedule-save": { in: ScheduleInput; out: ScheduleItem };
    "auto:schedule-toggle": { in: { id: string; enabled: boolean }; out: ScheduleItem };
    "auto:schedule-delete": { in: { id: string }; out: void };
    "auto:schedule-run-now": { in: { id: string }; out: ScheduleItem };
    "auto:schedule-dismiss-missed": { in: { id: string }; out: void };
    "auto:schedule-approve": { in: { id: string; approve: boolean }; out: void };
    "auto:workflow-save": { in: WorkflowInput; out: WorkflowDef };
    "auto:workflow-delete": { in: { id: string }; out: void };
    "auto:workflow-start": { in: { workflowId: string; cwd: string; input: string }; out: WorkflowRun };
    "auto:workflow-approve": { in: { runId: string; stepId: string }; out: WorkflowRun };
    "auto:workflow-stop": { in: { runId: string }; out: WorkflowRun };
    "auto:workflow-retry": { in: { runId: string; stepId: string }; out: WorkflowRun };
    "auto:workflow-continue": { in: { runId: string }; out: WorkflowRun };
    "auto:workflow-remove-run": { in: { runId: string }; out: void };
  }
  interface ZooEvents {
    "auto:changed": AutomationSnapshot;
  }
}
