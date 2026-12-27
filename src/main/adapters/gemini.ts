// Gemini, through Google's Antigravity CLI: `agy acp`, over ACP (docs/PROTOCOLS.md).

import { execFile } from "node:child_process";
import { homedir } from "node:os";
import type { AgentEvent } from "@shared/events";
import type { UsageLimits } from "@shared/commands";
import { agentEnv, program } from "../env";
import { AcpSession } from "./acp";
import { GeminiMapper } from "./gemini-mapper";
import type { ZooLink } from "../together/core";
import { STARTUP_MS, type RpcProcess } from "./process";

export const AGY = "agy";

export interface GeminiOptions { model?: string; effort?: string; mode?: string; fork?: boolean; zoo?: ZooLink }

/** Antigravity describes an MCP call with exactly these three fields; a shell command never has them. */
export const isZooTool = (e: { input: Record<string, unknown> }) =>
  Object.keys(e.input).sort().join() === "Arguments,ServerName,ToolName" && e.input.ServerName === "agent-zoo";

export class GeminiSession extends AcpSession {
  private gemini: GeminiMapper;

  constructor(cwd: string, emit: (e: AgentEvent) => void, resume?: string, opts: GeminiOptions = {}, bin = AGY, args = ["acp"]) {
    const mapper = new GeminiMapper(cwd);
    super(cwd, emit, mapper, {
      name: "Gemini", bin, args, resume, fork: opts.fork, zoo: opts.zoo, ownTool: isZooTool, wakesItself: true,
      requireSettings: Boolean(opts.mode),
      configure: async (rpc, sessionId) => {
        if (opts.model || opts.effort) await choose(rpc, sessionId, mapper, emit, opts.model, opts.effort);
        if (opts.mode && mapper.mode !== opts.mode) {
          await rpc.call("session/set_mode", { sessionId, modeId: opts.mode }, STARTUP_MS);
          emit({ kind: "mode", mode: opts.mode });
        }
      },
    });
    this.gemini = mapper;
  }

  /** Antigravity changes model and thinking level in place, without a restart. */
  setModel(model?: string, effort?: string) {
    this.ready.then((id) => choose(this.rpc, id, this.gemini, this.emit, model, effort))
      .catch((err: Error) => this.emit({ kind: "error", message: err.message }));
  }

  async query(subtype: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    if (subtype !== "set_permission_mode") throw new Error(`Gemini doesn't offer ${subtype}.`);
    const mode = String(payload.mode ?? "default");
    await this.rpc.call("session/set_mode", { sessionId: await this.ready, modeId: mode }, STARTUP_MS);
    return { mode };
  }
}

/** Applies a model, then a thinking level (each model has its own levels). A saved choice that's no longer offered is skipped. */
async function choose(rpc: RpcProcess, sessionId: string, mapper: GeminiMapper, emit: (e: AgentEvent) => void, model?: string, effort?: string) {
  for (const [configId, value] of [["model", model], ["thought_level", effort]] as const) {
    if (!value || !mapper.offers(configId, value)) continue;
    const res = await rpc.call("session/set_config_option", { sessionId, configId, value }, STARTUP_MS);
    mapper.chose(configId, value, res).forEach(emit);
  }
}

/** Plan limits from `agy usage`. It reads the account's quota; no message is sent. */
export function geminiUsage(): Promise<{ signedIn: boolean; limits?: Partial<UsageLimits> & { agent: "gemini" } } | undefined> {
  return new Promise((resolve) => {
    execFile(...program(AGY, ["usage", "--json"]), { windowsHide: true, cwd: homedir(), env: agentEnv(), timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const limits = parseGeminiUsage(String(stdout ?? ""));
      if (limits) resolve({ signedIn: true, limits });
      else resolve(err && /auth|sign.?in|log.?in/i.test(`${stdout}${stderr}`) ? { signedIn: false } : undefined);
    });
  });
}

const WINDOWS: Record<string, string> = { "5h": "5-hour", weekly: "Weekly" };

export function parseGeminiUsage(json: string): (Partial<UsageLimits> & { agent: "gemini" }) | undefined {
  try {
    const groups: Record<string, any>[] = JSON.parse(json).command.data.groups;
    // Antigravity also resells other companies' models, with their own allowance; the Gemini one is what this app shows.
    const own = groups.find((g) => /gemini/i.test(String(g.name))) ?? groups[0]!;
    return {
      agent: "gemini", billing: "subscription",
      windows: (own.buckets as Record<string, any>[]).filter((b) => typeof b.remaining_fraction === "number").map((b) => ({
        label: WINDOWS[b.window] ?? String(b.name), usedPct: Math.round((1 - b.remaining_fraction) * 100),
        resetsAt: b.reset_time ? Math.round(Date.parse(b.reset_time) / 1000) : undefined,
      })),
    };
  } catch { return undefined; }
}
