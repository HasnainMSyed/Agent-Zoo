// The models each agent offers, for choosing a helper's. An open session tells us its agent's list,
// which is kept for next time; before the first session, the agent's command line is asked.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelOption } from "@shared/commands";
import type { AgentId } from "@shared/events";
import { groupLevels } from "@shared/models";
import { AGY } from "../adapters/gemini";
import { agentEnv, program } from "../env";
import type { ZooCore } from "./core";

declare module "@shared/together" {
  interface ZooCalls { "zoo:models": { in: { agent: AgentId }; out: ModelOption[] } }
}

const output = (bin: string) => new Promise<string>((done) => {
  try { execFile(...program(bin, ["models"]), { env: agentEnv(), cwd: tmpdir(), timeout: 20_000 }, (_err, out) => done(String(out ?? ""))); }
  catch { done(""); }
});

export async function askForModels(agent: AgentId): Promise<ModelOption[]> {
  if (agent === "claude") return ["opus", "sonnet", "haiku"].map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1), efforts: id === "haiku" ? [] : ["low", "medium", "high"] }));
  if (agent === "codex") {
    try {
      const { models } = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"), "utf8"));
      return models.filter((m: any) => m.visibility === "list").map((m: any) => ({ id: m.slug, label: m.display_name ?? m.slug, description: m.description, efforts: (m.supported_reasoning_levels ?? []).map((l: any) => l.effort) }));
    } catch { return []; }
  }
  if (agent === "grok") return [...(await output("grok")).matchAll(/^\s*[*-]\s+([\w.-]+)/gm)].map((m) => ({ id: m[1]!, label: m[1]! }));
  return groupLevels([...(await output(AGY)).matchAll(/^([\w.-]+)\t(.+)$/gm)].map((m) => ({ id: m[1]!, label: m[2]!.trim() })));
}

export function addModels(core: ZooCore, ask: (agent: AgentId) => Promise<ModelOption[]> = askForModels) {
  const known = core.store<Partial<Record<AgentId, ModelOption[]>>>("models", {});
  const asking = new Map<AgentId, Promise<ModelOption[]>>();
  core.on("event", (id, e) => {
    const agent = core.state(id)?.info.agent;
    if (e.kind !== "models" || !e.models.length || !agent) return;
    known.value[agent] = e.models;
    known.save();
  });
  // An answer from the command line isn't saved: a session's own list is better.
  const models = async (agent: AgentId): Promise<ModelOption[]> => {
    const saved = known.value[agent];
    if (saved?.length) return saved;
    if (!asking.has(agent)) asking.set(agent, ask(agent).catch(() => []).then((l) => { if (!l.length) asking.delete(agent); return l; }));
    return asking.get(agent)!;
  };
  core.handle("zoo:models", ({ agent }) => models(agent));
  return models;
}
