// Pure chunking and joining helpers for live voice typing.
// Splits 16 kHz mono PCM into settled stretches at pauses so earlier words stop changing
// and transcription work stays bounded on long dictations.

export const STREAM_SAMPLE_RATE = 16_000;
export const FRAME_MS = 50;
export const QUIET_RMS = 0.008;
export const MIN_SETTLE_SEC = 8;
export const PAUSE_SEC = 0.6;
export const MAX_UNSETTLED_SEC = 24;
export const MIN_CUT_SEC = 2;
export const LANGUAGE_SPEECH_SEC = 4;

const CJK_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;

/** Root-mean-square energy of a PCM slice. */
export function frameRms(pcm: Float32Array, start: number, len: number): number {
  const end = Math.min(pcm.length, start + len);
  const count = end - start;
  if (count <= 0) return 0;
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    const v = pcm[i]!;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / count);
}

/** Counts audible (non-quiet) seconds in a 16 kHz mono PCM clip. */
export function speechSeconds(pcm: Float32Array, sampleRate = STREAM_SAMPLE_RATE): number {
  const frameLen = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const frames = Math.floor(pcm.length / frameLen);
  let audible = 0;
  for (let i = 0; i < frames; i++) {
    if (frameRms(pcm, i * frameLen, frameLen) >= QUIET_RMS) audible++;
  }
  return (audible * frameLen) / sampleRate;
}

/** What counts as a pause here: in a noisy room that is just above the noise, but always well below the voice. */
function quietLevel(rms: Float32Array): number {
  const sorted = Float32Array.from(rms).sort();
  const at = (share: number) => sorted[Math.floor((sorted.length - 1) * share)] ?? 0;
  return Math.max(QUIET_RMS, Math.min(at(0.1) * 2, at(0.9) * 0.25));
}

/**
 * Cuts a finished recording into stretches the model can hear in one go (it takes 30 s), at pauses where
 * there are any. Shorter than that, it stays whole.
 */
export function splitAtPauses(pcm: Float32Array, sampleRate = STREAM_SAMPLE_RATE): Float32Array[] {
  const max = Math.round(MAX_UNSETTLED_SEC * sampleRate), pieces: Float32Array[] = [];
  let rest = pcm;
  while (rest.length > max) {
    const cut = findSettlePoint(rest.subarray(0, max), sampleRate) ?? max;
    pieces.push(rest.subarray(0, cut));
    rest = rest.subarray(cut);
  }
  if (rest.length) pieces.push(rest);
  return pieces;
}

/**
 * Picks a sample offset inside `unsettled` to settle permanently, or null if not ready.
 * - Requires at least 8 s of unsettled audio.
 * - Prefers the latest quiet pause of at least 0.6 s (at least 2 s in).
 * - If 24 s pass without a 0.6 s pause, cuts at the quietest 200 ms spot after 8 s.
 */
export function findSettlePoint(unsettled: Float32Array, sampleRate = STREAM_SAMPLE_RATE): number | null {
  const minSamples = Math.round(MIN_SETTLE_SEC * sampleRate);
  if (unsettled.length < minSamples) return null;

  const frameLen = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const numFrames = Math.floor(unsettled.length / frameLen);
  const pauseFrames = Math.max(1, Math.round((PAUSE_SEC * 1000) / FRAME_MS));
  const minCutFrame = Math.floor((MIN_CUT_SEC * 1000) / FRAME_MS);

  const rms = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    rms[i] = frameRms(unsettled, i * frameLen, frameLen);
  }

  const quietBelow = quietLevel(rms);

  // Find the latest quiet run >= 0.6 s whose cut point is at least 2 s in.
  let bestCut: number | null = null;
  let runStart = -1;
  for (let i = 0; i <= numFrames; i++) {
    const quiet = i < numFrames && rms[i]! < quietBelow;
    if (quiet) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      const runLen = i - runStart;
      if (runLen >= pauseFrames) {
        // If the pause reaches the very end, settle everything up to now; otherwise cut at its midpoint.
        const cutFrame = i === numFrames ? numFrames : Math.floor((runStart + i) / 2);
        if (cutFrame >= minCutFrame) {
          bestCut = i === numFrames ? unsettled.length : cutFrame * frameLen;
        }
      }
      runStart = -1;
    }
  }
  if (bestCut !== null) return bestCut;

  // Fallback: after 24 s without a pause, cut at the quietest 200 ms dip in [8 s, end - 0.5 s].
  const maxSamples = Math.round(MAX_UNSETTLED_SEC * sampleRate);
  if (unsettled.length < maxSamples) return null;

  const smoothFrames = Math.max(1, Math.round(200 / FRAME_MS));
  const searchStart = Math.floor((MIN_SETTLE_SEC * 1000) / FRAME_MS);
  const searchEnd = Math.max(searchStart + 1, numFrames - Math.floor(500 / FRAME_MS) - smoothFrames);
  let quietestFrame = searchStart;
  let quietestAvg = Infinity;
  for (let i = searchStart; i <= searchEnd; i++) {
    let sum = 0;
    for (let k = 0; k < smoothFrames; k++) sum += rms[i + k]!;
    const avg = sum / smoothFrames;
    if (avg < quietestAvg) {
      quietestAvg = avg;
      quietestFrame = i + Math.floor(smoothFrames / 2);
    }
  }
  return Math.min(unsettled.length, quietestFrame * frameLen);
}

/** Joins two transcript pieces cleanly, without adding a space between Chinese/Japanese pieces. */
export function joinTranscripts(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;

  const lastChar = Array.from(left).at(-1) ?? "";
  const firstChar = Array.from(right)[0] ?? "";
  if ((CJK_OR_KANA.test(lastChar) && CJK_OR_KANA.test(firstChar)) || /^[.,!?;:)\]}]/.test(right)) {
    return left + right;
  }
  return `${left} ${right}`;
}
