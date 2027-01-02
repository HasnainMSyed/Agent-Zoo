import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fresh = async () => { vi.resetModules(); return (await import("../src/renderer/src/together/crewColor")).crewHue; };
let stored: Record<string, string>;
beforeEach(() => {
  stored = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } });
});
afterEach(() => vi.unstubAllGlobals());

it("keeps a crew's colour after a restart, whatever order the crews appear in", async () => {
  let hue = await fresh();
  const shop = hue("/shop", "claude"), notes = hue("/notes", "claude");
  expect(notes).not.toBe(shop);
  hue = await fresh();
  expect([hue("/notes", "claude"), hue("/shop", "claude")]).toEqual([notes, shop]);
});

it("gives the crews of one project different colours", async () => {
  const hue = await fresh();
  for (let i = 0; i < 11; i++) hue("/other", `claude-${i}`);
  expect(new Set(Array.from({ length: 8 }, (_, i) => hue("/shop", `claude-${i}`))).size).toBe(8);
});

it("starts again when what's stored is broken", async () => {
  stored["zoo.crewColors"] = "{nope";
  expect((await fresh())("/shop", "claude")).toBe(210);
  stored["zoo.crewColors"] = JSON.stringify([["x", "/shop", "red"], null, 4]);
  expect((await fresh())("/shop", "claude")).toBe(210);
});
