// The Files pane: browse, view and edit files inside a session's folder. Every path is relative to
// that folder and is refused if it points outside it (including through a symlink).

import { constants } from "node:fs";
import { copyFile, cp, link, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MEDIA_EXT, type LocalMediaResult, type MediaKind, type RemoteMediaResult } from "@shared/media";

export interface FileEntry { name: string; dir: boolean }
export interface ImportResult {
  added: { rel: string; dir: boolean }[];
  failed: { name: string; reason: string }[];
}
export type FileContent =
  | { kind: "text"; text: string; mtime: number; size: number }
  | { kind: "image"; dataUrl: string; mtime: number; size: number }
  | { kind: "binary" | "too-big"; mtime: number; size: number };

const TEXT_MAX = 2 * 1024 * 1024;
const IMAGE_MAX = 8 * 1024 * 1024;
const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".bmp": "image/bmp" };
/** Folders that are big, generated, or private to a tool: listed last (the page dims them). */
const HEAVY = new Set([".git", "node_modules", "dist", "out", "build", ".next", "target", "__pycache__", ".venv", "venv"]);

/** Resolves a path inside root; throws if it would leave root. */
export async function inside(root: string, rel: string): Promise<string> {
  if (typeof rel !== "string" || rel.includes("\0")) throw new Error("Bad path.");
  const realRoot = await realpath(root);
  const full = resolve(realRoot, rel || ".");
  let real: string;
  try { real = await realpath(full); }
  catch { real = join(await realpath(dirname(full)), basename(full)); } // not there yet: check the folder it would go in
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error("That file is outside this session's folder.");
  return real;
}

export async function listDir(root: string, rel: string): Promise<FileEntry[]> {
  const dir = await inside(root, rel);
  const out: FileEntry[] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    let isDir = d.isDirectory();
    if (d.isSymbolicLink()) { try { isDir = (await stat(join(dir, d.name))).isDirectory(); } catch { continue; } }
    out.push({ name: d.name, dir: isDir });
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || Number(HEAVY.has(a.name)) - Number(HEAVY.has(b.name))
    || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export async function fileStat(root: string, rel: string): Promise<{ mtime: number; size: number } | null> {
  try { const st = await stat(await inside(root, rel)); return { mtime: st.mtimeMs, size: st.size }; } catch { return null; }
}

export async function readFileFor(root: string, rel: string): Promise<FileContent> {
  const path = await inside(root, rel);
  const st = await stat(path);
  if (st.isDirectory()) throw new Error("That's a folder.");
  const base = { mtime: st.mtimeMs, size: st.size };
  const mime = IMAGES[extname(path).toLowerCase()];
  if (mime) {
    if (st.size > IMAGE_MAX) return { kind: "too-big", ...base };
    return { kind: "image", dataUrl: `data:${mime};base64,${(await readFile(path)).toString("base64")}`, ...base };
  }
  if (st.size > TEXT_MAX) return { kind: "too-big", ...base };
  const buf = await readFile(path);
  if (buf.subarray(0, 8000).includes(0)) return { kind: "binary", ...base };
  return { kind: "text", text: buf.toString("utf8"), ...base };
}

/** Saves text; refuses when the file changed on disk since it was opened (expectMtime), unless that's left out. */
export async function writeFileFor(root: string, rel: string, text: string, expectMtime?: number): Promise<{ mtime: number }> {
  if (typeof text !== "string" || text.length > TEXT_MAX * 2) throw new Error("That's too much text to save.");
  const path = await inside(root, rel);
  if (expectMtime !== undefined) {
    const now = await stat(path).then((s) => s.mtimeMs, () => undefined);
    if (now !== undefined && Math.abs(now - expectMtime) > 1) throw new Error("CHANGED_ON_DISK");
  }
  await writeFile(path, text, "utf8");
  return { mtime: (await stat(path)).mtimeMs };
}

const WIN_BAD = /[<>:"|?*\x00-\x1f]/;
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** Checks a single file or folder name; throws a plain message when it isn't allowed. */
export function checkName(name: string, win = process.platform === "win32"): void {
  if (typeof name !== "string" || !name.trim()) throw new Error("Enter a name.");
  if (name === "." || name === ".." || name.includes("\0")) throw new Error("That name isn't allowed.");
  if (name.includes("/") || name.includes("\\")) throw new Error("Names can't include slashes.");
  if (win) {
    if (WIN_BAD.test(name)) throw new Error('Names can\'t include < > : " | ? *.');
    if (WIN_RESERVED.test(name)) throw new Error("That name is reserved by Windows.");
    if (/[. ]$/.test(name)) throw new Error("Names can't end with a dot or space.");
  }
}

/** Creates an empty file (wx) or a folder (non-recursive) inside dirRel. */
export async function createEntry(root: string, dirRel: string, name: string, isDir: boolean): Promise<{ rel: string; dir: boolean }> {
  checkName(name);
  const realRoot = await realpath(root);
  const dir = await inside(root, dirRel);
  const st = await stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error("That's not a folder.");
  const target = await inside(root, dirRel ? `${dirRel}/${name}` : name);
  try {
    if (isDir) await mkdir(target);
    else await writeFile(target, "", { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Something with that name already exists.");
    throw err;
  }
  return { rel: relative(realRoot, target).split(sep).join("/"), dir: Boolean(isDir) };
}

function splitName(name: string, isDir: boolean): [string, string] {
  if (isDir) return [name, ""];
  const ext = extname(name);
  return ext && ext !== "." ? [name.slice(0, -ext.length), ext] : [name, ""];
}

function sameOrUnder(child: string, parent: string): boolean {
  const [c, p] = process.platform === "win32" ? [child.toLowerCase(), parent.toLowerCase()] : [child, parent];
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

function friendlyError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "That file couldn't be found.";
  if (code === "EACCES" || code === "EPERM") return "Permission denied.";
  return err instanceof Error ? err.message : String(err);
}

async function freeTarget(root: string, dirRel: string, dir: string, baseName: string, isDir: boolean): Promise<string> {
  const [stem, ext] = splitName(baseName, isDir);
  for (let n = 1; n < 10_000; n++) {
    const name = n === 1 ? baseName : `${stem} (${n})${ext}`;
    // Check with lstat so even a broken or outside-pointing symlink counts as taken.
    const taken = await lstat(join(dir, name)).then(() => true, (e: NodeJS.ErrnoException) => e.code !== "ENOENT");
    if (taken) continue;
    return inside(root, dirRel ? `${dirRel}/${name}` : name);
  }
  throw new Error("Too many copies with that name.");
}

/** Copies external files or folders into dirRel without overwriting; keeps symlinks as symlinks. */
export async function importInto(root: string, dirRel: string, sources: unknown): Promise<ImportResult> {
  if (!Array.isArray(sources) || sources.some((s) => typeof s !== "string" || !s || s.includes("\0") || !isAbsolute(s))) {
    throw new Error("Expected full file paths.");
  }
  const realRoot = await realpath(root);
  const dir = await inside(root, dirRel);
  const dirSt = await stat(dir).catch(() => null);
  if (!dirSt?.isDirectory()) throw new Error("That's not a folder.");

  const added: { rel: string; dir: boolean }[] = [];
  const failed: { name: string; reason: string }[] = [];

  for (const src of sources) {
    const baseName = basename(src);
    const label = baseName || src;
    try {
      checkName(baseName);
      const lst = await lstat(src);
      const isLink = lst.isSymbolicLink();
      const isDir = !isLink && lst.isDirectory();
      if (isDir) {
        const realSrc = await realpath(src);
        if (sameOrUnder(dir, realSrc)) throw new Error("Can't copy a folder into itself.");
      }
      const dest = await freeTarget(root, dirRel, dir, baseName, isDir);
      if (isLink) {
        await symlink(await readlink(src), dest);
      } else if (isDir) {
        await cp(src, dest, { recursive: true, force: false, errorOnExist: true, dereference: false, verbatimSymlinks: true });
      } else {
        await copyFile(src, dest, constants.COPYFILE_EXCL);
      }
      added.push({ rel: relative(realRoot, dest).split(sep).join("/"), dir: isDir });
    } catch (err) {
      failed.push({ name: label, reason: friendlyError(err) });
    }
  }
  return { added, failed };
}

const isGit = (part: string) => part.toLowerCase() === ".git";

/** The entry itself for a rename or move: its folder is resolved and checked, but the last part is not,
 *  so a symbolic link is handled as a link and what it points to is left alone. */
async function entryAt(root: string, rel: string) {
  if (typeof rel !== "string" || rel.includes("\0")) throw new Error("Bad path.");
  const realRoot = await realpath(root);
  const full = resolve(realRoot, rel || ".");
  if (full === realRoot) throw new Error("The project's top folder can't be renamed or moved.");
  const parent = await inside(root, relative(realRoot, dirname(full)) || "");
  const path = join(parent, basename(full));
  if (relative(realRoot, path).split(sep).some(isGit)) throw new Error("The .git folder can't be renamed or moved.");
  const st = await lstat(path, { bigint: true }).catch(() => { throw new Error("That file couldn't be found."); });
  return { realRoot, parent, path, st, name: basename(full) };
}

/** Renames without ever replacing something else; a change in upper/lower case only is allowed. */
async function relocate(from: Awaited<ReturnType<typeof entryAt>>, dir: string, name: string): Promise<void> {
  const dest = join(dir, name);
  const taken = () => new Error(`Something named "${name}" already exists there.`);
  const there = await lstat(dest, { bigint: true }).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
  try {
    if (there) {
      // On a disk that ignores case, "a" and "A" are one entry: it's listed under its old spelling only.
      const itself = dir === from.parent && name.toLowerCase() === from.name.toLowerCase()
        && there.ino === from.st.ino && there.dev === from.st.dev && !(await readdir(dir)).includes(name);
      if (!itself) throw taken();
      const temp = join(dir, `.zoo-rename-${process.pid}-${Date.now()}`);
      await rename(from.path, temp);
      try { await rename(temp, dest); }
      catch (err) { await rename(temp, from.path); throw err; }
      return;
    }
    // A hard link fails if the name appeared in the meantime, where rename would replace the file.
    if (from.st.isFile()) {
      try {
        await link(from.path, dest);
        await unlink(from.path).catch(async (err) => { await unlink(dest); throw err; });
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST") throw taken();
        if (code === "EACCES") throw err; // otherwise: this disk has no hard links
      }
    }
    await rename(from.path, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ENOTEMPTY") throw taken();
    if (code === "EINVAL") throw new Error("A folder can't be moved into itself.");
    if (code === "EXDEV") throw new Error("That folder is on another disk, so it can't be moved there.");
    if (code === "EBUSY") throw new Error("It's being used by another program.");
    throw new Error(friendlyError(err));
  }
}

/** Gives a file or folder a new name in the same folder. */
export async function renameEntry(root: string, rel: string, name: string): Promise<void> {
  checkName(name);
  if (isGit(name)) throw new Error("The name .git is kept for Git.");
  const from = await entryAt(root, rel);
  if (name !== from.name) await relocate(from, from.parent, name);
}

/** Moves a file or folder into another folder of the project, keeping its name. */
export async function moveEntry(root: string, rel: string, dirRel: string): Promise<void> {
  const from = await entryAt(root, rel);
  const dir = await inside(root, dirRel);
  if (!(await stat(dir).catch(() => null))?.isDirectory()) throw new Error("That's not a folder.");
  if (relative(from.realRoot, dir).split(sep).some(isGit)) throw new Error("Things can't be moved into the .git folder.");
  if (dir === from.parent) return;
  if (from.st.isDirectory() && sameOrUnder(dir, from.path)) throw new Error("A folder can't be moved into itself.");
  await relocate(from, dir, from.name);
}

/** The paths in a Linux file manager's "copied files" clipboard text: "copy" or "cut", then one file URL a line.
 *  A cut is pasted as a copy too: the originals are never removed. */
export function copiedFiles(text: string): string[] {
  return text.split(/[\r\n\0]+/).flatMap((line) => {
    try { return line.startsWith("file://") ? [fileURLToPath(line)] : []; } catch { return []; }
  });
}

export const MEDIA_LIMITS: Record<MediaKind, number> = {
  image: 10 * 1024 * 1024,
  audio: 32 * 1024 * 1024,
  video: 50 * 1024 * 1024,
  pdf: 200 * 1024 * 1024,
};

/** Converts a local media reference (relative path, absolute path, or file:// URL) into an OS path candidate. */
function normalizeLocalRef(ref: string): string | null {
  if (typeof ref !== "string") return null;
  const trimmed = ref.trim();
  if (!trimmed || trimmed.includes("\0") || /[\x00-\x1f]/.test(trimmed)) return null;
  // Never accept non-file URL schemes (http, https, data, javascript, etc.).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    if (!/^file:/i.test(trimmed)) return null;
    try {
      const u = new URL(trimmed);
      if (u.hostname && u.hostname !== "localhost") return null;
      return fileURLToPath(u);
    } catch {
      return null;
    }
  }
  return trimmed.split(/[?#]/, 1)[0] ?? "";
}

/** "//server/share" or "\\\\server\\share": a file on another computer. */
const isNetworkPath = (path: string) => /^[\\/]{2}/.test(path);

/** Resolves a media file strictly inside root (following symlinks via realpath). */
async function resolveExistingMedia(root: string, ref: string): Promise<
  | { ok: true; real: string; rel: string; realRoot: string }
  | { ok: false; kind: "outside" | "not-found" | "unsupported"; reason: string }
> {
  const candidate = normalizeLocalRef(ref);
  if (!candidate) return { ok: false, kind: "unsupported", reason: "That doesn't look like a local file path." };

  const realRoot = await realpath(root);
  const attempts = [candidate];
  try {
    const decoded = decodeURIComponent(candidate);
    if (decoded !== candidate && !decoded.includes("\0") && !/[\x00-\x1f]/.test(decoded)) attempts.push(decoded);
  } catch { /* invalid percent-encoding: only try raw */ }

  let lastNotFound = false;
  for (const rel of attempts) {
    const full = resolve(realRoot, rel);
    // Windows signs in to "\\server\share" as soon as it looks there, so another computer's path is refused unseen.
    if (isNetworkPath(rel) || (isNetworkPath(full) && !isNetworkPath(realRoot))) {
      return { ok: false, kind: "outside", reason: "That file is outside this session's folder." };
    }
    let real: string;
    try {
      real = await realpath(full);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        // Still check if a non-existent lexical path tries to escape root so callers get "outside" instead of "not-found".
        const relLex = relative(realRoot, full);
        if (relLex.startsWith("..") || isAbsolute(relLex)) {
          return { ok: false, kind: "outside", reason: "That file is outside this session's folder." };
        }
        lastNotFound = true;
        continue;
      }
      return { ok: false, kind: "outside", reason: "That file couldn't be opened." };
    }
    if (real !== realRoot && !real.startsWith(realRoot + sep)) {
      return { ok: false, kind: "outside", reason: "That file is outside this session's folder." };
    }
    return { ok: true, real, rel: relative(realRoot, real).split(sep).join("/"), realRoot };
  }

  return lastNotFound
    ? { ok: false, kind: "not-found", reason: "That file couldn't be found." }
    : { ok: false, kind: "outside", reason: "That file is outside this session's folder." };
}

/** Reads the first 5 bytes of a file to verify PDF magic bytes (`%PDF-`). */
async function hasPdfHeader(filePath: string): Promise<boolean> {
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(5);
    const { bytesRead } = await fh.read(buf, 0, 5, 0);
    return bytesRead === 5 && buf.toString("ascii") === "%PDF-";
  } finally {
    await fh.close();
  }
}

/**
 * Safely reads an image, audio, video, or PDF metadata from inside the session's folder.
 * Enforces realpath containment (blocking `..` and symlinks outside root), regular-file checks,
 * MIME allowlist, and per-type size limits. Never exposes `file://` URLs to the renderer.
 */
export async function readMediaFor(root: string, ref: string): Promise<LocalMediaResult> {
  const resolved = await resolveExistingMedia(root, ref);
  if (!resolved.ok) return { kind: resolved.kind, reason: resolved.reason };

  const ext = extname(resolved.real).toLowerCase();
  const info = MEDIA_EXT[ext];
  if (!info) return { kind: "unsupported", reason: "That file type isn't supported for inline previews." };

  let st;
  try {
    st = await stat(resolved.real);
  } catch {
    return { kind: "not-found", reason: "That file couldn't be found." };
  }
  if (!st.isFile()) return { kind: "unsupported", reason: "That isn't a regular file." };

  const name = basename(resolved.real);
  const limit = MEDIA_LIMITS[info.kind];
  if (st.size > limit) {
    return { kind: "too-big", mediaKind: info.kind, name, rel: resolved.rel, size: st.size, limit };
  }

  if (info.kind === "pdf") {
    if (!(await hasPdfHeader(resolved.real).catch(() => false))) {
      return { kind: "unsupported", reason: "That file doesn't look like a valid PDF." };
    }
    return { kind: "pdf", mime: "application/pdf", name, rel: resolved.rel, size: st.size };
  }

  const buf = await readFile(resolved.real);
  return {
    kind: info.kind,
    mime: info.mime,
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    name,
    rel: resolved.rel,
    size: st.size,
  };
}

/** Verifies a PDF path strictly inside the session's folder (realpath + .pdf + `%PDF-` header) before opening it. */
export async function verifyPdfForOpen(root: string, ref: string): Promise<string> {
  const resolved = await resolveExistingMedia(root, ref);
  if (!resolved.ok) throw new Error(resolved.reason);
  if (extname(resolved.real).toLowerCase() !== ".pdf") throw new Error("Only PDF files can be opened from a message.");
  const st = await stat(resolved.real);
  if (!st.isFile()) throw new Error("That isn't a regular file.");
  if (!(await hasPdfHeader(resolved.real).catch(() => false))) throw new Error("That file doesn't look like a valid PDF.");
  return resolved.real;
}

const REMOTE_LIMITS: Record<"image" | "audio" | "video", number> = {
  image: 16 * 1024 * 1024,
  audio: 32 * 1024 * 1024,
  video: 50 * 1024 * 1024,
};

const REMOTE_MIME_OK = /^(image|audio|video)\/[a-z0-9.+-]+$/i;

/**
 * Fetches a user-approved remote image/audio/video URL in the main process (never auto-called).
 * Uses credentials: "omit", no referrer, strict MIME checking, timeout, and streaming byte limits.
 */
export async function fetchRemoteMedia(rawUrl: string): Promise<RemoteMediaResult> {
  if (typeof rawUrl !== "string") return { ok: false, reason: "Invalid web address." };
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "Invalid web address." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Only http and https links can be loaded." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "Links with passwords aren't supported." };
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const msg = err instanceof Error && err.name === "TimeoutError" ? "Timed out while loading." : "Couldn't load that link.";
    return { ok: false, reason: msg };
  }

  if (!res.ok) return { ok: false, reason: `Server returned ${res.status}.` };

  const rawType = (res.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  let mime = REMOTE_MIME_OK.test(rawType) ? rawType : "";
  if (!mime && (!rawType || rawType === "application/octet-stream")) {
    const ext = extname(url.pathname).toLowerCase();
    const inferred = MEDIA_EXT[ext];
    if (inferred && inferred.kind !== "pdf") mime = inferred.mime;
  }
  if (!mime) return { ok: false, reason: "That link didn't return an image, audio, or video file." };

  const kind = mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : "video";
  const limit = REMOTE_LIMITS[kind];
  const cl = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(cl) && cl > limit) {
    return { ok: false, reason: `Too big to load here (limit is ${Math.round(limit / 1024 / 1024)} MB).` };
  }

  if (!res.body) return { ok: false, reason: "Empty response." };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: `Too big to load here (limit is ${Math.round(limit / 1024 / 1024)} MB).` };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "Interrupted while loading." };
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, kind, mime, data: out, size: total };
}
