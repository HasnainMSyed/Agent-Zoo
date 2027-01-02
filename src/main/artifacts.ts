// Safe read-only access to Gemini (Antigravity) local artifacts inside
// ~/.gemini/antigravity-cli/brain/<sessionId>/. Every path is realpath-resolved
// (symlinks followed) and refused if it escapes that session's own brain folder.

import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ArtifactContent } from "@shared/artifacts";
import { MEDIA_EXT } from "@shared/media";

export const ARTIFACT_TEXT_MAX = 2 * 1024 * 1024;
export const ARTIFACT_IMAGE_MAX = 10 * 1024 * 1024;

const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MARKDOWN_EXT = new Set([".md", ".markdown", ".mdx"]);
const HTML_EXT = new Set([".html", ".htm"]);
const SOURCE_LANG: Record<string, string> = {
  ".txt": "text", ".text": "text", ".log": "text", ".csv": "text", ".tsv": "text",
  ".json": "json", ".jsonl": "json", ".yaml": "yaml", ".yml": "yaml", ".toml": "toml",
  ".xml": "xml", ".css": "css", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".ts": "typescript", ".tsx": "tsx", ".jsx": "jsx", ".py": "python", ".sh": "bash",
  ".sql": "sql", ".diff": "diff", ".patch": "diff", ".mmd": "text", ".mermaid": "text",
};

const isNetworkPath = (p: string) => /^[\\/]{2}/.test(p);

function isInsideRoot(realPath: string, realRoot: string): boolean {
  const [a, b] = process.platform === "win32" ? [realPath.toLowerCase(), realRoot.toLowerCase()] : [realPath, realRoot];
  const prefix = b.endsWith(sep) ? b : b + sep;
  return a.startsWith(prefix);
}

/** Returns ~/.gemini/antigravity-cli/brain/<nativeSessionId>, or null if the id isn't a safe single folder name. */
export function geminiBrainDir(nativeSessionId: string, home = homedir()): string | null {
  if (typeof nativeSessionId !== "string" || !SESSION_ID_RE.test(nativeSessionId)) return null;
  if (nativeSessionId === "." || nativeSessionId === ".." || nativeSessionId.includes("..")) return null;
  return join(home, ".gemini", "antigravity-cli", "brain", nativeSessionId);
}

function normalizeArtifactPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || /[\x00-\x1f]/.test(trimmed)) return null;
  if (isNetworkPath(trimmed)) return null;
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
  return trimmed;
}

/**
 * Reads a single artifact file strictly inside `brainDir` (realpath-verified, symlinks resolved).
 * HTML is returned strictly as source text so it never executes in the main window.
 */
export async function readArtifactFor(brainDir: string, rawPath: string): Promise<ArtifactContent> {
  const candidate = normalizeArtifactPath(rawPath);
  if (!candidate) return { kind: "outside", reason: "That doesn't look like a valid artifact path." };

  let realRoot: string;
  try {
    realRoot = await realpath(brainDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      // Still check lexical escape when the brain directory does not exist yet.
      const lexRoot = resolve(brainDir);
      const lexFull = isAbsolute(candidate) ? resolve(candidate) : resolve(lexRoot, candidate);
      const rel = relative(lexRoot, lexFull);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
        return { kind: "outside", reason: "That file is outside this session's artifacts folder." };
      }
      return { kind: "not-found", reason: "That artifact couldn't be found." };
    }
    return { kind: "outside", reason: "That artifact couldn't be opened." };
  }

  const full = isAbsolute(candidate) ? resolve(candidate) : resolve(realRoot, candidate);
  if (isNetworkPath(full) && !isNetworkPath(realRoot)) {
    return { kind: "outside", reason: "That file is outside this session's artifacts folder." };
  }

  let real: string;
  try {
    real = await realpath(full);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      const rel = relative(realRoot, full);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
        return { kind: "outside", reason: "That file is outside this session's artifacts folder." };
      }
      return { kind: "not-found", reason: "That artifact couldn't be found." };
    }
    return { kind: "outside", reason: "That artifact couldn't be opened." };
  }

  if (!isInsideRoot(real, realRoot)) {
    return { kind: "outside", reason: "That file is outside this session's artifacts folder." };
  }

  let st;
  try {
    st = await stat(real);
  } catch {
    return { kind: "not-found", reason: "That artifact couldn't be found." };
  }
  if (!st.isFile()) return { kind: "unsupported", reason: "That isn't a regular file." };

  const name = basename(real);
  const ext = extname(real).toLowerCase();
  const media = MEDIA_EXT[ext];

  if (media?.kind === "image") {
    if (st.size > ARTIFACT_IMAGE_MAX) return { kind: "too-big", name, size: st.size, limit: ARTIFACT_IMAGE_MAX };
    const buf = await readFile(real);
    return { kind: "image", mime: media.mime, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), name, size: st.size };
  }

  if (MARKDOWN_EXT.has(ext) || HTML_EXT.has(ext) || ext in SOURCE_LANG || ext === "") {
    if (st.size > ARTIFACT_TEXT_MAX) return { kind: "too-big", name, size: st.size, limit: ARTIFACT_TEXT_MAX };
    const buf = await readFile(real);
    if (buf.subarray(0, 8000).includes(0)) {
      return { kind: "unsupported", reason: "That file is binary and can't be previewed here." };
    }
    const text = buf.toString("utf8");
    if (MARKDOWN_EXT.has(ext)) return { kind: "markdown", text, name, size: st.size };
    if (HTML_EXT.has(ext)) return { kind: "source", text, lang: "html", html: true, name, size: st.size };
    return { kind: "source", text, lang: SOURCE_LANG[ext] ?? "text", name, size: st.size };
  }

  return { kind: "unsupported", reason: "That file type isn't supported for artifact previews." };
}
