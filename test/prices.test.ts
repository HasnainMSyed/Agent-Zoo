import { describe, expect, it } from "vitest";
import { CostCount } from "../src/shared/prices";
import { CodexMapper } from "../src/main/adapters/codex-mapper";

const M = 1_000_000;
const usage = (total: object, last = 1000) => ({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total, last: { inputTokens: last } } } });
const cost = (evs: unknown[]) => (evs[0] as { costUsd?: number }).costUsd;

describe("what a chat would cost by the API", () => {
  it("prices fresh, cached and written tokens apart", () => {
    const c = new CostCount();
    c.add("gemini-4-neon-high", { input: M, cached: M, output: M });
    expect(c.usd).toBeCloseTo(3 + 0.15 + 15);
  });
  it("shows nothing before the first tokens, or once a model has no known price", () => {
    const c = new CostCount();
    expect(c.usd).toBeUndefined();
    c.add("mystery", { input: 0, cached: 0, output: 0 });
    c.add("gpt-6.2-sol", { input: M, cached: 0, output: 0 });
    expect(c.usd).toBeCloseTo(2);
    c.add("mystery", { input: 5, cached: 0, output: 0 });
    expect(c.usd).toBeUndefined();
  });
  it("counts only what's new in Codex's running totals, at the price of the model at work", () => {
    const m = new CodexMapper();
    m.model = "gpt-6.2-sol";
    expect(cost(m.feed(usage({ inputTokens: 2 * M, cachedInputTokens: M, outputTokens: 0 })))).toBeCloseTo(2.1);
    expect(cost(m.feed(usage({ inputTokens: 2 * M, cachedInputTokens: M, outputTokens: 0 })))).toBeCloseTo(2.1);
    m.model = "gpt-6.3-astra";
    expect(cost(m.feed(usage({ inputTokens: 2 * M, cachedInputTokens: M, outputTokens: M })))).toBeCloseTo(42.1);
  });
  it("charges long requests more, and starts again with a new conversation", () => {
    const m = new CodexMapper();
    m.model = "gpt-6.2-sol";
    expect(cost(m.feed(usage({ inputTokens: M, cachedInputTokens: 0, outputTokens: M }, 300_000)))).toBeCloseTo(4 + 15);
    expect(cost(m.feed(usage({ inputTokens: M, cachedInputTokens: 0, outputTokens: 1000 })))).toBeCloseTo(2.01);
  });
});
