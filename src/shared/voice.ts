// Local on-computer voice typing model manifest and shared types.
// Model: onnx-community/whisper-base (q8 quantized, multilingual, Apache-2.0; base weights MIT).

export interface VoiceModelFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface VoiceModelSpec {
  readonly id: string;
  readonly displayName: string;
  readonly repo: string;
  readonly revision: string;
  readonly license: string;
  readonly totalBytes: number;
  readonly files: readonly VoiceModelFile[];
}

export const VOICE_MODEL: VoiceModelSpec = {
  id: "whisper-base-q8",
  displayName: "Whisper Base (multilingual)",
  repo: "onnx-community/whisper-base",
  revision: "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c",
  license: "Apache-2.0 (base weights: MIT)",
  totalBytes: 79_664_191,
  files: [
    {
      path: "config.json",
      bytes: 2_243,
      sha256: "f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b",
    },
    {
      path: "generation_config.json",
      bytes: 3_832,
      sha256: "61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0",
    },
    {
      path: "preprocessor_config.json",
      bytes: 339,
      sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
    },
    {
      path: "tokenizer.json",
      bytes: 2_480_466,
      sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
    },
    {
      path: "tokenizer_config.json",
      bytes: 282_682,
      sha256: "2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573",
    },
    {
      path: "onnx/encoder_model_quantized.onnx",
      bytes: 23_201_314,
      sha256: "5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46",
    },
    {
      path: "onnx/decoder_model_merged_quantized.onnx",
      bytes: 53_693_315,
      sha256: "fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b",
    },
  ],
} as const;

export type VoiceModelStatus = "not-installed" | "downloading" | "installed" | "error";

export interface VoiceModelState {
  status: VoiceModelStatus;
  installedBytes: number;
  totalBytes: number;
  downloadedBytes: number;
  currentFile?: string;
  error?: string;
}

export type MicAccessStatus = "granted" | "denied" | "restricted" | "unknown";

/** Formats byte counts using the same binary MB convention as the rest of Agent Zoo. */
export function formatVoiceBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Inserts transcribed speech at a textarea's cursor/selection, keeping surrounding text intact. */
export function insertTranscriptAtCursor(
  current: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
  transcript: string,
): { text: string; cursor: number } {
  const clean = transcript.trim();
  const len = current.length;
  const rawStart = typeof selectionStart === "number" && Number.isFinite(selectionStart) ? selectionStart : len;
  const rawEnd = typeof selectionEnd === "number" && Number.isFinite(selectionEnd) ? selectionEnd : rawStart;
  const start = Math.max(0, Math.min(len, Math.min(rawStart, rawEnd)));
  const end = Math.max(start, Math.min(len, Math.max(rawStart, rawEnd)));

  if (!clean) return { text: current, cursor: end };

  const before = current.slice(0, start);
  const after = current.slice(end);
  const needBefore = before.length > 0 && !/\s$/.test(before) && !/[([{'"`/\n]$/.test(before);
  const needAfter = after.length > 0 && !/^\s/.test(after) && !/^[.,!?;:)\]}'"`]/.test(after);
  const inserted = `${needBefore ? " " : ""}${clean}${needAfter ? " " : ""}`;
  const cursor = before.length + (needBefore ? 1 : 0) + clean.length;
  return { text: before + inserted + after, cursor };
}

/** From here up the model says nobody is speaking. Measured: speech, even one quiet word in noise, stays under 0.5; noise, clicks and breathing are above 0.75. */
export const NOBODY_SPEAKS = 0.6;

/** How likely it is that nobody speaks, from the model's scores for its first step. */
export function noSpeechChance(scores: ArrayLike<number>, noSpeechId: number): number {
  let best = -Infinity, sum = 0;
  for (let i = 0; i < scores.length; i++) best = Math.max(best, scores[i]!);
  for (let i = 0; i < scores.length; i++) sum += Math.exp(scores[i]! - best);
  return sum > 0 ? Math.exp((scores[noSpeechId] ?? -Infinity) - best) / sum : 0;
}

/** How sure the model must be of a language before it beats the computer's own. */
const SURE = 0.5;

/** The language to write down, from the model's score for each one. Short clips are easily misheard as another language. */
export function pickLanguage(scores: readonly (readonly [code: string, score: number])[], system?: string): string | undefined {
  const best = scores.reduce<readonly [string, number] | undefined>((a, b) => (!a || b[1] > a[1] ? b : a), undefined);
  if (!best) return undefined;
  const chance = 1 / scores.reduce((sum, [, score]) => sum + Math.exp(score - best[1]), 0);
  const own = system?.toLowerCase().split("-")[0];
  return chance >= SURE || !scores.some(([code]) => code === own) ? best[0] : own;
}
