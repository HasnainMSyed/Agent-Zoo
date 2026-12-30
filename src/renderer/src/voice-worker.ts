// Dedicated Web Worker for offline speech-to-text using Whisper (ONNX Runtime Web / WASM).
// Runs entirely off the main UI thread, loads bundled WASM binaries and verified local model files
// supplied by the Electron main process over IPC, and never makes network requests.

import { Tensor, env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { NOBODY_SPEAKS, VOICE_MODEL, noSpeechChance, pickLanguage } from "@shared/voice";

type WorkerInbound =
  | { kind: "init"; ortMjs: ArrayBuffer; ortWasm: ArrayBuffer }
  | { kind: "warm" }
  | { kind: "transcribe"; jobId: number; audio: Float32Array; language?: string; detectLanguage?: boolean; checkSpeech?: boolean }
  | { kind: "modelFile"; reqId: number; data?: ArrayBuffer; error?: string };

type WorkerOutbound =
  | { kind: "ready" }
  | { kind: "readModelFile"; reqId: number; relPath: string }
  | { kind: "result"; jobId: number; text: string; language?: string; silent?: boolean }
  | { kind: "error"; jobId?: number; message: string };

const ctx = self as unknown as {
  postMessage: (msg: WorkerOutbound, transfer?: Transferable[]) => void;
  addEventListener: typeof self.addEventListener;
};

const MODEL_PREFIX = `/models/${VOICE_MODEL.id}/`;
const pendingFiles = new Map<number, { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }>();
let nextReqId = 1;
let initialized = false;
let initPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let mjsBlobUrl: string | null = null;
let wasmBlobUrl: string | null = null;

function requestModelFile(relPath: string): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reqId = nextReqId++;
    pendingFiles.set(reqId, { resolve, reject });
    ctx.postMessage({ kind: "readModelFile", reqId, relPath });
  });
}

function contentTypeFor(relPath: string): string {
  if (relPath.endsWith(".json")) return "application/json";
  if (relPath.endsWith(".onnx")) return "application/octet-stream";
  return "application/octet-stream";
}

function configureOfflineEnv(ortMjs: ArrayBuffer, ortWasm: ArrayBuffer): void {
  if (initialized) return;
  initialized = true;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = "/models/";
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useCustomCache = false;
  env.useWasmCache = false;

  // Serve the bundled ONNX Runtime Web WASM runtime from local Blob URLs + ArrayBuffer (no CDN).
  mjsBlobUrl = URL.createObjectURL(new Blob([ortMjs], { type: "text/javascript" }));
  wasmBlobUrl = URL.createObjectURL(new Blob([ortWasm], { type: "application/wasm" }));
  if (env.backends.onnx?.wasm) {
    // Several cores make live words come faster; the rest stay free for the agents.
    env.backends.onnx.wasm.numThreads = typeof SharedArrayBuffer === "undefined" ? 1 : Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2)));
    env.backends.onnx.wasm.proxy = false;
    env.backends.onnx.wasm.wasmBinary = ortWasm;
    env.backends.onnx.wasm.wasmPaths = { mjs: mjsBlobUrl, wasm: wasmBlobUrl };
  }

  // Intercept every model file fetch so Transformers.js reads only our verified files from userData.
  env.fetch = async (input: string | URL): Promise<Response> => {
    const raw = typeof input === "string" ? input : input.toString();
    const idx = raw.indexOf(MODEL_PREFIX);
    if (idx === -1) {
      return new Response(null, { status: 404, statusText: "Not Found" });
    }
    const relPath = raw.slice(idx + MODEL_PREFIX.length);
    try {
      const buf = await requestModelFile(relPath);
      return new Response(buf, {
        status: 200,
        headers: {
          "content-type": contentTypeFor(relPath),
          "content-length": String(buf.byteLength),
        },
      });
    } catch {
      return new Response(null, { status: 404, statusText: "Not Found" });
    }
  };
}

async function getPipeline(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (!initPromise) {
    initPromise = (pipeline as unknown as (
      task: "automatic-speech-recognition",
      model: string,
      opts: Record<string, unknown>,
    ) => Promise<AutomaticSpeechRecognitionPipeline>)("automatic-speech-recognition", VOICE_MODEL.id, {
      dtype: "q8",
      device: "wasm",
      local_files_only: true,
    }).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

/** Whisper Base's id for "nobody is speaking" (<|nocaptions|> in its tokenizer.json). */
const NO_SPEECH_ID = 50_362;

/**
 * The model's first step says two things the library doesn't ask for: which language it hears (the library
 * assumes English), and whether anybody speaks at all. Without the second, Whisper writes down "Thank you."
 * or "I'm going to go to the bathroom." for a pause with only room noise in it.
 */
async function firstImpression(asr: AutomaticSpeechRecognitionPipeline, audio: Float32Array): Promise<{ language?: string; silent: boolean }> {
  const { model, processor } = asr as unknown as {
    model: ((input: Record<string, unknown>) => Promise<{ logits: { data: ArrayLike<number> } }>) & { generation_config: { lang_to_id?: Record<string, number>; decoder_start_token_id: number } };
    processor: (audio: Float32Array) => Promise<{ input_features: unknown }>;
  };
  const { input_features } = await processor(audio.subarray(0, 30 * 16_000));
  const { logits } = await model({ input_features, decoder_input_ids: new Tensor("int64", [BigInt(model.generation_config.decoder_start_token_id)], [1, 1]) });
  const ids = model.generation_config.lang_to_id;
  return {
    language: ids && pickLanguage(Object.entries(ids).map(([token, id]) => [token.replace(/[<|>]/g, ""), logits.data[id] ?? -Infinity]), navigator.language),
    silent: noSpeechChance(logits.data, NO_SPEECH_ID) >= NOBODY_SPEAKS,
  };
}

ctx.addEventListener("message", (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;
  if (msg.kind === "modelFile") {
    const pending = pendingFiles.get(msg.reqId);
    if (!pending) return;
    pendingFiles.delete(msg.reqId);
    if (msg.error || !msg.data) pending.reject(new Error(msg.error || "Couldn't read speech model file."));
    else pending.resolve(msg.data);
    return;
  }

  if (msg.kind === "init") {
    try {
      configureOfflineEnv(msg.ortMjs, msg.ortWasm);
      ctx.postMessage({ kind: "ready" });
    } catch (err) {
      ctx.postMessage({ kind: "error", message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.kind === "warm") { void getPipeline().catch(() => {}); return; } // a real request reports what went wrong

  if (msg.kind === "transcribe") {
    void (async () => {
      try {
        const asr = await getPipeline();
        const detect = !msg.language && msg.detectLanguage !== false;
        const first = detect || msg.checkSpeech ? await firstImpression(asr, msg.audio) : undefined;
        if (first?.silent) { ctx.postMessage({ kind: "result", jobId: msg.jobId, text: "", silent: true }); return; }
        const language = msg.language ?? (detect ? first?.language : undefined);
        const out = await asr(msg.audio, {
          task: "transcribe",
          ...(language ? { language } : {}),
          chunk_length_s: 30,
          stride_length_s: 5,
          return_timestamps: false,
        });
        const text = Array.isArray(out) ? out.map((o) => o.text ?? "").join(" ") : (out?.text ?? "");
        ctx.postMessage({ kind: "result", jobId: msg.jobId, text, language });
      } catch (err) {
        ctx.postMessage({
          kind: "error",
          jobId: msg.jobId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }
});
