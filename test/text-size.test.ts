import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanFont, fontStack } from "../src/renderer/src/fonts";
import { applySettings, DEFAULT_SETTINGS, TEXT_SCALE, TEXT_SIZE_EVENT } from "../src/renderer/src/settings";

afterEach(() => vi.unstubAllGlobals());

describe("text size", () => {
  it("sets the text scale, never the zoom of the whole page, and tells terminals only when it changes", () => {
    const style = new Map<string, string>(), sent: string[] = [];
    vi.stubGlobal("window", { dispatchEvent: (e: Event) => sent.push(e.type) });
    vi.stubGlobal("document", { documentElement: {
      dataset: {}, classList: { toggle: () => {} },
      style: { getPropertyValue: (k: string) => style.get(k) ?? "", setProperty: (k: string, v: string) => void style.set(k, v) },
    } });
    applySettings({ ...DEFAULT_SETTINGS, textSize: "large" });
    applySettings({ ...DEFAULT_SETTINGS, textSize: "large", reduceMotion: true });
    expect(style.get("--text-scale")).toBe(String(TEXT_SCALE.large));
    expect(style.has("zoom")).toBe(false);
    expect(sent).toEqual([TEXT_SIZE_EVENT]);
  });

  it("reaches the chat, the prompt, code and both editors", () => {
    const css = readFileSync("src/renderer/src/styles.css", "utf8");
    const scaled = css.split("\n").filter((l) => l.includes("var(--text-scale")).join("\n");
    for (const part of [".bubble", ".md", ".composer textarea", ".thinking-body", ".diff", ".code-editor .cm-editor", ".pe-page .cm-scroller"]) expect(scaled).toContain(part);
  });
});

describe("fonts", () => {
  it("builds a font list with a fallback, and leaves the usual font alone", () => {
    expect(fontStack("", "text")).toBeUndefined();
    expect(fontStack("serif", "text")).toContain("serif");
    expect(fontStack("Fira Code", "code")).toBe('"Fira Code", ui-monospace, Menlo, Consolas, monospace');
    expect(fontStack("思源黑体", "text")).toContain('"思源黑体"');
  });
  it("keeps anything that isn't a font's name out of the styles", () => {
    for (const bad of ['a"; } body { display: none', "url(http://x)", "a\\b", "x".repeat(200), 7, null]) expect(cleanFont(bad)).toBe("");
  });
});
