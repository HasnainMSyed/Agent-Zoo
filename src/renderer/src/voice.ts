// Voice input for Agent Zoo:
// 1. Local on-computer voice typing in Chat (works offline for Claude, Codex, Grok and Gemini).
// 2. Per-agent live/terminal voice shortcuts kept for Claude (/voice) and Codex (Talk to Codex live).

import type { AgentId } from "@shared/events";

export interface AgentVoice {
  terminal: { label: string; title: string; hint: string; typeOnOpen?: () => Promise<string | undefined> };
}

export const VOICE: Partial<Record<AgentId, AgentVoice>> = {
  // Claude Code's voice is its /voice mode (hold Space to talk), with Claude's own speech service and
  // sign-in. Its chat-side equivalent (the stream-json "dictate" request) is reserved for Anthropic's
  // VS Code extension, so Claude's voice opens in the Terminal view.
  claude: {
    terminal: {
      label: "Talk to Claude",
      title: "Talk to Claude (opens Claude's voice mode in the Terminal view)",
      hint: "Hold Space to talk to Claude, and let go to finish. Chat brings you back to this view.",
      // Voice mode is a setting in Claude Code; "/voice" switches it on when it's off.
      typeOnOpen: async () => ((await window.agents.claudeVoiceOn()) ? undefined : "/voice\r"),
    },
  },
  codex: {
    terminal: {
      label: "Talk to Codex live",
      title: "Open a live voice conversation in the Terminal tab",
      hint: "In a supported Codex session, enter /voice to start talking and /voice stop to finish. Select Chat to return.",
    },
  },
};

export const TARGET_SAMPLE_RATE = 16_000;
export const MAX_RECORDING_MS = 180_000; // 3 minutes max per dictation

export interface DictationHandlers {
  onRecording: (stop: () => void) => void;
  onTranscribing: () => void;
  onLimitReached?: () => void;
}

const SILENCE_MARKERS = /^\s*(\[(?:blank[_ ]audio|silence|inaudible|no[_ ]audio|no[_ ]speech|music)\]|\((?:blank[_ ]audio|silence|inaudible|no[_ ]audio|no[_ ]speech|music)\)|[.\s])*$/i;
const INLINE_SILENCE_TAG = /\[(?:blank[_ ]audio|silence|inaudible|no[_ ]audio|no[_ ]speech)\]|\((?:blank[_ ]audio|silence|inaudible|no[_ ]audio|no[_ ]speech)\)/gi;

/** Removes Whisper silence/non-speech placeholder tags and normalizes whitespace. */
export function cleanTranscript(raw: string): string {
  const cleaned = raw.replace(INLINE_SILENCE_TAG, " ").replace(/\s+/g, " ").trim();
  if (!cleaned || SILENCE_MARKERS.test(cleaned)) return "";
  return cleaned;
}

/** Returns true if a 16 kHz mono PCM clip is too short or quiet to contain speech. */
export function isSpeechSilent(pcm: Float32Array, sampleRate = TARGET_SAMPLE_RATE): boolean {
  if (pcm.length < sampleRate * 0.2) return true;
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i]!);
    if (v > peak) peak = v;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  return peak < 0.008 || rms < 0.0015;
}

/** Formats recording elapsed seconds as M:SS. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function toArrayBufferCopy(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t));
}

function describeMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found on this computer.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "Microphone access was refused. Allow microphone access in your system settings and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Couldn't open the microphone. Another app may be using it.";
  }
  if (name === "OverconstrainedError") {
    return "Your microphone doesn't support recording in this format.";
  }
  return "Couldn't access the microphone. Check your microphone and system permissions.";
}

/** Decodes an in-memory audio Blob into 16 kHz mono Float32 PCM (never touches disk). */
async function decodeTo16kMono(blob: Blob): Promise<Float32Array> {
  const raw = await blob.arrayBuffer();
  if (!raw.byteLength) return new Float32Array(0);
  const audioCtx = new AudioContext();
  try {
    const decoded = await audioCtx.decodeAudioData(raw);
    const frameCount = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return new Float32Array(rendered.getChannelData(0));
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

type WorkerInbound =
  | { kind: "ready" }
  | { kind: "readModelFile"; reqId: number; relPath: string }
  | { kind: "result"; jobId: number; text: string }
  | { kind: "error"; jobId?: number; message: string };

class SpeechWorkerClient {
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  /** Ends the wait for a worker that is stopped while it starts. */
  private giveUp: ((err: Error) => void) | null = null;
  private nextJobId = 1;
  private activeJob: { jobId: number; resolve: (text: string) => void; reject: (err: Error) => void } | null = null;

  private ensureWorker(): Promise<void> {
    if (this.worker && this.readyPromise) return this.readyPromise;
    const worker = new Worker(new URL("./voice-worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;

    const ready = new Promise<void>((resolve, reject) => {
      this.giveUp = reject;
      const onError = (e: ErrorEvent) => {
        const err = new Error(e.message || "The speech worker failed to start.");
        this.failAll(err);
        this.reset();
        reject(err);
      };
      worker.addEventListener("error", onError);
      worker.addEventListener("message", (event: MessageEvent<WorkerInbound>) => {
        const msg = event.data;
        if (msg.kind === "ready") {
          resolve();
          return;
        }
        if (msg.kind === "readModelFile") {
          void window.agents.voice.readModelFile(msg.relPath).then(
            (bytes) => {
              if (this.worker !== worker) return;
              const buf = toArrayBufferCopy(bytes);
              worker.postMessage({ kind: "modelFile", reqId: msg.reqId, data: buf }, [buf]);
            },
            (err) => {
              if (this.worker !== worker) return;
              const message = err instanceof Error ? err.message : String(err);
              worker.postMessage({ kind: "modelFile", reqId: msg.reqId, error: message });
            },
          );
          return;
        }
        if (msg.kind === "result") {
          if (this.activeJob?.jobId === msg.jobId) {
            const job = this.activeJob;
            this.activeJob = null;
            job.resolve(msg.text);
          }
          return;
        }
        if (msg.kind === "error") {
          const err = new Error(msg.message || "Couldn't transcribe speech.");
          if (msg.jobId !== undefined && this.activeJob?.jobId === msg.jobId) {
            const job = this.activeJob;
            this.activeJob = null;
            job.reject(err);
          } else if (msg.jobId === undefined) {
            this.failAll(err);
            reject(err);
          }
        }
      });

      void Promise.all([
        window.agents.voice.readRuntimeFile("ort-wasm-simd-threaded.mjs"),
        window.agents.voice.readRuntimeFile("ort-wasm-simd-threaded.wasm"),
      ]).then(
        ([mjsBytes, wasmBytes]) => {
          if (this.worker !== worker) return;
          const ortMjs = toArrayBufferCopy(mjsBytes);
          const ortWasm = toArrayBufferCopy(wasmBytes);
          worker.postMessage({ kind: "init", ortMjs, ortWasm }, [ortMjs, ortWasm]);
        },
        (err) => {
          const wrapped = err instanceof Error ? err : new Error(String(err));
          this.reset();
          reject(wrapped);
        },
      );
    });

    this.readyPromise = ready;
    return ready;
  }

  private failAll(err: Error) {
    if (this.activeJob) {
      const job = this.activeJob;
      this.activeJob = null;
      job.reject(err);
    }
  }

  /** Terminates the worker immediately, freeing model memory and stopping any in-flight work. */
  reset(): void {
    const old = this.worker;
    this.worker = null;
    this.readyPromise = null;
    const cancelled = Object.assign(new Error("Voice typing was cancelled."), { name: "AbortError" });
    this.failAll(cancelled);
    this.giveUp?.(cancelled);
    this.giveUp = null;
    old?.terminate();
  }

  async transcribe(pcm: Float32Array, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    await this.ensureWorker();
    signal.throwIfAborted();
    const worker = this.worker;
    if (!worker) throw new Error("The speech engine isn't ready. Try again.");

    const jobId = this.nextJobId++;
    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        // Stop CPU work immediately when the user cancels mid-transcription.
        this.reset();
        reject(Object.assign(new Error("Voice typing was cancelled."), { name: "AbortError" }));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.activeJob = {
        jobId,
        resolve: (text) => { signal.removeEventListener("abort", onAbort); resolve(text); },
        reject: (err) => { signal.removeEventListener("abort", onAbort); reject(err); },
      };
      const copy = new Float32Array(pcm);
      worker.postMessage({ kind: "transcribe", jobId, audio: copy }, [copy.buffer]);
    });
  }
}

const speechWorker = new SpeechWorkerClient();

/** Drops the cached speech worker (called when the user removes the speech model in Settings). */
export function resetVoiceWorker(): void {
  speechWorker.reset();
}

/** Transcribes a 16 kHz mono Float32Array offline in the Web Worker. */
export async function transcribePcm(pcm: Float32Array, signal: AbortSignal): Promise<string> {
  if (isSpeechSilent(pcm)) {
    throw new Error("No speech was heard. Try speaking closer to the microphone.");
  }
  const raw = await speechWorker.transcribe(pcm, signal);
  const text = cleanTranscript(raw);
  if (!text) {
    throw new Error("No speech was heard. Try again.");
  }
  return text;
}

/** Records from the microphone in memory, stops cleanly, and transcribes offline in the Web Worker. */
export async function dictateLocal(signal: AbortSignal, handlers: DictationHandlers): Promise<string> {
  signal.throwIfAborted();

  const access = await window.agents.voice.micAccess();
  signal.throwIfAborted();
  if (access === "denied" || access === "restricted") {
    throw new Error("Microphone access is off. Allow Agent Zoo in System Settings → Privacy & Security → Microphone.");
  }

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error("Microphone recording isn't available in this window.");
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (err) {
    throw new Error(describeMicError(err));
  }

  let recording: Blob;
  try {
    signal.throwIfAborted();
    const mimeType = pickRecorderMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };

    recorder.start(250);
    const timer = setTimeout(() => {
      handlers.onLimitReached?.();
      stop();
    }, MAX_RECORDING_MS);
    signal.addEventListener("abort", stop, { once: true });
    try {
      recording = await new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType ?? (recorder.mimeType || "audio/webm") }));
        recorder.onerror = () => reject(new Error("The microphone stopped recording. Try again."));
        handlers.onRecording(stop);
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      stop();
    }
  } finally {
    // Always release the microphone immediately before transcribing or on cancel.
    stream.getTracks().forEach((track) => track.stop());
  }

  signal.throwIfAborted();
  handlers.onTranscribing();

  let pcm: Float32Array;
  try {
    pcm = await decodeTo16kMono(recording);
  } catch {
    throw new Error("No speech was heard. Try speaking a bit longer.");
  }
  signal.throwIfAborted();
  return transcribePcm(pcm, signal);
}
