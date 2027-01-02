// Drives a live `codex app-server` over JSON-RPC on stdio (docs/PROTOCOLS.md).

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { AgentEvent, PermissionOption } from "@shared/events";
import type { AgentSession } from "./claude";
import type { ZooLink } from "../together/core";
import { RpcProcess, STARTUP_MS } from "./process";
import { CODEX_ACCESS, CodexMapper, codexAccessFromConfig, codexLimits, codexMcpPanel, codexStatusSections } from "./codex-mapper";
import { mergeCommands, type ModelOption } from "@shared/commands";
import { withImages } from "@shared/images";

type Json = Record<string, any>;

const TOKEN_ENV = "AGENT_ZOO_TOKEN";
/** Gives Codex Agent Zoo's own tools. The token goes through the environment, never the command line. */
const codexZooArgs = (zoo: ZooLink) => ["-c", `mcp_servers.agent-zoo.url="${zoo.url}"`, "-c", `mcp_servers.agent-zoo.bearer_token_env_var="${TOKEN_ENV}"`,
  "-c", "mcp_servers.agent-zoo.tool_timeout_sec=600", "-c", `mcp_servers.agent-zoo.default_tools_approval_mode="approve"`];

export class CodexSession implements AgentSession {
  private proc: RpcProcess;
  private mapper = new CodexMapper();
  private ready: Promise<string>;
  private opened = false;
  private turn: "none" | "starting" | "sent" = "none";
  private stopping = false;
  private model: string | undefined;
  private effort: string | undefined;
  private access = "auto";            // the access preset in force (see CODEX_ACCESS)
  private accessChanged = false;      // only override Codex's own config once the user picks a preset

  /** `resume`: a thread id to continue, "latest" for the newest thread in this folder, or nothing for a new thread. */
  /** `fork`: a thread to copy; the session continues in the copy (thread/fork). */
  constructor(private cwd: string, private emit: (e: AgentEvent) => void, private resume?: string, bin = "codex", private fork?: string, zoo?: ZooLink) {
    this.proc = new RpcProcess("Codex", bin, ["app-server", ...(zoo ? codexZooArgs(zoo) : [])], cwd, false, {
      message: (msg) => this.onMessage(msg),
      exit: (code, error) => {
        if (error) this.emit({ kind: "error", message: error });
        this.emit({ kind: "exited", code });
      },
    }, zoo ? { [TOKEN_ENV]: zoo.token } : undefined);
    this.ready = this.handshake();
    this.ready.then(() => { this.opened = true; }, (err: Error) => {
      // Half-open is worse than closed: stop it, so the next message starts it afresh.
      if (!this.proc.proc.alive || this.proc.proc.closing) return;
      this.emit({ kind: "error", message: `Codex didn't start a session: ${err.message}` });
      this.proc.close();
    });
  }

  private onMessage(msg: Json) {
    for (const e of this.mapper.feed(msg)) {
      if (e.kind === "turn.done") { this.turn = "none"; this.stopping = false; }
      this.emit(e);
    }
    for (const id of this.mapper.unsupported.splice(0)) this.proc.write({ id, error: { code: -32601, message: "Not supported by this client" } });
    if (this.stopping && this.mapper.turnId) this.interrupt(); // Stop was pressed before the turn had an id
  }

  private rpc(method: string, params: Json, timeoutMs?: number): Promise<Json> { return this.proc.call(method, params, timeoutMs); }

  private async handshake(): Promise<string> {
    await this.rpc("initialize", { clientInfo: { name: "agent-zoo", title: "Agent Zoo", version: "0.3.0" }, capabilities: null }, STARTUP_MS);
    this.proc.write({ method: "initialized" });
    // The configured model can be one the account can't use, so start on the server's default.
    const models = await this.rpc("model/list", {}, STARTUP_MS);
    const list: Json[] = models.data ?? models.models ?? [];
    const visible = list.filter((m) => !m.hidden);
    const def = list.find((m) => m.isDefault);
    const model = this.model ?? def?.id ?? list[0]?.id;
    this.model = model;
    this.mapper.model = model;
    this.effort ??= def?.defaultReasoningEffort;
    const options: ModelOption[] = visible.map((m) => ({
      id: m.id, label: m.displayName ?? m.id, description: m.description,
      efforts: (m.supportedReasoningEfforts ?? []).map((e: Json) => e.reasoningEffort), ...(m === def && { isDefault: true }),
    }));
    this.emit({ kind: "models", models: options, current: model, effort: this.effort });
    // The access level Codex starts with comes from its config (sandbox_mode).
    this.rpc("config/read", { cwd: this.cwd }).then((r) => {
      if (this.accessChanged) return;
      this.access = codexAccessFromConfig(r.config);
      this.emit({ kind: "mode", mode: this.access });
    }).catch(() => {});
    this.emit({ kind: "commands", commands: mergeCommands("codex", [
      { name: "compact", description: "Summarize the conversation to free up context", run: "action" },
      { name: "new", description: "Start a new conversation in this session", run: "action" },
    ]) });
    const withModel = model ? { model } : {};
    let threadId = this.resume ?? this.fork;
    if (threadId === "latest") {
      const recent = await this.rpc("thread/list", { cwd: this.cwd, limit: 1 }, STARTUP_MS);
      threadId = recent.data?.[0]?.id;
    }
    // thread/resume replays thread/started, so the UI learns the id and model either way.
    const res = threadId
      ? await this.rpc(this.fork ? "thread/fork" : "thread/resume", { threadId, ...withModel }, STARTUP_MS)
      : await this.rpc("thread/start", { cwd: this.cwd, ...withModel }, STARTUP_MS);
    if (threadId && !this.mapper.threadId) {
      this.mapper.threadId = res.thread.id;
      this.emit({ kind: "session.started", agent: "codex", sessionId: res.thread.id, model: res.model ?? res.thread.model, cwd: this.cwd });
    }
    if (threadId) {
      // Show the saved conversation, so Chat matches whatever happened in the Terminal view.
      try {
        const turns = await this.rpc("thread/turns/list", { threadId: res.thread.id, itemsView: "full", sortDirection: "asc", limit: 500 }, STARTUP_MS);
        this.emit({ kind: "history", events: this.mapper.history(turns.data ?? []) });
      } catch (err) {
        this.emit({ kind: "error", message: `Couldn't load the earlier conversation: ${(err as Error).message}` });
      }
    }
    return res.thread.id as string;
  }

  private endTurn(error: string) { this.turn = "none"; this.stopping = false; this.emit({ kind: "turn.done", ok: false, error }); }

  send(text: string, images?: string[]) {
    const message: AgentEvent = { kind: "user.message", id: randomUUID(), text, ...withImages(images) };
    // A reopening conversation replaces the transcript when its history arrives, so the message waits for that.
    const reopening = !this.opened && (this.resume !== undefined || this.fork !== undefined);
    if (!reopening) this.emit(message);
    this.emit({ kind: "turn.started" });
    this.turn = "starting";
    void this.ready.then(async (threadId) => {
      if (reopening) this.emit(message);
      if (this.turn !== "starting") return; // stopped while it was still opening
      this.turn = "sent";
      this.mapper.model = this.model;
      if (reopening) this.emit({ kind: "turn.started" });
      try {
        await this.rpc("turn/start", {
          threadId: this.mapper.threadId ?? threadId, input: [...(text || !images?.length ? [{ type: "text", text, text_elements: [] }] : []), ...(images ?? []).map((url) => ({ type: "image", url }))],
          ...(this.model ? { model: this.model } : {}), ...(this.effort ? { effort: this.effort } : {}),
          ...(this.accessChanged ? CODEX_ACCESS[this.access] : {}),
        });
      } catch (err) {
        if (this.proc.proc.alive) this.emit({ kind: "error", message: (err as Error).message });
        this.endTurn((err as Error).message);
      }
    }, () => this.endTurn("Codex didn't start.")); // the reason was already shown
  }

  async prepareVoiceThread(): Promise<string> {
    const initialId = await this.ready;
    const threadId = this.mapper.threadId ?? initialId;
    const params = { threadId, includeTurns: false };
    let { thread } = await this.rpc("thread/read", params);
    if (typeof thread?.path !== "string" || !existsSync(thread.path)) {
      // Codex saves a fresh thread when it receives a name. This makes it resumable before the first prompt.
      await this.rpc("thread/name/set", { threadId, name: thread?.name ?? "Voice conversation" });
      ({ thread } = await this.rpc("thread/read", params));
    }
    if (typeof thread?.path !== "string" || !existsSync(thread.path)) throw new Error("Codex couldn't save this conversation for live voice. Try again after sending a prompt.");
    if (threadId !== (this.mapper.threadId ?? initialId)) throw new Error("The Codex conversation changed. Try opening live voice again.");
    return threadId;
  }

  setAccess(mode: string) {
    if (!Object.hasOwn(CODEX_ACCESS, mode)) throw new Error(`Unknown access level: ${mode}`);
    this.access = mode;
    this.accessChanged = true;
  }

  /** Panel requests (named like Claude's, so the same panels draw both agents). */
  async query(subtype: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    const threadId = await this.ready.catch(() => undefined);
    switch (subtype) {
      case "mcp_status": return codexMcpPanel(await this.rpc("mcpServerStatus/list", {}));
      case "mcp_reconnect": await this.rpc("config/mcpServer/reload", {}); return {};
      case "get_status": {
        const [account, limits] = await Promise.all([this.rpc("account/read", {}).catch(() => undefined), this.rpc("account/rateLimits/read", {}).catch(() => undefined)]);
        return codexStatusSections({
          threadId: this.mapper.threadId ?? threadId, cwd: this.cwd, model: this.model, effort: this.effort, access: this.access,
          account, limits: limits ? codexLimits(limits.rateLimits ?? limits) : undefined,
        });
      }
      case "set_permission_mode": {
        const mode = String(payload.mode);
        this.setAccess(mode);
        return { mode };
      }
      default: throw new Error(`Codex doesn't offer ${subtype}.`);
    }
  }

  /** Codex has no command parser over this protocol, so commands map to methods. */
  slash(name: string, _args: string) {
    this.ready.then(async () => {
      const threadId = this.mapper.threadId;
      if (name === "compact" && threadId) {
        await this.rpc("thread/compact/start", { threadId });
        this.emit({ kind: "notice", text: "Compacting the conversation to free up context." });
      } else if (name === "new") {
        const res = await this.rpc("thread/start", { cwd: this.cwd, ...(this.model ? { model: this.model } : {}) });
        this.mapper.threadId = res.thread.id;
        this.emit({ kind: "notice", text: "Started a new conversation." });
      } else {
        this.emit({ kind: "error", message: `/${name} isn't available in the chat view. Use the Terminal tab for it.` });
      }
    }).catch((err) => this.emit({ kind: "error", message: err.message }));
  }

  /** Codex takes model and effort with every turn, so a change applies from the next message. */
  setModel(model?: string, effort?: string) {
    if (model) this.model = model;
    if (effort) this.effort = effort;
    this.emit({ kind: "models", models: [], current: this.model, effort: this.effort });
  }

  respond(permissionId: string, decision: PermissionOption["id"]) {
    const res = this.mapper.permissionResponse(permissionId, decision);
    if (res) this.proc.write(res);
    this.emit({ kind: "permission.resolved", id: permissionId, decision });
  }

  interrupt() {
    const { threadId, turnId } = this.mapper;
    if (this.turn === "starting") { this.endTurn("Stopped"); return; } // nothing was sent yet
    this.stopping = this.turn === "sent" && !turnId;
    if (threadId && turnId) this.rpc("turn/interrupt", { threadId, turnId }).catch(() => {});
  }

  close() {
    this.proc.close(1500);
  }
}
