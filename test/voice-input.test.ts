import { afterEach, describe, expect, it, vi } from "vitest";
import { insertTranscriptAtCursor, NOBODY_SPEAKS, noSpeechChance, pickLanguage } from "@shared/voice";
import { VOICE, cleanTranscript, dictateLocal, isSpeechSilent } from "../src/renderer/src/voice";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("insertTranscriptAtCursor", () => {
  it("inserts into an empty box and places cursor at end", () => {
    expect(insertTranscriptAtCursor("", 0, 0, "Fix the login bug")).toEqual({
      text: "Fix the login bug",
      cursor: 17,
    });
  });

  it("appends at the end of existing text without losing it", () => {
    expect(insertTranscriptAtCursor("Please check", 12, 12, "the tests.")).toEqual({
      text: "Please check the tests.",
      cursor: 23,
    });
    expect(insertTranscriptAtCursor("Please check ", 13, 13, "the tests.")).toEqual({
      text: "Please check the tests.",
      cursor: 23,
    });
    expect(insertTranscriptAtCursor("Line one\n", 9, 9, "Line two")).toEqual({
      text: "Line one\nLine two",
      cursor: 17,
    });
  });

  it("inserts at the cursor in the middle of existing text and keeps both sides intact", () => {
    expect(insertTranscriptAtCursor("Fix the bug soon", 8, 8, "urgent")).toEqual({
      text: "Fix the urgent bug soon",
      cursor: 14,
    });
    expect(insertTranscriptAtCursor("Fix bug", 3, 3, "the")).toEqual({
      text: "Fix the bug",
      cursor: 7,
    });
  });

  it("inserts at the very start of existing text with clean spacing", () => {
    expect(insertTranscriptAtCursor("check the tests", 0, 0, "Please")).toEqual({
      text: "Please check the tests",
      cursor: 6,
    });
  });

  it("replaces an active text selection while preserving surrounding text", () => {
    expect(insertTranscriptAtCursor("Run old tests now", 4, 7, "new voice")).toEqual({
      text: "Run new voice tests now",
      cursor: 13,
    });
  });

  it("does not add awkward spaces before punctuation or after opening brackets", () => {
    expect(insertTranscriptAtCursor("Hello, world!", 5, 5, "friend")).toEqual({
      text: "Hello friend, world!",
      cursor: 12,
    });
    expect(insertTranscriptAtCursor("See ()", 5, 5, "README")).toEqual({
      text: "See (README)",
      cursor: 11,
    });
  });

  it("leaves text unchanged when transcript is blank", () => {
    expect(insertTranscriptAtCursor("Keep me", 4, 4, "   ")).toEqual({
      text: "Keep me",
      cursor: 4,
    });
  });
});

describe("voice audio and transcript helpers", () => {
  it("detects silence and short clips, while accepting audible speech", () => {
    expect(isSpeechSilent(new Float32Array(1000))).toBe(true);
    expect(isSpeechSilent(new Float32Array(16_000))).toBe(true);
    const loud = new Float32Array(16_000);
    for (let i = 0; i < loud.length; i++) loud[i] = Math.sin(i * 0.1) * 0.2;
    expect(isSpeechSilent(loud)).toBe(false);
  });

  it("strips Whisper silence markers and preserves multilingual text", () => {
    expect(cleanTranscript(" [BLANK_AUDIO] ")).toBe("");
    expect(cleanTranscript("(silence)")).toBe("");
    expect(cleanTranscript("  Bonjour tout le monde. [BLANK_AUDIO] ")).toBe("Bonjour tout le monde.");
  });

  it("keeps Claude and Codex terminal voice shortcuts and has no OpenAI dictation path", () => {
    expect(VOICE.claude?.terminal.label).toBe("Talk to Claude");
    expect(VOICE.codex?.terminal.label).toBe("Talk to Codex live");
    expect("dictate" in (VOICE.codex ?? {})).toBe(false);
  });
});

describe("dictateLocal microphone handling", () => {
  function stubVoiceWindow(micAccess: () => Promise<"granted" | "denied" | "restricted" | "unknown"> = async () => "granted") {
    vi.stubGlobal("window", { agents: { voice: { micAccess } } });
  }

  it("reports a clear error when macOS microphone access is denied", async () => {
    stubVoiceWindow(async () => "denied");
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    await expect(dictateLocal(new AbortController().signal, {
      onRecording: vi.fn(),
      onTranscribing: vi.fn(),
    })).rejects.toThrow(/System Settings/);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("reports clear errors for missing microphone and refused permission", async () => {
    stubVoiceWindow();
    vi.stubGlobal("MediaRecorder", class { static isTypeSupported = () => true; });

    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => { throw Object.assign(new Error("none"), { name: "NotFoundError" }); }),
      },
    });
    await expect(dictateLocal(new AbortController().signal, {
      onRecording: vi.fn(),
      onTranscribing: vi.fn(),
    })).rejects.toThrow(/No microphone was found/);

    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); }),
      },
    });
    await expect(dictateLocal(new AbortController().signal, {
      onRecording: vi.fn(),
      onTranscribing: vi.fn(),
    })).rejects.toThrow(/Microphone access was refused/);
  });

  it("releases microphone tracks and discards recording immediately on cancel", async () => {
    stubVoiceWindow();
    const stopTrack = vi.fn();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })),
      },
    });
    vi.stubGlobal("MediaRecorder", class {
      static isTypeSupported = () => true;
      state = "inactive";
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob(["audio"]) });
          this.onstop?.();
        });
      }
    });

    const controller = new AbortController();
    await expect(dictateLocal(controller.signal, {
      onRecording: () => controller.abort(),
      onTranscribing: () => { throw new Error("Cancelled audio must be discarded"); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(stopTrack).toHaveBeenCalledOnce();
  });
});

describe("words nobody said", () => {
  it("reads how likely it is that nobody speaks", () => {
    expect(noSpeechChance([0, 9, 0], 1)).toBeGreaterThan(NOBODY_SPEAKS);
    expect(noSpeechChance([9, 0, 0], 1)).toBeLessThan(0.01);
    expect(noSpeechChance([], 1)).toBe(0);
  });
  it("writes a stuck phrase once, and leaves normal repeats alone", () => {
    expect(cleanTranscript("Run the tests. " + "Thank you. ".repeat(9))).toBe("Run the tests. Thank you.");
    expect(cleanTranscript("I'm sorry, ".repeat(100))).toBe("I'm sorry,");
    expect(cleanTranscript("No, no, no, don't do that.")).toBe("No, no, no, don't do that.");
    expect(cleanTranscript("Thank you. Thank you.")).toBe("Thank you. Thank you.");
  });
  it("stays quick on long text", () => {
    const at = Date.now(), text = Array.from({ length: 3000 }, (_, i) => `word${i % 7} a`).join(" ");
    cleanTranscript(text); cleanTranscript("a".repeat(20_000)); cleanTranscript(Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" "));
    expect(Date.now() - at).toBeLessThan(1000);
  });
});

describe("cleaning and language", () => {
  it("handles a long run of dots without hanging", () => {
    const at = Date.now();
    expect(cleanTranscript(`${".".repeat(5000)} x`)).toContain("x");
    expect(cleanTranscript("... . ...")).toBe("");
    expect(Date.now() - at).toBeLessThan(500);
  });
  it("uses the language it hears, and the computer's own when it isn't sure", () => {
    expect(pickLanguage([["en", 2], ["de", 9], ["cy", 1]], "en-GB")).toBe("de");
    expect(pickLanguage([["en", 5], ["cy", 5.2], ["nn", 5.1]], "en-GB")).toBe("en");
    expect(pickLanguage([["en", 5], ["cy", 5.2], ["nn", 5.1]], "tlh")).toBe("cy");
    expect(pickLanguage([], "en")).toBeUndefined();
  });
});
