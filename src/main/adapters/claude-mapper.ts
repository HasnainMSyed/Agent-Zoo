// Pure translation from Claude Code stream-json (docs/PROTOCOLS.md) to AgentEvents.
// Kept free of process I/O so it can be tested by replaying fixtures.

import { nameDefault } from "@shared/models";
import type { AgentEvent, DiffHunk, PermissionOption, ToolKind, ToolResult } from "@shared/events";
import { mergeCommands, modelInUse, type ModelOption, type SlashCommand } from "@shared/commands";
import { imageUrl, readImage, withImages } from "@shared/images";

type Json = Record<string, any>;

export function toolKind(name: string): ToolKind {
  if (name === "Bash" || name === "BashOutput" || name === "PowerShell") return "shell";
  if (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(name)) return "edit";
  if (name === "Read") return "read";
  if (["Grep", "Glob", "LS"].includes(name)) return "search";
  if (name === "WebFetch" || name === "WebSearch") return "web";
  if (name === "Task" || name === "Agent") return "subagent";
  if (name === "TodoWrite") return "todo";
  if (name.startsWith("mcp__")) return "mcp";
  return "other";
}

const basename = (p: unknown) => (typeof p === "string" ? p.split(/[\\/]/).pop() || p : "");

export function toolTitle(name: string, input: Json): string {
  switch (toolKind(name)) {
    case "shell": return String(input.description || input.command || name);
    case "edit": return `${name === "Write" ? "Write" : "Edit"} ${basename(input.file_path ?? input.notebook_path)}`;
    case "read": return `Read ${basename(input.file_path)}`;
    case "search": return `${name} ${input.pattern ?? input.path ?? ""}`.trim();
    case "web": return String(input.url ?? input.query ?? name);
    case "subagent": return String(input.description ?? "Subagent");
    case "todo": return "Update plan";
    case "mcp": return name.replace(/^mcp__/, "").replace(/__/g, " › ");
    default: return name;
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c?.type === "text" ? c.text : "")).join("");
  return "";
}

function toResult(name: string, structured: unknown, content: unknown): ToolResult {
  const s = structured as Json | undefined;
  if (s && typeof s === "object") {
    if (typeof s.stdout === "string") return { kind: "shell", stdout: s.stdout, stderr: s.stderr ?? "", interrupted: s.interrupted };
    if (Array.isArray(s.structuredPatch)) {
      return { kind: "edit", filePath: s.filePath, hunks: s.structuredPatch.map((h: Json): DiffHunk => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines })) };
    }
    if (s.type === "create" && typeof s.content === "string") {
      const lines = s.content.replace(/\n$/, "").split("\n").map((l: string) => "+" + l);
      return { kind: "edit", filePath: s.filePath, hunks: [{ oldStart: 0, newStart: 1, lines }] };
    }
    if (s.file && typeof s.file.content === "string") {
      const f = s.file;
      return { kind: "read", filePath: f.filePath, content: f.content, startLine: f.startLine ?? 1, numLines: f.numLines ?? 0, totalLines: f.totalLines ?? 0 };
    }
  }
  return { kind: "text", text: typeof structured === "string" ? structured : textOf(content) || `${name} finished` };
}

function todoItems(input: Json) {
  const todos = Array.isArray(input.todos) ? input.todos : [];
  return todos.map((t: Json) => ({
    text: String(t.content ?? t.activeForm ?? ""),
    status: t.status === "completed" ? "done" as const : t.status === "in_progress" ? "active" as const : "pending" as const,
  }));
}

interface PendingPermission { input: Json; suggestions: unknown[] }

/** The permission mode a saved conversation was last in (it can be changed in Claude's own interface, where the app isn't told). */
export function claudeLastMode(jsonl: string): string | undefined {
  for (let end = jsonl.length; end > 0;) {
    const at = jsonl.lastIndexOf('"permissionMode":"', end - 1);
    if (at < 0) return undefined;
    const start = jsonl.lastIndexOf("\n", at) + 1, stop = jsonl.indexOf("\n", at);
    try {
      const line = JSON.parse(jsonl.slice(start, stop < 0 ? undefined : stop));
      if ((line.type === "permission-mode" || line.type === "user") && !line.isSidechain && typeof line.permissionMode === "string") return line.permissionMode === "manual" ? "default" : line.permissionMode;
    } catch { /* a half-written last line */ }
    end = start;
  }
  return undefined;
}

export class ClaudeMapper {
  private blocks = new Map<string, { type: "text" | "thinking"; text: string; parent?: string }>();
  private currentMessage = new Map<string, string>(); // parent tool id ("" = main) -> message id
  private toolNames = new Map<string, string>();
  private permissions = new Map<string, PendingPermission>();
  private contextUsed = 0;
  private contextWindow: number | undefined;

  private ownCommands: SlashCommand[] = [];
  private terminalCommands: string[] = [];

  /** Commands as the "/" menu shows them; re-sent when Claude reports which are terminal-only. */
  private commandsEvent(): AgentEvent {
    return { kind: "commands", commands: mergeCommands("claude", this.ownCommands, this.terminalCommands) };
  }

  feed(msg: Json): AgentEvent[] {
    const parent: string | undefined = msg.parent_tool_use_id ?? undefined;
    switch (msg.type) {
      case "control_response": return this.initialized(msg.response?.response);
      case "rate_limit_event": return claudeLimits(msg.rate_limit_info);
      case "system": return [...(msg.subtype === "init" && Array.isArray(msg.terminal_slash_commands) ? this.initTerminal(msg.terminal_slash_commands) : []), ...this.system(msg)];
      case "stream_event": return this.stream(msg.event, parent);
      case "assistant": return this.assistant(msg, parent);
      case "user": return this.user(msg);
      case "control_request": return this.controlRequest(msg);
      case "result": return this.result(msg);
      default: return [];
    }
  }

  /** The reply to our initialize request lists every command and model the session offers. */
  private initialized(r: Json | undefined): AgentEvent[] {
    if (!r || !Array.isArray(r.commands)) return [];
    this.ownCommands = r.commands.map((c: Json): SlashCommand => ({
      name: c.name, description: c.description ?? "", hint: c.argumentHint || undefined,
      run: c.name === "model" ? "model" : c.name === "effort" ? "effort" : "send",
    }));
    const models: ModelOption[] = nameDefault((r.models ?? []).map((m: Json) => ({
      id: m.value, label: m.displayName ?? m.value, description: m.description, efforts: m.supportsEffort ? m.supportedEffortLevels : undefined, fullName: m.resolvedModel,
    })));
    const a = r.account ?? {};
    const account: AgentEvent[] = a.subscriptionType || a.apiProvider
      ? [{ kind: "limits", limits: { agent: "claude", plan: a.subscriptionType, endpoint: a.apiProvider && a.apiProvider !== "firstParty" ? a.apiProvider : undefined } }]
      : [];
    const mode: AgentEvent[] = typeof r.current_permission_mode === "string" ? [{ kind: "mode", mode: r.current_permission_mode }] : [];
    return [this.commandsEvent(), { kind: "models", models }, ...account, ...mode];
  }

  private initTerminal(names: string[]): AgentEvent[] {
    this.terminalCommands = names;
    return this.ownCommands.length ? [this.commandsEvent()] : [];
  }

  private system(msg: Json): AgentEvent[] {
    if (msg.subtype === "init") {
      // apiKeySource "none" means the session runs on a signed-in subscription, not an API key.
      const keySource: string | undefined = msg.apiKeySource;
      const billing = !keySource || keySource === "none" ? "subscription" : "api_key";
      return [
        { kind: "session.started", agent: "claude", sessionId: msg.session_id, model: msg.model, cwd: msg.cwd },
        { kind: "limits", limits: { agent: "claude", billing, keySource: billing === "api_key" ? keySource : undefined } },
        ...(typeof msg.permissionMode === "string" ? [{ kind: "mode" as const, mode: msg.permissionMode }] : []),
      ];
    }
    // Status updates carry the permission mode when it changes (e.g. after leaving plan mode).
    if (msg.subtype === "status" && typeof msg.permissionMode === "string") return [{ kind: "mode", mode: msg.permissionMode }];
    if (msg.subtype === "hook_started") return [{ kind: "hook", name: msg.hook_name ?? msg.hook_event, phase: "started" }];
    if (msg.subtype === "hook_response") {
      return [{ kind: "hook", name: msg.hook_name ?? msg.hook_event, phase: "finished", ok: msg.outcome ? msg.outcome === "success" : msg.exit_code ? msg.exit_code === 0 : undefined }];
    }
    return [];
  }

  private stream(ev: Json, parent?: string): AgentEvent[] {
    const scope = parent ?? "";
    switch (ev.type) {
      case "message_start": {
        this.currentMessage.set(scope, ev.message.id);
        const u = ev.message.usage;
        if (u && !parent) this.contextUsed = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        return [];
      }
      case "content_block_start": {
        const type = ev.content_block?.type;
        if (type !== "text" && type !== "thinking") return [];
        this.blocks.set(this.blockId(scope, ev.index), { type, text: "", parent });
        return [];
      }
      case "content_block_delta": {
        const id = this.blockId(scope, ev.index);
        const block = this.blocks.get(id);
        const d = ev.delta;
        if (!block) return [];
        const chunk = d.type === "text_delta" ? d.text : d.type === "thinking_delta" ? d.thinking : "";
        if (!chunk) return [];
        block.text += chunk;
        return [{ kind: block.type === "text" ? "message.delta" : "thinking.delta", id, text: chunk, parentToolId: parent }];
      }
      case "content_block_stop": {
        const id = this.blockId(scope, ev.index);
        const block = this.blocks.get(id);
        if (!block) return [];
        this.blocks.delete(id);
        return [{ kind: block.type === "text" ? "message.done" : "thinking.done", id, text: block.text, parentToolId: parent }];
      }
      default: return [];
    }
  }

  private blockId(scope: string, index: number) {
    return `${this.currentMessage.get(scope) ?? "msg"}:${index}`;
  }

  private assistant(msg: Json, parent?: string): AgentEvent[] {
    const out: AgentEvent[] = [];
    for (const b of msg.message?.content ?? []) {
      if (b.type !== "tool_use") continue;
      this.toolNames.set(b.id, b.name);
      out.push({ kind: "tool.started", id: b.id, tool: toolKind(b.name), name: b.name, title: toolTitle(b.name, b.input ?? {}), input: b.input ?? {}, parentToolId: parent });
      if (b.name === "TodoWrite") out.push({ kind: "plan.updated", items: todoItems(b.input ?? {}) });
    }
    return out;
  }

  private user(msg: Json): AgentEvent[] {
    const content = msg.message?.content;
    if (!Array.isArray(content)) return [];
    return content
      .filter((b: Json) => b.type === "tool_result")
      .map((b: Json): AgentEvent => {
        const name = this.toolNames.get(b.tool_use_id) ?? "tool";
        const ok = !b.is_error;
        const result = ok ? toResult(name, msg.tool_use_result, b.content) : { kind: "text" as const, text: textOf(b.content) || String(msg.tool_use_result ?? "Failed") };
        return { kind: "tool.finished", id: b.tool_use_id, ok, result };
      });
  }

  private controlRequest(msg: Json): AgentEvent[] {
    const req = msg.request ?? {};
    if (req.subtype !== "can_use_tool") return [];
    const input = req.input ?? {};
    const suggestions = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : [];
    if (req.tool_name === "AskUserQuestion" && Array.isArray(input.questions) && input.questions.length) {
      this.questions.set(msg.request_id, { input, toolId: req.tool_use_id, answers: {}, at: 0 });
      return [this.ask(msg.request_id)];
    }
    this.permissions.set(msg.request_id, { input, suggestions });
    const options: PermissionOption[] = [{ id: "allow", label: "Allow once" }];
    if (suggestions.length) options.push({ id: "allow_always", label: "Always allow" });
    options.push({ id: "deny", label: "Deny" });
    return [{
      kind: "permission.request", id: msg.request_id, toolId: req.tool_use_id, tool: toolKind(req.tool_name),
      name: req.tool_name, title: toolTitle(req.tool_name, input), reason: req.decision_reason, input, options,
    }];
  }

  /** Claude can ask up to four things at once. They're put to the user one after the other, and answered together. */
  private questions = new Map<string, { input: Json; toolId?: string; answers: Record<string, string>; at: number }>();
  private ask(requestId: string): AgentEvent {
    const { input, toolId, at } = this.questions.get(requestId)!, q: Json = input.questions[at] ?? {}, many = input.questions.length;
    const options = (Array.isArray(q.options) ? q.options : []).map((o: Json) => ({ id: `choice:=${String(o.label)}` as const, label: String(o.label), about: o.description ? String(o.description) : undefined }));
    return { kind: "permission.request", id: `${requestId}#${at}`, toolId, tool: "other", name: "Claude", title: String(q.question ?? "Question"),
      reason: many > 1 ? `Question ${at + 1} of ${many}` : undefined, input: {}, options: [...options, { id: "deny", label: "Skip" }], question: true, open: q.multiSelect ? "several" : "words" };
  }
  /** What to do with an answer to one of Claude's questions; undefined when it isn't one. */
  answer(permissionId: string, decision: PermissionOption["id"]): { reply?: Json; events: AgentEvent[] } | undefined {
    const [, requestId, at] = /^(.*)#(\d+)$/.exec(permissionId) ?? [], q = requestId === undefined ? undefined : this.questions.get(requestId);
    if (!q || requestId === undefined || q.at !== Number(at)) return undefined;
    const reply = (response: Json) => { this.questions.delete(requestId); return { type: "control_response", response: { subtype: "success", request_id: requestId, response } }; };
    const events: AgentEvent[] = [{ kind: "permission.resolved", id: permissionId, decision }];
    if (!decision.startsWith("choice:=")) return { events, reply: reply({ behavior: "deny", message: "The user skipped the question. Go on with your best judgement, or ask in the chat if you can't." }) };
    q.answers[String(q.input.questions[q.at].question)] = decision.slice("choice:=".length);
    if (++q.at < q.input.questions.length) return { events: [...events, this.ask(requestId)] };
    return { events, reply: reply({ behavior: "allow", updatedInput: { ...q.input, answers: q.answers } }) };
  }

  /** Build the stdin message that answers a permission request. */
  permissionResponse(requestId: string, decision: PermissionOption["id"]): Json {
    const pending = this.permissions.get(requestId);
    this.permissions.delete(requestId);
    const response = decision === "deny"
      ? { behavior: "deny", message: "The user denied this action." }
      : { behavior: "allow", updatedInput: pending?.input ?? {}, ...(decision === "allow_always" ? { updatedPermissions: pending?.suggestions ?? [] } : {}) };
    return { type: "control_response", response: { subtype: "success", request_id: requestId, response } };
  }

  private result(msg: Json): AgentEvent[] {
    const model = msg.modelUsage ? (Object.values(msg.modelUsage)[0] as Json | undefined) : undefined;
    if (model?.contextWindow) this.contextWindow = model.contextWindow;
    const u = msg.usage ?? {};
    return [
      {
        kind: "usage", costUsd: msg.total_cost_usd,
        inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        outputTokens: u.output_tokens ?? 0, contextWindow: this.contextWindow, contextUsed: this.contextUsed || undefined,
      },
      { kind: "turn.done", ok: msg.subtype === "success" && !msg.is_error, durationMs: msg.duration_ms, error: msg.is_error ? String(msg.result ?? msg.subtype) : undefined },
    ];
  }
}

/** Claude's rate_limit_event carries both plan windows as fractions used. */
export function claudeLimits(info: Json | undefined): AgentEvent[] {
  const w = info?.unifiedWindows;
  if (!w) return [];
  const windows = [["five_hour", "5-hour"], ["seven_day", "Weekly"]]
    .filter(([key]) => w[key!])
    .map(([key, label]) => ({ label: label!, usedPct: Math.round((w[key!].utilization ?? 0) * 100), resetsAt: w[key!].resetsAt }));
  return windows.length ? [{ kind: "limits", limits: { agent: "claude", windows } }] : [];
}

/** Claude's get_usage reply: plan windows as percentages used, with ISO reset times. */
export function claudeUsageLimits(r: Json | undefined): AgentEvent[] {
  const rl = r?.rate_limits;
  if (!rl) return [];
  const toSec = (iso: unknown) => (typeof iso === "string" && !Number.isNaN(Date.parse(iso)) ? Math.round(Date.parse(iso) / 1000) : undefined);
  const windows = [["five_hour", "5-hour"], ["seven_day", "Weekly"]]
    .filter(([key]) => rl[key!] && typeof rl[key!].utilization === "number")
    .map(([key, label]) => ({ label: label!, usedPct: Math.round(rl[key!].utilization), resetsAt: toSec(rl[key!].resets_at) }));
  return windows.length ? [{ kind: "limits", limits: { agent: "claude", windows } }] : [];
}

/** The current model from a get_status reply (its "Model" row), so the chip is right before the first message. */
export function claudeStatusModel(r: Json | undefined): string | undefined {
  for (const sec of Array.isArray(r?.sections) ? r!.sections : []) {
    const row = (sec.rows ?? []).find((x: Json) => x.label === "Model");
    if (row && typeof row.value === "string") return row.value.split(/\s/)[0];
  }
  return undefined;
}

/** Claude's get_settings reply: the effort it works with, chosen or its own default. "" when the model has no levels. */
export function claudeEffort(r: Json | undefined, models: ModelOption[]): string | undefined {
  if (!r?.applied) return undefined;
  const { model, effort } = r.applied;
  if (typeof effort !== "string") return "";
  const known = modelInUse(models, model);
  return known && !known.efforts?.length ? "" : effort;
}

/** Rebuilds a conversation from Claude's saved session file (~/.claude/projects/<folder>/<id>.jsonl),
 *  so the Chat view shows everything, including turns taken in the Terminal view. */
export function claudeHistory(jsonl: string): AgentEvent[] {
  const mapper = new ClaudeMapper();
  const out: AgentEvent[] = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let e: Json;
    try { e = JSON.parse(line); } catch { continue; }
    if ((e.type !== "user" && e.type !== "assistant") || e.isSidechain || e.isMeta) continue;
    const content = e.message?.content;
    if (e.type === "user") {
      if (typeof content === "string") {
        if (content.startsWith("<local-command") || content.startsWith("<system-reminder>")) continue;
        // Slash commands are saved wrapped in tags; show them as typed.
        const cmd = /<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([^<]*)<\/command-args>)?/.exec(content);
        out.push({ kind: "user.message", id: e.uuid, text: cmd ? `${cmd[1]}${cmd[2] ? " " + cmd[2] : ""}`.trim() : content });
      } else if (Array.isArray(content)) {
        const text = content.filter((b: Json) => b.type === "text").map((b: Json) => b.text).join("\n");
        const images = withImages(content.filter((b: Json) => b.type === "image").map((b: Json) => imageUrl(b.source?.media_type, b.source?.data)));
        if ((text || images.images) && !content.some((b: Json) => b.type === "tool_result")) out.push({ kind: "user.message", id: e.uuid, text, ...images });
        out.push(...mapper.feed({ type: "user", message: e.message, tool_use_result: e.toolUseResult }));
      }
      continue;
    }
    for (const [i, b] of (Array.isArray(content) ? content : []).entries()) {
      const id = `${e.message?.id ?? e.uuid}:${e.uuid}:${i}`;
      if (b.type === "text" && b.text) out.push({ kind: "message.done", id, text: b.text });
      else if (b.type === "thinking" && b.thinking) out.push({ kind: "thinking.done", id, text: b.thinking });
      else if (b.type === "tool_use") out.push(...mapper.feed({ type: "assistant", message: { content: [b] } }));
    }
  }
  return out;
}

export const userMessage = (text: string, images?: string[]) => ({ type: "user", message: { role: "user", content: images?.length
  ? [...images.map((i) => readImage(i)!).map(({ mime, data }) => ({ type: "image", source: { type: "base64", media_type: mime, data } })), ...(text ? [{ type: "text", text }] : [])]
  : text } });
export const controlRequest = (requestId: string, subtype: string, payload: Record<string, unknown> = {}) => ({ type: "control_request", request_id: requestId, request: { ...payload, subtype } });
