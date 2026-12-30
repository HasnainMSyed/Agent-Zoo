// What the makers charge per million tokens when you pay by use, in US dollars, for agents that report
// tokens but no price (Codex and Gemini). Only for the "at API prices" line. A model that isn't here shows no price.
// Checked 30 December 2026: https://developers.openai.com/api/docs/pricing and https://ai.google.dev/gemini-api/docs/pricing

interface Price { input: number; cached: number; output: number }
const per = (input: number, cached: number, output: number): Price => ({ input, cached, output });

const PRICES: Record<string, Price> = {
  "gpt-6.3-astra": per(8, 0.4, 40), "gpt-6.2-astra": per(8, 0.4, 40), "gpt-6-astra": per(10, 1, 50),
  "gpt-6.2-sol": per(2, 0.1, 10), "gpt-6.1-sol": per(2, 0.1, 10), "gpt-6-sol": per(2, 0.2, 10), "gpt-5.6-sol": per(5, 0.5, 30),
  "gpt-6.1-terra": per(1, 0.05, 5), "gpt-5.6-terra": per(2, 0.2, 12),
  "gpt-6-luna": per(0.1, 0.01, 0.5), "gpt-5.6-luna": per(0.2, 0.02, 1.2),
  "gemini-4-carbon": per(4, 0.2, 20), "gemini-4-neon": per(3, 0.15, 15),
  "gemini-4-hydrogen": per(1.5, 0.075, 7.5), "gemini-helium": per(1.5, 0.075, 7.5),
};

/** OpenAI charges double for input and half as much again for output once a request is longer than this. */
const LONG_REQUEST = 272_000;

/** Tokens of one piece of work. `input` leaves out what was read from or written to the cache. */
export interface Tokens { input: number; cached: number; cacheWrite?: number; output: number }

/** Adds up what a chat would cost. One model without a known price, and there's no total: half a sum would mislead. */
export class CostCount {
  private sum = 0;
  private known = true;
  private any = false;

  add(model: string | undefined, t: Tokens, requestTokens = 0): void {
    if (!(t.input > 0 || t.cached > 0 || t.output > 0 || (t.cacheWrite ?? 0) > 0)) return;
    const name = (model ?? "").replace(/-(minimal|low|medium|high|xhigh|max)$/, "");
    const p = PRICES[name];
    if (!p) { this.known = false; return; }
    const long = name.startsWith("gpt-") && requestTokens > LONG_REQUEST;
    this.any = true;
    this.sum += ((t.input * p.input + t.cached * p.cached + (t.cacheWrite ?? 0) * p.input * 1.25) * (long ? 2 : 1) + t.output * p.output * (long ? 1.5 : 1)) / 1e6;
  }

  reset(): void { this.sum = 0; this.known = true; this.any = false; }
  get usd(): number | undefined { return this.known && this.any ? this.sum : undefined; }
}
