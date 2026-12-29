import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MascotStore } from "../src/main/mascots";
import { defaultMascot, ownIds, packFor, sanitizeSvg, setChosenMascots } from "../src/renderer/src/mascots";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g class="body"><circle cx="60" cy="60" r="30"/></g></svg>';

describe("user mascot packs", () => {
  it("imports an SVG file or a pack folder, and lists them", () => {
    const root = mkdtempSync(join(tmpdir(), "zoo-mascots-"));
    const store = new MascotStore(join(root, "packs"));
    writeFileSync(join(root, "Sleepy Cat.svg"), SVG);
    expect(store.import(join(root, "Sleepy Cat.svg"))).toBe("user:sleepy-cat");
    mkdirSync(join(root, "Robo"));
    writeFileSync(join(root, "Robo", "mascot.svg"), SVG);
    writeFileSync(join(root, "Robo", "mascot.json"), JSON.stringify({ name: "Robo", description: "A robot" }));
    expect(store.import(join(root, "Robo"))).toBe("user:robo");
    expect(store.list().map((p) => [p.id, p.name]).sort()).toEqual([["user:robo", "Robo"], ["user:sleepy-cat", "Sleepy Cat"]]);
  });

  it("refuses ids that point outside the packs folder", () => {
    const store = new MascotStore(mkdtempSync(join(tmpdir(), "zoo-mascots-")));
    expect(() => store.folderOf("user:../../etc")).toThrow();
    expect(() => store.folderOf("user:")).toThrow();
  });

  it("strips scripts, handlers and anything loaded from outside", () => {
    const dirty = '<svg><script>alert(1)</script><image href="https://x.test/a.png" onload="x()"/><use xlink:href="#ok"/><rect style="fill:url(http://x.test/f)"/><image href="data:image/png;base64,AA"/></svg>';
    const clean = sanitizeSvg(dirty);
    expect(clean).not.toMatch(/script|onload|x\.test/);
    expect(clean).toContain('xlink:href="#ok"');
    expect(clean).toContain('href="data:image/png;base64,AA"');
  });

  it("shades a mascot only when it works for another agent", () => {
    setChosenMascots({ claude: "dot", codex: "dot" });
    expect(packFor("claude")).toMatchObject({ id: "dot", tint: "claude" });
    expect(packFor("codex")!.tint).toBeUndefined();
    setChosenMascots({ claude: "dot" }, false);
    expect(packFor("claude")!.tint).toBeUndefined();
    setChosenMascots({});
  });

  it("falls back to the agent's own mascot when the chosen one is gone", () => {
    setChosenMascots({ claude: "hootnap", gemini: "dozie" });
    expect(packFor("claude")!.id).toBe("inkling");
    expect(packFor("gemini")!.id).toBe("spark");
    setChosenMascots({});
  });

  it("keeps the ids of two mascots apart", () => {
    expect(ownIds('<svg><g id="a"/><rect fill="url(#a)"/><use href="#a"/><use href="#b"/></svg>', "own")).toBe('<svg><g id="own-a"/><rect fill="url(#own-a)"/><use href="#own-a"/><use href="#b"/></svg>');
  });

  it("gives every agent two mascots, each with a face for every state", () => {
    const dir = "src/renderer/src/mascots/packs";
    const perAgent: Record<string, string[]> = {};
    for (const id of readdirSync(dir)) {
      const meta = JSON.parse(readFileSync(`${dir}/${id}/mascot.json`, "utf8"));
      const svg = readFileSync(`${dir}/${id}/mascot.svg`, "utf8");
      expect(meta.id).toBe(id);
      (perAgent[meta.agent] ??= []).push(id);
      expect(sanitizeSvg(svg), id).toBe(svg); // nothing the app would strip
      for (const hook of ['viewBox="0 0 120 120"', 'class="eyes"', 'class="e-open"', 'class="e-happy"', 'class="e-x"']) expect(svg, id).toContain(hook);
      expect(svg, id).toMatch(/class="body( sad-face)?"/);
      // Gradients are looked up page-wide, so a pack's ids must be its own.
      for (const [, ref] of svg.matchAll(/ id="([^"]+)"/g)) expect(ref!.startsWith(`${id}-`), `${id}: ${ref}`).toBe(true);
    }
    for (const agent of ["claude", "codex", "grok", "gemini"] as const) {
      expect(perAgent[agent]?.length, agent).toBeGreaterThanOrEqual(2);
      expect(perAgent[agent]).toContain(defaultMascot[agent]);
    }
  });
});
