import { beforeEach, describe, expect, it, vi } from "vitest";
import { neverAskStar, shouldAskStar } from "../src/renderer/src/components/StarPrompt";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const DAY = 86_400_000;
const now = Date.now();

describe("shouldAskStar", () => {
  beforeEach(() => store.clear());

  it("leaves new users alone, then asks about one time in three", () => {
    expect(shouldAskStar(now, 0)).toBe(false);
    expect(shouldAskStar(now + 3 * DAY, 0.5)).toBe(false);
    expect(shouldAskStar(now + 3 * DAY, 0.1)).toBe(true);
  });
  it("waits two weeks between times and stops after four", () => {
    shouldAskStar(now, 0);
    let asked = 0;
    for (let d = 3; d < 400; d++) if (shouldAskStar(now + d * DAY, 0)) asked++;
    expect(asked).toBe(4);
    store.clear();
    shouldAskStar(now, 0);
    expect([3, 10, 16, 18].map((d) => shouldAskStar(now + d * DAY, 0))).toEqual([true, false, false, true]);
  });
  it("never asks again once told so", () => {
    shouldAskStar(now, 0);
    neverAskStar();
    expect(shouldAskStar(now + 100 * DAY, 0)).toBe(false);
  });
});
