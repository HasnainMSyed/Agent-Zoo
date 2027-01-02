// The fonts you can read and write in: a few that every computer has, and the ones installed on this one.

/** What was chosen: "" for the usual font, "sans" or "serif", or the name of an installed font. */
export type FontChoice = string;

const BUILT_IN: Record<string, string> = {
  sans: "ui-sans-serif, system-ui, sans-serif",
  serif: 'Charter, "Noto Serif", "DejaVu Serif", Georgia, serif',
};

/** Settings can be pasted from anywhere, so only what looks like a font's name gets into the styles. */
export const cleanFont = (v: unknown): FontChoice => (typeof v === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._&+'-]{0,79}$/u.test(v) ? v : "");

/** The font-family for a choice; undefined for the usual one. Falls back if the font was uninstalled. */
export function fontStack(choice: FontChoice, kind: "text" | "code"): string | undefined {
  const name = cleanFont(choice);
  if (!name) return undefined;
  if (kind === "text" && BUILT_IN[name]) return BUILT_IN[name];
  return `"${name}", ${kind === "text" ? "ui-sans-serif, system-ui, sans-serif" : "ui-monospace, Menlo, Consolas, monospace"}`;
}

/** Symbol and icon fonts would turn every word into pictures. */
const PICTURES = /emoji|symbol|icon|dingbat|wingding|webding|awesome|barcode|braille|math/i;

/** The fonts on this computer, and which of them give every letter the same width (for code and terminals). */
export async function installedFonts(): Promise<{ text: string[]; code: string[] }> {
  const query = (window as { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts;
  const found = query ? await query.call(window).catch(() => []) : [];
  const text = [...new Set(found.map((f) => f.family))].filter((f) => cleanFont(f) && !PICTURES.test(f)).sort((a, b) => a.localeCompare(b));
  const pen = document.createElement("canvas").getContext("2d");
  const code = pen ? text.filter((f) => {
    pen.font = `40px "${f}"`;
    const width = pen.measureText("i").width;
    return width > 0 && ["W", "m", "."].every((c) => Math.abs(pen.measureText(c).width - width) < 0.1);
  }) : [];
  return { text, code };
}
