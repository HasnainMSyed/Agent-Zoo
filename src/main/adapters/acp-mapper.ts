// What every ACP agent's stream has in common, translated to AgentEvents. Each agent's own file
// (grok-mapper, gemini-mapper) adds its tool shapes, models and extras.

import type { AgentEvent, AgentId, ArtifactInfo, DiffHunk, PermissionOption, ToolKind, ToolResult } from "@shared/events";
import { mergeCommands, type SlashCommand } from "@shared/commands";
import { imageUrl, withImages } from "@shared/images";

export type Json = Record<string, any>;

const basename = (p: unknown) => (typeof p === "string" ? p.split(/[\\/]/).pop() || p : "");
const pathOf = (input: Json) => input.file_path ?? input.path ?? input.target_file;

export function toolKind(kind: string | undefined, name = ""): ToolKind {
  switch (kind) {
    case "execute": return "shell";
    case "edit": case "delete": case "move": return "edit";
    case "read": return "read";
    case "search": return "search";
    case "fetch": return "web";
  }
  if (name.includes("agent")) return "subagent";
  if (name.includes("todo") || name.includes("plan")) return "todo";
  return "other";
}

/** Text parts of an ACP content list. */
export const textContent = (content: unknown): string =>
  Array.isArray(content) ? content.filter((c) => c?.type === "content" && c.content?.type === "text").map((c) => c.content.text).join("") : "";

export interface Tool { kind: ToolKind; name: string; input: Json; label?: string; fallback?: string; diff?: DiffHunk[]; path?: string; shown: number; artifact?: ArtifactInfo }

function toolTitle(t: Tool): string {
  switch (t.kind) {
    case "shell": return String(t.input.description || t.input.command || t.fallback || t.name);
    case "edit": return pathOf(t.input) ? `Edit ${basename(pathOf(t.input))}` : t.fallback ?? "Edit";
    case "read": return pathOf(t.input) ? `Read ${basename(pathOf(t.input))}` : t.fallback ?? "Read";
    case "search": return `Search ${t.input.pattern ?? t.input.query ?? t.fallback ?? ""}`.trim();
    case "web": return String(t.input.url ?? t.input.query ?? t.fallback ?? t.name);
    default: return t.fallback ?? t.name.replace(/_/g, " ");
  }
}

export abstract class AcpMapperBase {
  protected tools = new Map<string, Tool>();
  private segment: { id: string; type: "text" | "thinking" | "user"; text: string; images?: string[] } | undefined;
  private seq = 0;
  private pending = new Map<string, { rpcId: number | string; options: Map<string, string> }>();
  protected contextWindow: number | undefined;
  protected contextUsed: number | undefined;
  private started = false;
  private turnOpen = false;
  model: string | undefined;
  sessionId: string | undefined;
  /** JSON-RPC request ids the session should reject; drained by the session after each feed. */
  unsupported: (number | string)[] = [];

  constructor(private agent: AgentId, private agentName: string, public cwd: string) {}

  /** Reads a tool call into the app's own shape (input keys: command, description, file_path, …). */
  protected abstract readTool(u: Json): Tool;
  protected abstract diffs(content: unknown): DiffHunk[];
  /** An agent's own notifications and session updates. */
  protected abstract extra(method: string, params: Json): AgentEvent[];
  /** Tidies a finished tool's text before it's shown. */
  protected shellText(text: string) { return text; }
  protected readResult(text: string): { content: string; startLine?: number; totalLines?: number } { return { content: text }; }

  /** Call when a prompt is sent, so the turn-end bookkeeping is armed. */
  beginTurn() { this.turnOpen = true; }

  feed(msg: Json): AgentEvent[] {
    if (msg.id !== undefined && msg.method) return this.request(msg);
    const p: Json = msg.params ?? {};
    this.sessionId ??= p.sessionId;
    return msg.method === "session/update" ? this.update(p.update ?? {}, p) : this.extra(String(msg.method), p);
  }

  /** Emits session.started once both the id and the model are known. */
  protected start(model: string | undefined): AgentEvent[] {
    if (model) this.model = model;
    if (this.started || !this.sessionId || !this.model) return [];
    this.started = true;
    return [{ kind: "session.started", agent: this.agent, sessionId: this.sessionId, model: this.model, cwd: this.cwd }];
  }

  /** Ends the current text, thinking or replayed user run so the next chunk starts a new block. */
  flush(): AgentEvent[] {
    const s = this.segment;
    this.segment = undefined;
    if (!s) return [];
    if (s.type === "user") return [{ kind: "user.message", id: s.id, text: s.text, ...withImages(s.images) }];
    return [{ kind: s.type === "text" ? "message.done" : "thinking.done", id: s.id, text: s.text }];
  }

  private chunk(type: "text" | "thinking" | "user", content: Json | undefined): AgentEvent[] {
    const image = type === "user" && content?.type === "image" ? imageUrl(content.mimeType, content.data) : undefined;
    if (content?.type !== "text" && !image) return [];
    const out: AgentEvent[] = [];
    if (this.segment && this.segment.type !== type) out.push(...this.flush());
    if (!this.segment) this.segment = { id: `${this.agent}-${type}-${++this.seq}`, type, text: "" };
    if (image) { (this.segment.images ??= []).push(image); return out; }
    this.segment.text += content!.text;
    // A replayed user message is only drawn once complete.
    if (type !== "user") out.push({ kind: type === "text" ? "message.delta" : "thinking.delta", id: this.segment.id, text: content!.text });
    return out;
  }

  private update(u: Json, params: Json): AgentEvent[] {
    switch (u.sessionUpdate) {
      case "agent_message_chunk": return this.chunk("text", u.content);
      case "agent_thought_chunk": return this.chunk("thinking", u.content);
      case "user_message_chunk": return this.chunk("user", u.content);
      case "tool_call": {
        const tool = this.readTool(u);
        this.tools.set(u.toolCallId, tool);
        const started: AgentEvent = { kind: "tool.started", id: u.toolCallId, tool: tool.kind, name: tool.label ?? tool.name, title: toolTitle(tool), input: tool.input, ...(tool.artifact ? { artifact: tool.artifact } : {}) };
        // In a replayed conversation the call arrives already finished, with no update after it.
        return [...this.flush(), started, ...this.toolUpdate(u)];
      }
      case "tool_call_update": return this.toolUpdate(u);
      case "plan":
        return [{ kind: "plan.updated", items: (u.entries ?? []).map((e: Json) => ({ text: String(e.content ?? ""), status: e.status === "completed" ? "done" : e.status === "in_progress" ? "active" : "pending" })) }];
      case "available_commands_update": {
        const own: SlashCommand[] = (u.availableCommands ?? []).map((c: Json) => ({ name: c.name, description: c.description ?? "", hint: c.input?.hint, run: "send" as const }));
        return [{ kind: "commands", commands: mergeCommands(this.agent, own) }];
      }
      default: return this.extra("session/update", params);
    }
  }

  private toolUpdate(u: Json): AgentEvent[] {
    const id = u.toolCallId;
    const tool = this.tools.get(id);
    if (!tool) return [];
    if (u.rawInput && !Object.keys(tool.input).length) {
      const parsed = this.readTool(u);
      tool.input = parsed.input;
      if (parsed.artifact && !tool.artifact) tool.artifact = parsed.artifact;
    }
    if (u.locations?.[0]?.path) tool.path = u.locations[0].path;
    const diff = this.diffs(u.content);
    if (diff.length) tool.diff = diff;

    if (u.status === "in_progress" && tool.kind === "shell") {
      const text = this.shellText(textContent(u.content));
      if (text.length <= tool.shown) return [];
      const chunk = text.slice(tool.shown);
      tool.shown = text.length;
      return [{ kind: "tool.output", id, chunk }];
    }
    if (u.status !== "completed" && u.status !== "failed" && u.status !== "cancelled") return [];
    this.tools.delete(id);

    const raw: Json = u.rawOutput && typeof u.rawOutput === "object" ? u.rawOutput : {};
    const text = textContent(u.content) || (typeof u.rawOutput === "string" ? u.rawOutput : "");
    let ok = u.status === "completed";
    let result: ToolResult;
    if (raw.type === "Bash" || tool.kind === "shell") {
      if (typeof raw.exit_code === "number" && raw.exit_code !== 0) ok = false;
      const shown = this.shellText(text);
      result = { kind: "shell", stdout: ok ? shown.replace(/\n$/, "") : "", stderr: ok ? "" : shown || (typeof raw.exit_code === "number" ? `Exited with code ${raw.exit_code}` : "Didn't finish") };
    } else if (tool.diff?.length && ok) {
      result = { kind: "edit", filePath: String(tool.path ?? pathOf(tool.input) ?? ""), hunks: tool.diff };
    } else if (tool.kind === "read" && ok) {
      const read = this.readResult(text);
      const content = read.content.replace(/\n$/, "");
      const numLines = content ? content.split("\n").length : 0;
      result = { kind: "read", filePath: String(tool.path ?? pathOf(tool.input) ?? ""), content, startLine: read.startLine ?? 1, numLines, totalLines: read.totalLines ?? numLines };
    } else {
      result = { kind: "text", text: text || (ok ? "Done" : u.status === "cancelled" ? "Cancelled" : "Failed") };
    }
    return [{ kind: "tool.finished", id, ok, result, ...(tool.artifact ? { artifact: tool.artifact } : {}) }];
  }

  /** Closes the turn once, however many times the agent says it ended. */
  endTurn(stopReason: string | undefined, _usage?: Json): AgentEvent[] {
    if (!this.turnOpen) return [];
    this.turnOpen = false;
    const ok = stopReason === "end_turn" || stopReason === "max_tokens";
    const error = ok ? undefined : stopReason === "cancelled" ? "Stopped" : stopReason ?? `${this.agentName} stopped`;
    return [...this.flush(), { kind: "turn.done", ok, error }];
  }

  private request(msg: Json): AgentEvent[] {
    const p: Json = msg.params ?? {};
    if (msg.method !== "session/request_permission") {
      this.unsupported.push(msg.id);
      return [{ kind: "error", message: `${this.agentName} asked for "${msg.method}", which this app doesn't support yet, so it was declined.` }];
    }
    const tc: Json = p.toolCall ?? {};
    const tool = this.tools.get(tc.toolCallId) ?? this.readTool(tc);
    const input: Json = tc.rawInput ? this.readTool(tc).input : tool.input;
    const diff = this.diffs(tc.content);
    // Agents also use this request to ask the user something; then every option is an answer to pick.
    const question = String(tc.toolCallId ?? "").startsWith("interaction_");
    const map = new Map<string, string>();
    const options: PermissionOption[] = [];
    let deny: PermissionOption | undefined;
    for (const o of (p.options ?? []) as Json[]) {
      const id: PermissionOption["id"] | undefined = question ? undefined
        : o.kind === "allow_once" && !map.has("allow") ? "allow"
        : o.kind === "allow_always" && !map.has("allow_always") ? "allow_always"
        : o.kind === "reject_once" && !map.has("deny") ? "deny" : undefined;
      if (id === "allow") options.unshift({ id, label: "Allow once" });
      else if (id === "allow_always") options.push({ id, label: /session/i.test(o.name ?? "") ? "Allow for this session" : "Always allow" });
      else if (id === "deny") deny = { id, label: "Deny" };
      else if (question || o.kind === "allow_once") options.push({ id: `choice:${o.optionId}`, label: String(o.name ?? o.optionId) });
      else continue;
      map.set(id ?? `choice:${o.optionId}`, o.optionId);
    }
    if (deny) options.push(deny);
    const permId = `${this.agent}-${msg.id}`;
    this.pending.set(permId, { rpcId: msg.id, options: map });
    return [...this.flush(), {
      kind: "permission.request", id: permId, toolId: tc.toolCallId, tool: tool.kind, name: this.agentName,
      title: question ? String(tc.title ?? "Question") : tool.kind === "shell" ? String(input.command ?? tc.title ?? "") : toolTitle({ ...tool, input }),
      input, options, diff: diff.length ? diff : tool.diff, question: question || undefined,
      reason: question ? textContent(tc.content) || undefined : undefined,
    }];
  }

  /** The reply to send for an answered request. A decision with no matching option cancels it. */
  permissionResponse(permId: string, decision: PermissionOption["id"] | "cancel"): Json | undefined {
    const pending = this.pending.get(permId);
    if (!pending) return undefined;
    this.pending.delete(permId);
    const optionId = pending.options.get(decision);
    return { jsonrpc: "2.0", id: pending.rpcId, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } };
  }
}
