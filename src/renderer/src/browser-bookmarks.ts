// Per-project bookmarks for the built-in Browser pane, stored locally in localStorage.
// Strictly http/https URLs only; no credentials in URLs.

export interface Bookmark {
  url: string;
  title: string;
  savedAt: number;
}

export const BOOKMARKS_KEY = "zoo.browserBookmarks";
const MAX_PER_PROJECT = 50;
const MAX_TITLE_LEN = 120;

export interface BookmarkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Normalizes and validates a bookmark URL (http/https only, no embedded userinfo). */
export function safeBookmarkUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f]/.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function defaultTitle(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname && u.pathname !== "/" ? u.pathname : "";
    return `${u.host}${path}`.slice(0, MAX_TITLE_LEN);
  } catch {
    return url.slice(0, MAX_TITLE_LEN);
  }
}

function readAll(storage: BookmarkStorage): Record<string, Bookmark[]> {
  try {
    const raw = storage.getItem(BOOKMARKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, Bookmark[]> = {};
    for (const [k, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!k || !Array.isArray(list)) continue;
      const clean: Bookmark[] = [];
      const seen = new Set<string>();
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const url = typeof rec.url === "string" ? safeBookmarkUrl(rec.url) : null;
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const title = (typeof rec.title === "string" ? rec.title.trim() : "") || defaultTitle(url);
        const savedAt = typeof rec.savedAt === "number" && Number.isFinite(rec.savedAt) ? rec.savedAt : 0;
        clean.push({ url, title: title.slice(0, MAX_TITLE_LEN), savedAt });
        if (clean.length >= MAX_PER_PROJECT) break;
      }
      if (clean.length) out[k] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Bookmark[]>, storage: BookmarkStorage): void {
  try {
    storage.setItem(BOOKMARKS_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

export function loadBookmarks(projectKey: string, storage: BookmarkStorage = localStorage): Bookmark[] {
  if (!projectKey) return [];
  return readAll(storage)[projectKey] ?? [];
}

export function addBookmark(
  projectKey: string,
  rawUrl: string,
  rawTitle?: string,
  storage: BookmarkStorage = localStorage,
  now = Date.now(),
): Bookmark[] {
  if (!projectKey) return [];
  const all = readAll(storage);
  const existing = all[projectKey] ?? [];
  const url = safeBookmarkUrl(rawUrl);
  if (!url) return existing;
  const title = (rawTitle?.trim() || defaultTitle(url)).slice(0, MAX_TITLE_LEN);
  const next = [{ url, title, savedAt: now }, ...existing.filter((b) => b.url !== url)].slice(0, MAX_PER_PROJECT);
  all[projectKey] = next;
  writeAll(all, storage);
  return next;
}

export function removeBookmark(
  projectKey: string,
  rawUrl: string,
  storage: BookmarkStorage = localStorage,
): Bookmark[] {
  if (!projectKey) return [];
  const all = readAll(storage);
  const existing = all[projectKey] ?? [];
  const normalized = safeBookmarkUrl(rawUrl) ?? rawUrl;
  const next = existing.filter((b) => b.url !== rawUrl && b.url !== normalized);
  if (next.length) all[projectKey] = next;
  else delete all[projectKey];
  writeAll(all, storage);
  return next;
}
