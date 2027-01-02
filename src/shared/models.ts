// Which models and effort levels an agent offers, and matching what another agent asked for to them.

import type { ModelOption } from "./commands";
import type { AgentId } from "./events";

export const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
const inOrder = (list: string[]) => [...list].sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
/** Claude also takes the full name of a model that its list shows under a short one. */
const claudeName = (agent: AgentId, model: string) => agent === "claude" && /^claude-[a-z]+-\d[\w.-]*(\[1m\])?$/.test(model);

/** The effort levels to offer for a model; without one (the agent's default), only those that work with every model. */
export function effortsFor(models: ModelOption[], model?: string): string[] {
  const own = model && models.find((m) => m.id === model);
  if (own) return inOrder(own.efforts ?? []);
  const usual = !model && models.find((m) => m.isDefault);
  if (usual) return inOrder(usual.efforts ?? []);
  const lists = models.map((m) => m.efforts ?? []).filter((l) => l.length);
  return inOrder((lists[0] ?? []).filter((e) => lists.every((l) => l.includes(e))));
}

/**
 * Turns what was asked for into a model and effort the agent really has: "Gemini 4 Neon", or a model
 * with its level in the name ("gemini-4-neon-high"). Throws a sentence that lists the right names.
 */
export function matchModel(agent: AgentId, models: ModelOption[], model?: string, effort?: string): { model?: string; effort?: string } {
  if (!models.length) return { model, effort }; // nothing to compare with yet
  let id = model;
  if (model) {
    const plain = (s: string) => s.toLowerCase().replace(/[\s_]+/g, "-");
    const find = (name: string) => models.find((m) => plain(m.id) === plain(name)) ?? models.find((m) => plain(m.label) === plain(name)) ?? (name === "default" ? models.find((m) => m.isDefault) : undefined);
    let hit = find(model);
    const level = /^(.+)-([a-z]+)$/i.exec(model);
    if (!hit && level) {
      const base = find(level[1]!), e = level[2]!.toLowerCase();
      if (base?.efforts?.includes(e)) { hit = base; effort ??= e; }
    }
    if (!hit && !claudeName(agent, model)) throw new Error(`There is no model called ${model}. Choose one of: ${models.map((m) => m.id).join(", ")}. Or leave the model out for the default.`);
    id = hit?.id ?? model;
  }
  const efforts = effortsFor(models, id);
  if (effort && !efforts.includes(effort.toLowerCase())) {
    throw new Error(efforts.length ? `Effort ${effort} doesn't work with ${id ?? "the default model"}. Choose one of: ${efforts.join(", ")}.` : `${id ?? "The default model"} has no effort levels. Leave effort out.`);
  }
  return { model: id, effort: effort?.toLowerCase() };
}

/**
 * Claude lists a nameless "Default" next to the model it stands for. That model gets the mark instead,
 * so a default always has a name.
 */
export function nameDefault(models: ModelOption[]): ModelOption[] {
  const nameless = models.find((m) => m.id === "default");
  if (!nameless) return models;
  const real = models.find((m) => m !== nameless && m.fullName !== undefined && m.fullName === nameless.fullName);
  if (real) return models.filter((m) => m !== nameless).map((m) => (m === real ? { ...m, isDefault: true } : m));
  // "Opus 5.5 · Best for everyday, complex tasks"
  const [name, ...about] = (nameless.description ?? "").split(" · ");
  const label = about.length ? name! : nameless.fullName ?? nameless.label;
  return models.map((m) => (m === nameless ? { ...m, label, description: about.join(" · ") || m.description, isDefault: true } : m));
}

/** The default's name for a menu: "Default: Opus 5.5". */
export const defaultLabel = (models: ModelOption[]) => { const d = models.find((m) => m.isDefault); return d ? `Default: ${d.label}` : "Default model"; };

/** Joins "name-low", "name-high"... into one model with its levels (how Antigravity's command line lists them). */
export function groupLevels(list: { id: string; label: string }[]): ModelOption[] {
  const out = new Map<string, ModelOption>();
  for (const m of list) {
    const x = /^(.+)-([a-z]+)$/.exec(m.id), level = x && EFFORTS.includes(x[2]!) ? x[2]! : undefined;
    const id = level ? x![1]! : m.id;
    const o = out.get(id) ?? { id, label: m.label.replace(/ \((?:x?high|low|medium|minimal|max)\)$/i, ""), efforts: [] };
    if (level) o.efforts!.push(level);
    out.set(id, o);
  }
  return [...out.values()].map((o) => ({ ...o, efforts: inOrder(o.efforts!) }));
}
