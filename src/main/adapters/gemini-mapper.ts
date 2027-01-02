// Pure translation from Antigravity's ACP stream (`agy acp`, docs/PROTOCOLS.md) to AgentEvents.
// The parts every ACP agent shares are in acp-mapper.ts.

import type { AgentEvent, ArtifactInfo, DiffHunk } from "@shared/events";
import type { ModelOption } from "@shared/commands";
import { CostCount } from "@shared/prices";
import { AcpMapperBase, toolKind, type Json, type Tool } from "./acp-mapper";

/** Antigravity's names for tool inputs, and the ones this app uses for every agent. */
const INPUT_KEYS: Record<string, string> = { Path: "file_path", CommandLine: "command", toolSummary: "description", Target: "old_string", Replacement: "new_string" };

const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** Splits lines, ignoring the empty piece after a final line break. */
const linesOf = (text: string) => { const l = text.split("\n"); if (l.at(-1) === "") l.pop(); return l; };

/**
 * Antigravity sends whole files before and after an edit; this finds the changed parts and keeps a few
 * lines around each. Beyond `MAX` compared lines the changed span is shown as one block.
 */
export function fileDiff(oldText: string, newText: string, around = 3): DiffHunk[] {
  const MAX = 4_000_000;
  const a = linesOf(oldText), b = linesOf(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  const n = a.length - pre - post, m = b.length - pre - post;
  if (!n && !m) return [];
  // Longest common subsequence of the middle, from the end backwards.
  const lcs = n * m <= MAX ? new Uint32Array((n + 1) * (m + 1)) : undefined;
  const at = (i: number, j: number) => i * (m + 1) + j;
  if (lcs) for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lcs[at(i, j)] = a[pre + i] === b[pre + j] ? lcs[at(i + 1, j + 1)]! + 1 : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
  }
  const lines: string[] = a.slice(0, pre).map((l) => " " + l);
  for (let i = 0, j = 0; i < n || j < m;) {
    if (lcs && i < n && j < m && a[pre + i] === b[pre + j]) { lines.push(" " + a[pre + i++]); j++; }
    else if (i < n && (!lcs || j >= m || lcs[at(i + 1, j)]! >= lcs[at(i, j + 1)]!)) lines.push("-" + a[pre + i++]);
    else lines.push("+" + b[pre + j++]);
  }
  lines.push(...a.slice(a.length - post).map((l) => " " + l));

  const hunks: DiffHunk[] = [];
  let hunk: DiffHunk | undefined, last = -1, oldNo = 1, newNo = 1;
  const starts = lines.map((l) => { const s = [oldNo, newNo] as const; if (l[0] !== "+") oldNo++; if (l[0] !== "-") newNo++; return s; });
  lines.forEach((l, i) => {
    if (l[0] === " ") return;
    const from = Math.max(last + 1, i - around);
    if (!hunk || from > last + 1) {
      const start = starts[from]!;
      hunk = { oldStart: start[0], newStart: start[1], lines: [] };
      hunks.push(hunk);
      hunk.lines.push(...lines.slice(from, i));
    } else hunk.lines.push(...lines.slice(last + 1, i));
    hunk.lines.push(l);
    last = i;
    // Trailing context, stopping at the next change (which then carries on this hunk).
    while (last + 1 < lines.length && last - i < around && lines[last + 1]![0] === " ") hunk.lines.push(lines[++last]!);
  });
  return hunks;
}

/** Turns an artifact filename like "implementation_plan.md" into "Implementation plan". */
export function tidyArtifactTitle(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() || filePath;
  const stem = base.replace(/\.[^.]+$/, "") || base;
  const words = stem.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? words.replace(/^[a-z]/, (c) => c.toUpperCase()) : base;
}

/** Extracts user-facing Antigravity ArtifactMetadata from write_file/edit_file tool inputs. */
export function parseArtifact(name: string, input: Json, pathFallback?: string): ArtifactInfo | undefined {
  if (name !== "write_file" && name !== "edit_file") return undefined;
  const meta = input.ArtifactMetadata;
  if (!meta || typeof meta !== "object" || meta.UserFacing !== true) return undefined;
  const filePath = typeof input.file_path === "string" && input.file_path ? input.file_path
    : typeof input.Path === "string" && input.Path ? input.Path
    : pathFallback;
  if (!filePath) return undefined;
  const summary = typeof meta.Summary === "string" && meta.Summary.trim() ? meta.Summary.trim() : undefined;
  const requestFeedback = meta.RequestFeedback === true ? true : undefined;
  return { path: filePath, title: tidyArtifactTitle(filePath), ...(summary ? { summary } : {}), ...(requestFeedback ? { requestFeedback } : {}) };
}

export class GeminiMapper extends AcpMapperBase {
  private totals = { input: 0, output: 0 };
  private cost = new CostCount();
  private options: ModelOption[] = [];
  private modes: string[] = [];
  private effort: string | undefined;
  mode: string | undefined;
  /** "Full access" is this app's own mode: Antigravity stays in "default" and the app answers for the user (see gemini.ts). */
  fullAccess = false;
  private modeEvent(mode: string): AgentEvent { return { kind: "mode", mode: this.fullAccess ? "full" : mode }; }

  constructor(cwd: string) { super("gemini", "Gemini", cwd); }

  /** Call with the id and result of session/new or session/load. */
  ready(sessionId: string, opened: Json, fresh = false): AgentEvent[] {
    this.sessionId = sessionId;
    // Models come as "<model>-<thinking level>"; the picker shows them as one model with its levels.
    const slugs: string[] = (opened.models?.availableModels ?? []).map((m: Json) => String(m.modelId));
    const config: Json | undefined = (opened.configOptions ?? []).find((c: Json) => c.id === "model");
    this.options = (config?.options ?? []).map((o: Json) => ({
      id: String(o.value), label: String(o.name ?? o.value), description: o.description,
      efforts: LEVELS.filter((l) => slugs.includes(`${o.value}-${l}`)),
    }));
    this.modes = (opened.modes?.availableModes ?? []).map((m: Json) => String(m.id));
    this.mode = opened.modes?.currentModeId ?? this.mode;
    this.readConfig(opened.configOptions);
    if (fresh) this.options = this.options.map((o) => (o.id === this.model ? { ...o, isDefault: true } : o));
    const tier = opened._meta?.antigravity?.tier?.name;
    return [
      ...this.start(this.model ?? opened.models?.currentModelId ?? "gemini"),
      this.models(this.options),
      ...(this.mode ? [this.modeEvent(this.mode)] : []),
      ...(tier ? [{ kind: "limits" as const, limits: { agent: "gemini" as const, plan: String(tier), billing: "subscription" as const } }] : []),
    ];
  }

  private readConfig(options: Json[] | undefined) {
    for (const c of options ?? []) {
      if (c.id === "model" && c.currentValue) this.model = String(c.currentValue);
      if (c.id === "thought_level" && c.currentValue) this.effort = String(c.currentValue);
    }
  }

  private models(models: ModelOption[] = []): AgentEvent { return { kind: "models", models, current: this.model, effort: this.effort }; }

  /** Whether a model, thinking level (for the current model) or mode can be chosen, and isn't already. */
  offers(what: "model" | "thought_level" | "mode", value: string): boolean {
    if (what === "mode") return value !== this.mode && this.modes.includes(value);
    if (what === "model") return value !== this.model && this.options.some((o) => o.id === value);
    return value !== this.effort && Boolean(this.options.find((o) => o.id === this.model)?.efforts?.includes(value));
  }

  /** What to say when a chosen model isn't in the list: it would be odd to answer with another one without a word. */
  missing(value: string): string | undefined {
    if (!this.options.length || this.options.some((o) => o.id === value)) return undefined;
    const now = this.options.find((o) => o.id === this.model)?.label ?? this.model;
    return `Gemini doesn't offer ${value} on your account${now ? `. This chat uses ${now} instead` : ""}.`;
  }

  /** Call after a choice was accepted, with the agent's answer. */
  chose(what: "model" | "thought_level", value: string, res: Json): AgentEvent[] {
    if (what === "model") this.model = value; else this.effort = value;
    this.readConfig(res.configOptions);
    return [this.models()];
  }

  protected readTool(u: Json): Tool {
    const name = String(u.name ?? u.title ?? "tool");
    const input = Object.fromEntries(Object.entries((u.rawInput ?? u.args ?? {}) as Json).map(([k, v]) => [INPUT_KEYS[k] ?? k, v]));
    const path = u.locations?.[0]?.path;
    const artifact = parseArtifact(name, input, path);
    return { kind: toolKind(u.kind, name), name, input, fallback: u.title, shown: 0, path, ...(artifact ? { artifact } : {}) };
  }

  protected diffs(content: unknown): DiffHunk[] {
    return Array.isArray(content) ? content.filter((c) => c?.type === "diff").flatMap((c) => fileDiff(String(c.oldText ?? ""), String(c.newText ?? ""))) : [];
  }

  protected shellText(text: string) { return text.replace(/\r\n/g, "\n").replace(/^Command exited with code -?\d+\.\n\nCommand output:\n/, ""); }

  protected readResult(text: string) {
    const m = /^Showing lines (\d+)-\d+ of (\d+)\n/.exec(text);
    return m ? { content: text.slice(m[0].length), startLine: Number(m[1]), totalLines: Number(m[2]) } : { content: text };
  }

  private usage(): AgentEvent {
    return { kind: "usage", costUsd: this.cost.usd, inputTokens: this.totals.input, outputTokens: this.totals.output, contextWindow: this.contextWindow, contextUsed: this.contextUsed };
  }

  protected extra(method: string, p: Json): AgentEvent[] {
    if (method !== "session/update") return [];
    const u: Json = p.update ?? {};
    switch (u.sessionUpdate) {
      case "current_mode_update":
        if (!u.currentModeId) return [];
        this.mode = String(u.currentModeId);
        return [this.modeEvent(this.mode)];
      case "config_option_update": this.readConfig(u.configOptions); return [this.models()];
      case "usage_update":
        if (u.size) this.contextWindow = u.size;
        if (typeof u.used === "number") this.contextUsed = u.used;
        return [this.usage()];
      default: return [];
    }
  }

  /** The prompt's own usage adds up every request in the turn, so it counts toward totals, not the context. */
  endTurn(stopReason: string | undefined, usage?: Json): AgentEvent[] {
    const events = super.endTurn(stopReason);
    if (!events.length || !usage) return events;
    this.totals.input += Number(usage.inputTokens ?? 0);
    this.totals.output += Number(usage.outputTokens ?? 0);
    // Thinking is already part of outputTokens; what came from the cache isn't part of inputTokens.
    this.cost.add(this.model, { input: Number(usage.inputTokens ?? 0), cached: Number(usage.cachedReadTokens ?? 0), output: Number(usage.outputTokens ?? 0) });
    return [this.usage(), ...events];
  }
}
