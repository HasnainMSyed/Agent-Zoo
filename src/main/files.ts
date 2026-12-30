// The Files pane: browse, view and edit files inside a session's folder. Every path is relative to
// that folder and is refused if it points outside it (including through a symlink).

import { constants } from "node:fs";
import { copyFile, cp, link, lstat, mkdir, readdir, readFile, readlink, realpath, rename, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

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
