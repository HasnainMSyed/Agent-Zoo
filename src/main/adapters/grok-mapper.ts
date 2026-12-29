// Pure translation from Grok's ACP stream (`grok agent stdio`, docs/PROTOCOLS.md) to AgentEvents.
// The parts every ACP agent shares are in acp-mapper.ts.

import type { AgentEvent, DiffHunk } from "@shared/events";
import type { ModelOption } from "@shared/commands";
import { AcpMapperBase, toolKind, type Json, type Tool } from "./acp-mapper";

/** xAI reports cost in ticks of 1e-10 USD (checked against `grok usage`). */
export const TICKS_PER_USD = 1e10;

/** Diff of a search/replace edit: shared leading and trailing lines become context. */
export function textDiff(oldText: string, newText: string, start = 1): DiffHunk {
  const a = oldText.split("\n"), b = newText.split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  const lines = [
    ...a.slice(0, pre).map((l) => " " + l),
    ...a.slice(pre, a.length - post).map((l) => "-" + l),
    ...b.slice(pre, b.length - post).map((l) => "+" + l),
    ...a.slice(a.length - post).map((l) => " " + l),
  ];
  return { oldStart: start, newStart: start, lines };
}

export class GrokMapper extends AcpMapperBase {
  private totals = { input: 0, output: 0, ticks: 0 };

  constructor(cwd: string) { super("grok", "Grok", cwd); }

  /** Call with the id from session/new; emits session.started once the model is known too. */
  ready(sessionId: string): AgentEvent[] {
    this.sessionId = sessionId;
    return this.start(undefined);
  }

  protected readTool(u: Json): Tool {
    const meta = u._meta?.["x.ai/tool"] ?? {};
    const name = String(meta.name ?? u.title ?? "tool");
    return { kind: toolKind(u.kind ?? meta.kind, name), name, label: meta.label, input: u.rawInput ?? {}, shown: 0, path: u.locations?.[0]?.path };
  }

  protected diffs(content: unknown): DiffHunk[] {
    return Array.isArray(content) ? content.filter((c) => c?.type === "diff").map((c) => textDiff(c.oldText ?? "", c.newText ?? "", c._meta?.old_line ?? 1)) : [];
  }

  /** Grok numbers the lines it reads ("  12→text"). */
  protected readResult(text: string) { return { content: text.split("\n").map((l) => l.replace(/^\s*\d+→/, "")).join("\n") }; }

  protected extra(method: string, p: Json): AgentEvent[] {
    switch (method) {
      case "_x.ai/models/update": {
        const all: Json[] = p.availableModels ?? [];
        const current = all.find((m) => m.modelId === p.currentModelId);
        this.contextWindow = current?._meta?.totalContextTokens ?? this.contextWindow;
        const models: ModelOption[] = all.map((m) => ({
          id: m.modelId, label: m.name ?? m.modelId, description: m.description,
          efforts: (m._meta?.reasoningEfforts ?? []).map((e: Json) => e.id ?? e.value),
        }));
        return [...this.start(p.currentModelId), { kind: "models", models, current: p.currentModelId, effort: current?._meta?.reasoningEffort }];
      }
      case "_x.ai/session_notification": return this.notification(p.update ?? {}, p.sessionId);
      case "_x.ai/session/prompt_complete": return this.endTurn(p.stopReason);
      default: return [];
    }
  }

  private notification(u: Json, from?: string): AgentEvent[] {
    switch (u.sessionUpdate) {
      case "model_changed": return this.start(u.model_id);
      case "hook_run_started": return [{ kind: "hook", name: u.event_name ?? "hook", phase: "started" }];
      case "hook_execution": {
        const runs: Json[] = u.runs ?? [];
        return [{ kind: "hook", name: u.event_name ?? "hook", phase: "finished", ok: runs.every((r) => r.status?.status === "success") }];
      }
      case "response_completed": {
        const x = u.usage ?? {};
        this.contextUsed = (x.input_tokens ?? 0) + (x.cache_read_input_tokens ?? 0);
        return [];
      }
      case "turn_completed": {
        // Grok reports usage per turn; the UI shows session totals, as Claude and Codex do.
        const x = u.usage ?? {};
        this.totals.input += x.inputTokens ?? 0;
        this.totals.output += x.outputTokens ?? 0;
        if (typeof x.costUsdTicks === "number") this.totals.ticks += x.costUsdTicks;
        const usage: AgentEvent = {
          kind: "usage", inputTokens: this.totals.input, outputTokens: this.totals.output,
          costUsd: this.totals.ticks ? this.totals.ticks / TICKS_PER_USD : undefined,
          contextWindow: this.contextWindow, contextUsed: this.contextUsed,
        };
        // The only sign that work Grok carried on with by itself is over. A subagent's turn isn't ours.
        return [usage, ...(from === this.sessionId ? this.endTurn(u.stop_reason ?? u.stopReason) : [])];
      }
      default: return [];
    }
  }
}
