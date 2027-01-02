// Shared media types and pure URL / extension helpers for chat messages.

export type MediaKind = "image" | "audio" | "video" | "pdf";

export type LocalMediaResult =
  | { kind: "image" | "audio" | "video"; mime: string; data: Uint8Array; name: string; rel: string; size: number }
  | { kind: "pdf"; mime: "application/pdf"; name: string; rel: string; size: number }
  | { kind: "too-big"; mediaKind: MediaKind; name: string; rel: string; size: number; limit: number }
  | { kind: "outside" | "not-found" | "unsupported"; reason: string };

export type RemoteMediaResult =
  | { ok: true; kind: "image" | "audio" | "video"; mime: string; data: Uint8Array; size: number }
  | { ok: false; reason: string };

export const MEDIA_EXT: Record<string, { kind: MediaKind; mime: string }> = {
  ".png": { kind: "image", mime: "image/png" },
  ".jpg": { kind: "image", mime: "image/jpeg" },
  ".jpeg": { kind: "image", mime: "image/jpeg" },
  ".gif": { kind: "image", mime: "image/gif" },
  ".webp": { kind: "image", mime: "image/webp" },
  ".svg": { kind: "image", mime: "image/svg+xml" },
  ".bmp": { kind: "image", mime: "image/bmp" },
  ".ico": { kind: "image", mime: "image/x-icon" },
  ".avif": { kind: "image", mime: "image/avif" },
  ".mp3": { kind: "audio", mime: "audio/mpeg" },
  ".wav": { kind: "audio", mime: "audio/wav" },
  ".ogg": { kind: "audio", mime: "audio/ogg" },
  ".m4a": { kind: "audio", mime: "audio/mp4" },
  ".flac": { kind: "audio", mime: "audio/flac" },
  ".aac": { kind: "audio", mime: "audio/aac" },
  ".opus": { kind: "audio", mime: "audio/opus" },
  ".mp4": { kind: "video", mime: "video/mp4" },
  ".webm": { kind: "video", mime: "video/webm" },
  ".mov": { kind: "video", mime: "video/quicktime" },
  ".m4v": { kind: "video", mime: "video/mp4" },
  ".ogv": { kind: "video", mime: "video/ogg" },
  ".pdf": { kind: "pdf", mime: "application/pdf" },
};

/** Returns the media kind implied by a file path or URL's extension, or null if not a media file. */
export function mediaKindForRef(ref: string): MediaKind | null {
  const clean = ref.split(/[?#]/, 1)[0]?.trim() ?? "";
  const dot = clean.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = clean.slice(dot).toLowerCase();
  return MEDIA_EXT[ext]?.kind ?? null;
}

/** True when `ref` is a remote http(s) URL. */
export function isRemoteHttpUrl(ref: string): boolean {
  return /^https?:\/\//i.test(ref.trim());
}

/** Extracts a clean hostname for display on remote media cards. */
export function hostLabel(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.host || rawUrl;
  } catch {
    return rawUrl;
  }
}

/** Human-friendly byte size formatting (plain English). */
export function formatMediaSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
