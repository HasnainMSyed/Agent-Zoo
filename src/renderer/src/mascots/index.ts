// Mascot packs: a folder with mascot.json + mascot.svg (see PLAN.md "Mascot packs").
// Built-in packs are bundled; the user's own packs come from the app's data folder (see main/mascots.ts).

import type { AgentId } from "@shared/events";

export interface MascotPack { id: string; name: string; agent?: AgentId; description: string; svg: string; user?: boolean; /** Shaded in this agent's colour (see TintFilters). */ tint?: AgentId }

const metas = import.meta.glob<{ id: string; name: string; agent?: AgentId; description: string }>("./packs/*/mascot.json", { eager: true, import: "default" });
const svgs = import.meta.glob<string>("./packs/*/mascot.svg", { eager: true, query: "?raw", import: "default" });

/** Strips anything executable from pack SVG before it is put into the page. */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href\s*=\s*["'])\s*javascript:[^"']*/gi, "$1#")
    // Nothing may load from outside the pack: links other than in-file (#id) or embedded (data:) ones go.
    .replace(/((?:xlink:)?href\s*=\s*["'])(?!#|data:image\/)[^"']*/gi, "$1#")
    .replace(/url\(\s*["']?(?!#|data:)[^)]*\)/gi, "none")
    .replace(/@import[^;]*;/gi, "");
}

/** Gives a pack's ids (gradients and the like) its own prefix: they're looked up page-wide, so two mascots with the same id would share colours. */
export function ownIds(svg: string, prefix: string): string {
  const ids = new Set([...svg.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]!));
  const to = (all: string, a: string, id: string, b: string) => (ids.has(id) ? `${a}${prefix}-${id}${b}` : all);
  return svg.replace(/(\sid\s*=\s*["'])([^"']+)(["'])/g, to).replace(/(url\(\s*["']?#)([^"')\s]+)(["']?\s*\))/g, to).replace(/(href\s*=\s*["']#)([^"']+)(["'])/g, to);
}

export const builtInPacks: MascotPack[] = Object.entries(metas).map(([path, meta]) => ({
  ...meta,
  svg: sanitizeSvg(svgs[path.replace("mascot.json", "mascot.svg")] ?? ""),
}));

export const defaultMascot: Record<AgentId, string> = { claude: "inkling", codex: "prompt", grok: "void", gemini: "spark" };

// The user's packs and their choice per agent; App keeps these in step with Settings.
let userPacks: MascotPack[] = [];
let chosenMascot: Partial<Record<AgentId, string>> = {};
export function setUserPacks(raw: MascotPack[]) { userPacks = raw.map((p) => ({ ...p, svg: ownIds(sanitizeSvg(p.svg), p.id.replace(/[^a-z0-9]+/gi, "-")), agent: undefined, user: true })); }
let tinting = true;
export function setChosenMascots(choice: Partial<Record<AgentId, string>>, tint = true) { chosenMascot = choice; tinting = tint; }
export const allPacks = () => [...builtInPacks, ...userPacks];

export function packFor(agent: AgentId, chosen?: string): MascotPack | undefined {
  const id = chosen ?? chosenMascot[agent] ?? defaultMascot[agent];
  const all = allPacks();
  const pack = all.find((p) => p.id === id) ?? builtInPacks.find((p) => p.id === defaultMascot[agent]) ?? builtInPacks.find((p) => p.agent === agent);
  return pack && tinting && pack.agent !== agent ? { ...pack, tint: agent } : pack;
}
