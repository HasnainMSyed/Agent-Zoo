// The models each agent offers, for choosing a helper's. An open session tells us its agent's list,
// which is kept for next time; before the first session, the agent's command line is asked.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelOption } from "@shared/commands";
import type { AgentId } from "@shared/events";
import { groupLevels, nameDefault } from "@shared/models";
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
      return models.filter((m: any) => m.visibility === "list").map((m: any, i: number) => ({ id: m.slug, label: m.display_name ?? m.slug, description: m.description, efforts: (m.supported_reasoning_levels ?? []).map((l: any) => l.effort), ...(i === 0 && { isDefault: true }) })); // Codex starts on the first in its list
    } catch { return []; }
  }
  if (agent === "grok") return [...(await output("grok")).matchAll(/^\s*[*-]\s+([\w.-]+)( \(default\))?/gm)].map((m) => ({ id: m[1]!, label: m[1]!, ...(m[2] && { isDefault: true }) }));
  return groupLevels([...(await output(AGY)).matchAll(/^([\w.-]+)\t(.+)$/gm)].map((m) => ({ id: m[1]!, label: m[2]!.trim() })));
}

export function addModels(core: ZooCore, ask: (agent: AgentId) => Promise<ModelOption[]> = askForModels) {
  const known = core.store<Partial<Record<AgentId, ModelOption[]>>>("models", {});
  const asking = new Map<AgentId, Promise<ModelOption[]>>();
  core.on("event", (id, e) => {
    const agent = core.state(id)?.info.agent;
    if (e.kind !== "models" || !e.models.length || !agent) return;
    const keep = (list: ModelOption[]) => { known.value[agent] = list; known.save(); };
    const mark = (from: ModelOption[] | undefined) => { const d = from?.find((m) => m.isDefault)?.id; return d && e.models.some((m) => m.id === d) ? e.models.map((m) => (m.id === d ? { ...m, isDefault: true } : m)) : undefined; };
    if (e.models.some((m) => m.isDefault)) return keep(e.models);
    // A session that was reopened, or Grok's, doesn't say which is the default: known from before, or asked once.
    const marked = mark(known.value[agent]);
    keep(marked ?? e.models);
    if (!marked) void listed(agent).then((l) => { const late = mark(l); if (late && known.value[agent] === e.models) keep(late); });
  });
  const listed = (agent: AgentId) => {
    if (!asking.has(agent)) asking.set(agent, ask(agent).catch(() => []).then((l) => { if (!l.length) asking.delete(agent); return l; }));
    return asking.get(agent)!;
  };
  // An answer from the command line isn't saved: a session's own list is better.
  const models = async (agent: AgentId): Promise<ModelOption[]> => {
    const saved = known.value[agent];
    if (saved?.length) return nameDefault(saved); // lists kept by older versions have a nameless default
    return listed(agent);
  };
  core.handle("zoo:models", ({ agent }) => models(agent));
  return models;
}
