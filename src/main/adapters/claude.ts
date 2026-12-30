// Drives a live `claude` process in two-way stream-json mode (docs/PROTOCOLS.md).

import { agentEnv, program } from "../env";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AgentEvent, PermissionOption } from "@shared/events";
import type { ModelOption } from "@shared/commands";
import { withImages } from "@shared/images";
import { ClaudeMapper, claudeEffort, claudeStatusModel, claudeUsageLimits, controlRequest, userMessage } from "./claude-mapper";
import type { ZooLink } from "../together/core";
import { AgentProcess, readJsonLines } from "./process";

export interface AgentSession {
  send(text: string, images?: string[]): void;
  /** Runs a command the agent handles itself (Claude and Grok take it as a message; Codex maps it to a method). */
  slash(name: string, args: string): void;
  /** Agents that can change model between turns without a restart implement this. */
  setModel?(model?: string, effort?: string): void;
  /** Asks the agent for data a panel shows, or changes a setting a panel controls (Claude only). */
  query?(subtype: string, payload?: Record<string, unknown>): Promise<unknown>;
  respond(permissionId: string, decision: PermissionOption["id"]): void;
  interrupt(): void;
  close(): void;
}

export const CLAUDE_ARGS = [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
  "--include-partial-messages", "--permission-prompts", "host", "--permission-prompt-tool", "stdio",
];

/** Gives Claude Agent Zoo's own tools. They need no approval from Claude: the app asks the user itself where that matters. */
export const claudeZooArgs = (zoo: ZooLink) => ["--mcp-config", zoo.configFile, "--allowedTools", "mcp__agent-zoo"];

/** Plan limits from a short-lived Claude process when no session is open. Sends no message. */
export function claudeUsageOnce(cwd: string, bin = "claude"): Promise<Record<string, any> | undefined> {
  return new Promise((resolve) => {
    const proc = spawn(...program(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]), { windowsHide: true, cwd, env: agentEnv(), stdio: ["pipe", "pipe", "ignore"] });
    const done = (r?: Record<string, any>) => { clearTimeout(timer); resolve(r); proc.stdin.end(); setTimeout(() => proc.kill("SIGTERM"), 300).unref(); };
    const timer = setTimeout(() => done(), 20_000);
    proc.on("error", () => done());
    proc.stdin.on("error", () => done());
    readJsonLines(proc.stdout, (m) => { if (m.type === "control_response" && m.response?.request_id === "usage") done(m.response.response); });
    proc.stdin.write(JSON.stringify(controlRequest("usage", "get_usage")) + "\n");
  });
}

export class ClaudeSession implements AgentSession {
  private proc: AgentProcess;
  private mapper = new ClaudeMapper();
  private ownTools: boolean;
  private inTurn = false;
  private models: ModelOption[] = [];
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  /** `sessionId` is chosen by the app so the Terminal view can always resume the same conversation. */
  constructor(cwd: string, private emit: (e: AgentEvent) => void, opts: { sessionId: string; resume: boolean; forkFrom?: string; model?: string; effort?: string; permissionMode?: string; zoo?: ZooLink }, bin = "claude") {
    // forkFrom: start as a copy of that conversation, under this session's own id.
    const idArgs = opts.resume ? ["--resume", opts.sessionId]
      : opts.forkFrom ? ["--resume", opts.forkFrom, "--fork-session", "--session-id", opts.sessionId]
      : ["--session-id", opts.sessionId];
    const modelArgs = [
      ...(opts.model ? ["--model", opts.model] : []), ...(opts.effort ? ["--effort", opts.effort] : []),
      ...(opts.permissionMode ? ["--permission-mode", opts.permissionMode] : []),
      ...(opts.zoo ? claudeZooArgs(opts.zoo) : []),
    ];
    this.ownTools = Boolean(opts.zoo);
    this.proc = new AgentProcess("Claude Code", bin, [...CLAUDE_ARGS, ...idArgs, ...modelArgs], cwd, { message: (msg) => this.onMessage(msg), exit: (code, error) => {
      if (error) this.emit({ kind: "error", message: error });
      this.emit({ kind: "exited", code });
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error("Claude Code has stopped.")); }
      this.pending.clear();
    } });

    this.write(controlRequest(`init-${randomUUID()}`, "initialize"));
    // Plan limits straight away, rather than after the first reply. Costs no tokens.
    this.query("get_usage").then((r) => claudeUsageLimits(r as Record<string, any>).forEach(this.emit)).catch(() => {});
    this.query("get_status").then((r) => {
      const model = claudeStatusModel(r as Record<string, any>);
      if (model) this.emit({ kind: "models", models: [], current: model });
    }).catch(() => {});
    // Claude never mentions its effort level by itself.
    this.query("get_settings").then((r) => {
      const effort = claudeEffort(r as Record<string, any>, this.models);
      if (effort !== undefined) this.emit({ kind: "models", models: [], effort });
    }).catch(() => {});
  }

  private onMessage(msg: Record<string, unknown>) {
    // Replies to panel requests go back to whoever asked, not into the transcript.
    const r = msg.type === "control_response" ? (msg.response as Record<string, any> | undefined) : undefined;
    const waiting = r && this.pending.get(r.request_id);
    if (r && waiting) {
      this.pending.delete(r.request_id);
      clearTimeout(waiting.timer);
      if (r.subtype === "error") waiting.reject(new Error(String(r.error ?? "Claude Code couldn't do that.")));
      else waiting.resolve(r.response ?? {});
      return;
    }
    for (const e of this.mapper.feed(msg)) {
      if (e.kind === "models" && e.models.length) this.models = e.models;
      // In plan mode Claude asks even for allowed tools, so a read-only helper couldn't hand in its report.
      if (this.ownTools && e.kind === "permission.request" && e.name.startsWith("mcp__agent-zoo__")) this.write(this.mapper.permissionResponse(e.id, "allow"));
      else { this.selfStarted(e); this.emit(e); }
    }
  }

  /**
   * Claude carries on by itself when a background command finishes. That is a turn like any other: it can
   * be stopped, and messages wait for it. Subagents working in the background don't count (parentToolId).
   */
  private selfStarted(e: AgentEvent) {
    if (e.kind === "turn.done") this.inTurn = false;
    else if (!this.inTurn && ["message.delta", "message.done", "thinking.delta", "tool.started"].includes(e.kind) && !("parentToolId" in e && e.parentToolId)) {
      this.inTurn = true;
      this.emit({ kind: "turn.started" });
    }
  }

  query(subtype: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    const id = `${subtype}-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      if (!this.proc.alive) { reject(new Error("Claude Code has stopped.")); return; }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("Claude Code didn't answer in time. Try again.")); }, 20000);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.write(controlRequest(id, subtype, payload));
    });
  }

  private write(obj: unknown) { this.proc.write(obj); }

  send(text: string, images?: string[]) {
    this.emit({ kind: "user.message", id: randomUUID(), text, ...withImages(images) });
    this.inTurn = true;
    this.emit({ kind: "turn.started" });
    this.write(userMessage(text, images));
  }

  slash(name: string, args: string) { this.send(`/${name}${args ? " " + args : ""}`); }

  respond(permissionId: string, decision: PermissionOption["id"]) {
    const own = this.mapper.answer(permissionId, decision);
    if (own) { if (own.reply) this.write(own.reply); own.events.forEach((e) => this.emit(e)); return; }
    this.write(this.mapper.permissionResponse(permissionId, decision));
    this.emit({ kind: "permission.resolved", id: permissionId, decision });
  }

  interrupt() {
    this.write(controlRequest(`int-${randomUUID()}`, "interrupt"));
  }

  close() {
    this.proc.close();
  }
}
