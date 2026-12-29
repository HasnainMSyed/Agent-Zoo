import { describe, expect, it } from "vitest";
import { effortColor, effortName, isHeavy, keyLevel, levelAt, levelPosition, levelTint, orderEfforts } from "../src/renderer/src/components/EffortSlider";

const SEVEN = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/** Contrast (WCAG) of an oklch colour against an sRGB hex background. */
function contrast(L: number, C: number, hue: number, hex: string) {
  const a = C * Math.cos((hue * Math.PI) / 180), b = C * Math.sin((hue * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (v: number) => Math.max(0, Math.min(1, v));
  const lum = (r: number, g: number, bl: number) => 0.2126 * clip(r) + 0.7152 * clip(g) + 0.0722 * clip(bl);
  const fg = lum(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, bl] = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const bg = lum(r, g, bl);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

describe("effort slider", () => {
  it("names levels for people and keeps them lowest first", () => {
    expect(SEVEN.map(effortName)).toEqual(["Minimal", "Low", "Medium", "High", "Extra high", "Max", "Ultra"]);
    expect(orderEfforts(["high", "low", "medium"])).toEqual(["low", "medium", "high"]);
    expect(orderEfforts(["turbo", "low"])).toEqual(["turbo", "low"]);
    expect(orderEfforts(["xhigh", "high", "medium", "low"])).toEqual(["low", "medium", "high", "xhigh"]); // as Grok lists them
    expect(orderEfforts(["turbo", "high", "low"])).toEqual(["low", "high", "turbo"]);
    expect(orderEfforts(["low", "turbo", "high"])).toEqual(["low", "turbo", "high"]);
  });

  it("puts Codex's persistent level last, in the most vivid colour", () => {
    const codex = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    expect(orderEfforts(["persistent", ...codex.slice(0, -1)])).toEqual(codex);
    expect(effortName("persistent")).toBe("Persistent");
    expect(effortColor(codex, "persistent")).toBe(effortColor(["low", "high"], "high"));
    expect(isHeavy(codex, 6)).toBe(true);
  });

  it("colours by position between lowest and highest, for any number of levels", () => {
    for (const n of [2, 5, 7]) {
      const list = SEVEN.slice(0, n);
      expect(effortColor(list, list[0])).toBe(effortColor(["low", "high"], "low"));
      expect(effortColor(list, list[n - 1])).toBe(effortColor(["low", "high"], "high"));
      expect(new Set(list.map((e) => effortColor(list, e))).size).toBe(n);
    }
    expect(effortColor(["low", "high"], undefined)).toBeUndefined();
    expect(effortColor(["low", "high"], "max")).toBeUndefined();
    expect(effortColor(["high"], "high")).toBeUndefined();
  });

  it("keeps every level's name readable on each theme's picker", () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const { hue, chroma } = levelTint(t);
      for (const bg of ["#f6f4f2", "#f4f5f5", "#f4f4f8", "#f1f5fc"]) expect(contrast(0.48, chroma, hue, bg)).toBeGreaterThanOrEqual(4.5);
      for (const bg of ["#232220", "#2a2a2a", "#111118", "#182030"]) expect(contrast(0.8, chroma, hue, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("snaps a point on the track to the nearest level", () => {
    // 330 wide with a 30 knob: the knob's centre runs from 15 to 315.
    expect([-50, 15, 89, 91, 165, 315, 999].map((x) => levelAt(x, 330, 30, 3))).toEqual([0, 0, 0, 1, 1, 2, 2]);
    for (const n of [2, 5, 7]) for (let i = 0; i < n; i++) expect(levelAt(15 + 300 * levelPosition(i, n), 330, 30, n)).toBe(i);
  });

  it("moves with the keys, and marks the levels that use more", () => {
    expect([keyLevel("ArrowRight", 1, 5), keyLevel("ArrowDown", 0, 5), keyLevel("ArrowUp", 4, 5), keyLevel("Home", 3, 5), keyLevel("End", 0, 5), keyLevel("a", 0, 5)]).toEqual([2, 0, 4, 0, 4, null]);
    expect([keyLevel("ArrowRight", -1, 5), keyLevel("ArrowLeft", -1, 5), keyLevel("End", -1, 5)]).toEqual([0, 0, 4]);
    expect(SEVEN.map((_, i) => isHeavy(SEVEN, i))).toEqual([false, false, false, false, true, true, true]);
    expect([0, 1].map((i) => isHeavy(["low", "high"], i))).toEqual([false, true]);
    expect(isHeavy(SEVEN, -1)).toBe(false);
  });
});
