// Tests for pure voice-stream chunking (pause settling, 24 s fallback) and transcript joining.
import { describe, expect, it } from "vitest";
import { findSettlePoint, joinTranscripts, speechSeconds, splitAtPauses, STREAM_SAMPLE_RATE } from "../src/renderer/src/voice-stream";

function tone(seconds: number, amp = 0.15, sr = STREAM_SAMPLE_RATE): Float32Array {
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin(i * 0.1) * amp;
  return out;
}

function silence(seconds: number, sr = STREAM_SAMPLE_RATE): Float32Array {
  return new Float32Array(Math.round(seconds * sr));
}

function concat(...parts: Float32Array[]): Float32Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe("findSettlePoint", () => {
  it("waits until at least 8 seconds of unsettled audio exist", () => {
    const clip = concat(tone(5), silence(1), tone(1.5));
    expect(findSettlePoint(clip)).toBeNull();
  });

  it("settles at the midpoint of a 0.6 s+ pause once 8 s or more have passed", () => {
    const clip = concat(tone(5), silence(1.0), tone(3));
    const cut = findSettlePoint(clip);
    expect(cut).not.toBeNull();
    // Pause is [5.0s, 6.0s], so midpoint is ~5.5s (88,000 samples).
    expect(cut!).toBeGreaterThanOrEqual(5.2 * STREAM_SAMPLE_RATE);
    expect(cut!).toBeLessThanOrEqual(5.8 * STREAM_SAMPLE_RATE);
  });

  it("settles everything up to the end when a pause is happening right now", () => {
    const clip = concat(tone(8), silence(0.8));
    expect(findSettlePoint(clip)).toBe(clip.length);
  });

  it("picks the latest qualifying pause when multiple pauses exist", () => {
    const clip = concat(tone(3), silence(0.8), tone(4), silence(0.8), tone(2));
    const cut = findSettlePoint(clip);
    expect(cut).not.toBeNull();
    // Latest pause is [7.8s, 8.6s], midpoint ~8.2s.
    expect(cut!).toBeGreaterThanOrEqual(7.9 * STREAM_SAMPLE_RATE);
    expect(cut!).toBeLessThanOrEqual(8.5 * STREAM_SAMPLE_RATE);
  });

  it("ignores brief dips shorter than 0.6 s before 24 s", () => {
    const clip = concat(tone(6), silence(0.3), tone(4));
    expect(findSettlePoint(clip)).toBeNull();
  });

  it("falls back to the quietest spot after 24 s without a pause", () => {
    // 15 s loud, 0.3 s quiet dip (too short to be a 0.6 s pause), 9.7 s loud => 25 s total.
    const clip = concat(tone(15, 0.2), tone(0.3, 0.01), tone(9.7, 0.2));
    const cut = findSettlePoint(clip);
    expect(cut).not.toBeNull();
    expect(cut!).toBeGreaterThanOrEqual(14.8 * STREAM_SAMPLE_RATE);
    expect(cut!).toBeLessThanOrEqual(15.5 * STREAM_SAMPLE_RATE);
  });
});

describe("in a noisy room", () => {
  it("still finds the pause when the background is louder than silence", () => {
    const clip = concat(tone(5, 0.2), tone(1, 0.02), tone(3, 0.2));
    const cut = findSettlePoint(clip)!;
    expect(cut / STREAM_SAMPLE_RATE).toBeGreaterThan(5.2);
    expect(cut / STREAM_SAMPLE_RATE).toBeLessThan(5.8);
  });
});

describe("splitAtPauses", () => {
  it("leaves a short recording whole", () => {
    const clip = concat(tone(6), silence(2), tone(6));
    expect(splitAtPauses(clip)).toEqual([clip]);
    expect(splitAtPauses(new Float32Array(0))).toEqual([]);
  });
  it("cuts a long one into pieces the model can hear, losing nothing", () => {
    const clip = concat(tone(15), silence(1), tone(20), silence(1), tone(40), silence(1), tone(5));
    const pieces = splitAtPauses(clip);
    expect(pieces.every((p) => p.length <= 24 * STREAM_SAMPLE_RATE)).toBe(true);
    expect(pieces.reduce((n, p) => n + p.length, 0)).toBe(clip.length);
    expect(pieces[0]!.length / STREAM_SAMPLE_RATE).toBeCloseTo(15.5, 0);
  });
});

describe("speechSeconds", () => {
  it("counts audible frames and ignores silence", () => {
    const clip = concat(silence(2), tone(4.2), silence(1.5));
    const sec = speechSeconds(clip);
    expect(sec).toBeGreaterThanOrEqual(4.0);
    expect(sec).toBeLessThanOrEqual(4.4);
  });
});

describe("joinTranscripts", () => {
  it("joins Latin-script pieces with a single space", () => {
    expect(joinTranscripts("Hello world.", "How are you?")).toBe("Hello world. How are you?");
    expect(joinTranscripts("  Bitte prüfe  ", "  die Tests. ")).toBe("Bitte prüfe die Tests.");
  });

  it("omits spaces between Chinese and Japanese pieces", () => {
    expect(joinTranscripts("你好", "世界")).toBe("你好世界");
    expect(joinTranscripts("こんにちは。", "元気ですか？")).toBe("こんにちは。元気ですか？");
    expect(joinTranscripts("テスト", "開始")).toBe("テスト開始");
  });

  it("does not insert a space before closing punctuation or when one side is empty", () => {
    expect(joinTranscripts("Fix the bug", ", please.")).toBe("Fix the bug, please.");
    expect(joinTranscripts("", "Only right")).toBe("Only right");
    expect(joinTranscripts("Only left", "   ")).toBe("Only left");
  });
});
