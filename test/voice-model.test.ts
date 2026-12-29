import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceModelStore } from "../src/main/voice-model";
import type { VoiceModelSpec, VoiceModelState } from "@shared/voice";

const temps: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-zoo-voice-test-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

function sha256(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function makeFixtureSpec() {
  const a = new Uint8Array(new TextEncoder().encode('{"model_type":"whisper"}'));
  const b = new Uint8Array(2048);
  for (let i = 0; i < b.length; i++) b[i] = (i * 31) & 0xff;
  const spec: VoiceModelSpec = {
    id: "test-whisper",
    displayName: "Test Whisper",
    repo: "onnx-community/whisper-base",
    revision: "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c",
    license: "Apache-2.0",
    totalBytes: a.byteLength + b.byteLength,
    files: [
      { path: "config.json", bytes: a.byteLength, sha256: sha256(a) },
      { path: "onnx/encoder_model_quantized.onnx", bytes: b.byteLength, sha256: sha256(b) },
    ],
  };
  return { spec, payloads: new Map<string, Uint8Array<ArrayBuffer>>([["config.json", a], ["onnx/encoder_model_quantized.onnx", b]]) };
}

function listAllFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAllFiles(full));
    else out.push(full);
  }
  return out;
}

describe("VoiceModelStore", () => {
  it("downloads pinned files over HTTPS, verifies SHA-256, renames atomically, and serves them", async () => {
    const root = makeTempDir();
    const { spec, payloads } = makeFixtureSpec();
    const states: VoiceModelState[] = [];
    const seenUrls: string[] = [];

    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      seenUrls.push(url);
      const prefix = `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/`;
      const rel = url.slice(prefix.length);
      const data = payloads.get(rel);
      if (!data) return new Response(null, { status: 404 });
      return new Response(data, { status: 200 });
    }) as unknown as typeof fetch;

    const store = new VoiceModelStore(root, { spec, fetchImpl, onState: (s) => states.push({ ...s }) });
    expect(store.status().status).toBe("not-installed");

    const final = await store.download();
    expect(final.status).toBe("installed");
    expect(final.installedBytes).toBe(spec.totalBytes);
    expect(seenUrls).toEqual([
      `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/config.json`,
      `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/onnx/encoder_model_quantized.onnx`,
    ]);
    expect(states.some((s) => s.status === "downloading")).toBe(true);
    expect(listAllFiles(store.modelDir).some((p) => p.includes(".tmp-"))).toBe(false);

    const readBack = await store.readFile("config.json");
    expect(new TextDecoder().decode(readBack)).toBe('{"model_type":"whisper"}');
    await expect(store.readFile("../outside")).rejects.toThrow("Unknown speech model file");

    const afterRemove = await store.remove();
    expect(afterRemove.status).toBe("not-installed");
    expect(existsSync(store.modelDir)).toBe(false);
  });

  it("rejects a SHA-256 hash mismatch and cleans up temporary files without saving corrupt data", async () => {
    const root = makeTempDir();
    const { spec, payloads } = makeFixtureSpec();

    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("config.json")) return new Response(payloads.get("config.json")!, { status: 200 });
      // Same byte length as expected, but corrupted bytes.
      const corrupt = new Uint8Array(payloads.get("onnx/encoder_model_quantized.onnx")!);
      corrupt[0] = (corrupt[0] ?? 0) ^ 0xff;
      return new Response(corrupt, { status: 200 });
    }) as unknown as typeof fetch;

    const store = new VoiceModelStore(root, { spec, fetchImpl });
    const result = await store.download();

    expect(result.status).toBe("error");
    expect(result.error).toMatch(/checksum mismatch/i);
    expect(existsSync(join(store.modelDir, "onnx/encoder_model_quantized.onnx"))).toBe(false);
    expect(listAllFiles(store.modelDir).some((p) => p.includes(".tmp-"))).toBe(false);
  });

  it("cancels an in-flight download, aborts fetch, deletes temp files, and returns to not-installed", async () => {
    const root = makeTempDir();
    const { spec, payloads } = makeFixtureSpec();

    let startedSecond!: () => void;
    const secondStarted = new Promise<void>((r) => { startedSecond = r; });

    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("config.json")) return new Response(payloads.get("config.json")!, { status: 200 });
      const data = payloads.get("onnx/encoder_model_quantized.onnx")!;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(data.subarray(0, 256));
          startedSecond();
          init?.signal?.addEventListener("abort", () => {
            controller.error(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    const store = new VoiceModelStore(root, { spec, fetchImpl });
    const dl = store.download();
    await secondStarted;

    store.cancel();
    const result = await dl;

    expect(result.status).toBe("not-installed");
    expect(store.status().status).toBe("not-installed");
    expect(existsSync(join(store.modelDir, "onnx/encoder_model_quantized.onnx"))).toBe(false);
    expect(listAllFiles(store.modelDir).some((p) => p.includes(".tmp-"))).toBe(false);
  });

  it("retries cleanly after a failure and reuses already-verified files", async () => {
    const root = makeTempDir();
    const { spec, payloads } = makeFixtureSpec();
    let attemptsForEncoder = 0;
    let attemptsForConfig = 0;

    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("config.json")) {
        attemptsForConfig++;
        return new Response(payloads.get("config.json")!, { status: 200 });
      }
      attemptsForEncoder++;
      if (attemptsForEncoder === 1) {
        return new Response(null, { status: 503 });
      }
      return new Response(payloads.get("onnx/encoder_model_quantized.onnx")!, { status: 200 });
    }) as unknown as typeof fetch;

    const store = new VoiceModelStore(root, { spec, fetchImpl });
    const first = await store.download();
    expect(first.status).toBe("error");
    expect(first.error).toMatch(/503/);

    const retry = await store.download();
    expect(retry.status).toBe("installed");
    expect(retry.installedBytes).toBe(spec.totalBytes);
    // config.json already matched its SHA-256 on disk, so retry did not need to re-download it.
    expect(attemptsForConfig).toBe(1);
    expect(attemptsForEncoder).toBe(2);
  });

  it("refuses non-HTTPS download URLs", async () => {
    const root = makeTempDir();
    const { spec } = makeFixtureSpec();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const store = new VoiceModelStore(root, { spec, fetchImpl, baseUrl: "http://example.com" });

    const res = await store.download();
    expect(res.status).toBe("error");
    expect(res.error).toMatch(/HTTPS/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("downloads when asked again right after Cancel", async () => {
    const { spec, payloads } = makeFixtureSpec();
    let hold = true;
    const store = new VoiceModelStore(makeTempDir(), { spec, fetchImpl: (async (url: string, o: RequestInit) => {
      if (hold) { hold = false; return new Promise((_r, reject) => o.signal!.addEventListener("abort", () => reject(Object.assign(new Error("x"), { name: "AbortError" })))); }
      return new Response(payloads.get([...payloads.keys()].find((k) => String(url).endsWith(k))!));
    }) as unknown as typeof fetch });
    const first = store.download();
    await vi.waitFor(() => expect(hold).toBe(false));
    store.cancel();
    expect((await store.download()).status).toBe("installed");
    expect((await first).status).toBe("not-installed");
  });
});
