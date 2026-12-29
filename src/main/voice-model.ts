// Downloads, verifies, stores, and serves the pinned local Whisper speech model inside userData.
// Pure Node (no Electron import) so it can be unit-tested directly.

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VOICE_MODEL, type VoiceModelFile, type VoiceModelSpec, type VoiceModelState } from "@shared/voice";

export interface VoiceModelStoreOptions {
  spec?: VoiceModelSpec;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  onState?: (state: VoiceModelState) => void;
}

const DEFAULT_HOST = "https://huggingface.co";

function isAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || err.name === "CanceledError";
}

function fileUrl(baseUrl: string, spec: VoiceModelSpec, relPath: string): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/${spec.repo}/resolve/${spec.revision}/${relPath}`);
  if (url.protocol !== "https:") {
    throw new Error(`Speech model downloads must use HTTPS (got ${url.protocol}).`);
  }
  return url.toString();
}

async function hashFile(filePath: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      bytes += buf.byteLength;
      hash.update(buf);
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return { bytes, sha256: hash.digest("hex") };
}

/** Removes any leftover temporary download files inside a directory tree. */
async function cleanTempFiles(dir: string): Promise<void> {
  if (!existsSync(dir)) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries.map(async (entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await cleanTempFiles(full);
    else if (entry.name.includes(".tmp-")) await rm(full, { force: true }).catch(() => {});
  }));
}

export class VoiceModelStore {
  readonly modelDir: string;
  readonly spec: VoiceModelSpec;
  private readonly allowlist: Map<string, VoiceModelFile>;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly onState?: (state: VoiceModelState) => void;
  private active: { controller: AbortController; promise: Promise<VoiceModelState> } | null = null;
  private lastState: VoiceModelState;

  constructor(rootDir: string, options: VoiceModelStoreOptions = {}) {
    this.spec = options.spec ?? VOICE_MODEL;
    this.modelDir = join(rootDir, this.spec.id);
    this.allowlist = new Map(this.spec.files.map((f) => [f.path, f]));
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.baseUrl = options.baseUrl ?? DEFAULT_HOST;
    this.onState = options.onState;
    this.lastState = this.computeDiskState();
  }

  private computeDiskState(): VoiceModelState {
    let installedBytes = 0;
    let complete = true;
    for (const file of this.spec.files) {
      const full = join(this.modelDir, file.path);
      try {
        const st = statSync(full);
        if (!st.isFile() || st.size !== file.bytes) { complete = false; break; }
        installedBytes += st.size;
      } catch {
        complete = false;
        break;
      }
    }
    return {
      status: complete ? "installed" : "not-installed",
      installedBytes: complete ? installedBytes : 0,
      totalBytes: this.spec.totalBytes,
      downloadedBytes: complete ? installedBytes : 0,
    };
  }

  private emit(next: VoiceModelState): VoiceModelState {
    this.lastState = next;
    this.onState?.(next);
    return next;
  }

  /** Current installation or download state. */
  status(): VoiceModelState {
    if (this.active) return this.lastState;
    if (this.lastState.status === "error") return this.lastState;
    this.lastState = this.computeDiskState();
    return this.lastState;
  }

  /** Downloads all pinned model files over HTTPS, verifying SHA-256 hashes before atomic rename. */
  download(): Promise<VoiceModelState> {
    // Pressed again right after Cancel: start once the cancelled one has cleaned up.
    if (this.active?.controller.signal.aborted) return this.active.promise.then(() => this.download());
    if (this.active) return this.active.promise;
    const disk = this.computeDiskState();
    if (disk.status === "installed") return Promise.resolve(this.emit(disk));

    const controller = new AbortController();
    const promise = this.runDownload(controller).finally(() => {
      if (this.active?.controller === controller) this.active = null;
    });
    this.active = { controller, promise };
    return promise;
  }

  /** Cancels any active download and removes temporary files. */
  cancel(): VoiceModelState {
    if (this.active) {
      this.active.controller.abort();
    }
    void cleanTempFiles(this.modelDir);
    return this.emit(this.computeDiskState());
  }

  /** Removes the installed model files from disk. */
  async remove(): Promise<VoiceModelState> {
    if (this.active) {
      const prev = this.active.promise;
      this.active.controller.abort();
      await prev.catch(() => {});
    }
    await rm(this.modelDir, { recursive: true, force: true });
    return this.emit(this.computeDiskState());
  }

  /** Reads an allowlisted model file from disk for the Web Worker. */
  async readFile(relPath: string): Promise<Uint8Array> {
    const entry = this.allowlist.get(relPath);
    if (!entry) throw new Error(`Unknown speech model file: ${relPath}`);
    const full = join(this.modelDir, entry.path);
    try {
      const st = await stat(full);
      if (!st.isFile() || st.size !== entry.bytes) {
        throw new Error("The speech model is incomplete. Re-download it to use voice typing.");
      }
      const buf = await readFile(full);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new Error("The speech model isn't installed yet.");
      }
      throw err;
    }
  }

  private async runDownload(controller: AbortController): Promise<VoiceModelState> {
    const { signal } = controller;
    await mkdir(this.modelDir, { recursive: true });
    await cleanTempFiles(this.modelDir);

    let completedBytes = 0;
    this.emit({
      status: "downloading",
      installedBytes: 0,
      totalBytes: this.spec.totalBytes,
      downloadedBytes: 0,
    });

    try {
      for (const file of this.spec.files) {
        if (signal.aborted) break;
        const dest = join(this.modelDir, file.path);
        await mkdir(dirname(dest), { recursive: true });

        // Skip any file that is already on disk with the exact expected size and SHA-256.
        if (existsSync(dest)) {
          try {
            const existing = await hashFile(dest);
            if (existing.bytes === file.bytes && existing.sha256 === file.sha256) {
              completedBytes += file.bytes;
              this.emit({
                status: "downloading",
                installedBytes: 0,
                totalBytes: this.spec.totalBytes,
                downloadedBytes: completedBytes,
                currentFile: file.path,
              });
              continue;
            }
          } catch {
            // Re-download corrupted or unreadable file.
          }
          await rm(dest, { force: true }).catch(() => {});
        }

        await this.downloadOne(file, dest, completedBytes, signal);
        completedBytes += file.bytes;
        this.emit({
          status: "downloading",
          installedBytes: 0,
          totalBytes: this.spec.totalBytes,
          downloadedBytes: completedBytes,
          currentFile: file.path,
        });
      }

      if (signal.aborted) {
        await cleanTempFiles(this.modelDir);
        return this.emit(this.computeDiskState());
      }

      const finalState = this.computeDiskState();
      if (finalState.status !== "installed") {
        throw new Error("Some speech model files are missing after download. Try again.");
      }
      return this.emit(finalState);
    } catch (err) {
      await cleanTempFiles(this.modelDir);
      if (signal.aborted || isAbortError(err)) {
        return this.emit(this.computeDiskState());
      }
      const message = err instanceof Error ? err.message : String(err);
      return this.emit({
        status: "error",
        installedBytes: 0,
        totalBytes: this.spec.totalBytes,
        downloadedBytes: completedBytes,
        error: message,
      });
    }
  }

  private async downloadOne(file: VoiceModelFile, dest: string, completedBefore: number, signal: AbortSignal): Promise<void> {
    const url = fileUrl(this.baseUrl, this.spec, file.path);
    const tmp = `${dest}.tmp-${randomUUID()}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal, redirect: "follow" });
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw err;
      throw new Error("Couldn't reach Hugging Face to download the speech model. Check your connection and try again.");
    }

    if (res.url && !res.url.startsWith("https://")) {
      throw new Error("Speech model download redirected off HTTPS.");
    }
    if (!res.ok) {
      throw new Error(`Couldn't download ${file.path} (HTTP ${res.status}). Try again.`);
    }

    const hash = createHash("sha256");
    let received = 0;
    let lastEmit = 0;

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      this.emit({
        status: "downloading",
        installedBytes: 0,
        totalBytes: this.spec.totalBytes,
        downloadedBytes: Math.min(this.spec.totalBytes, completedBefore + received),
        currentFile: file.path,
      });
    };

    emitProgress(true);
    const out = createWriteStream(tmp);
    let streamError: Error | null = null;
    out.on("error", (err) => { streamError = err; });
    const writeChunk = (chunk: Uint8Array) => {
      if (streamError) return Promise.reject(streamError);
      if (out.write(chunk)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const onDrain = () => { out.off("error", onErr); resolve(); };
        const onErr = (err: Error) => { out.off("drain", onDrain); reject(err); };
        out.once("drain", onDrain);
        out.once("error", onErr);
      });
    };

    try {
      if (res.body) {
        const reader = res.body.getReader();
        try {
          while (true) {
            if (signal.aborted) {
              await reader.cancel().catch(() => {});
              throw Object.assign(new Error("Download cancelled."), { name: "AbortError" });
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            received += value.byteLength;
            if (received > file.bytes) {
              await reader.cancel().catch(() => {});
              throw new Error(`Downloaded file ${file.path} is larger than expected. Checksum failed.`);
            }
            hash.update(value);
            await writeChunk(value);
            emitProgress();
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        received = buf.byteLength;
        if (received > file.bytes) {
          throw new Error(`Downloaded file ${file.path} is larger than expected. Checksum failed.`);
        }
        hash.update(buf);
        await writeChunk(buf);
        emitProgress(true);
      }

      await new Promise<void>((resolve, reject) => {
        out.on("error", reject);
        out.end(resolve);
      });

      if (signal.aborted) {
        throw Object.assign(new Error("Download cancelled."), { name: "AbortError" });
      }

      const digest = hash.digest("hex");
      if (received !== file.bytes || digest !== file.sha256) {
        throw new Error(`Checksum mismatch for ${file.path}. The download may be corrupted; try again.`);
      }

      await rename(tmp, dest);
    } catch (err) {
      out.destroy();
      await rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}
