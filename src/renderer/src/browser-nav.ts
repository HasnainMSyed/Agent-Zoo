// Lightweight handoff for opening a URL in the built-in Browser pane without coupling to App.tsx.

const EVENT = "zoo:browser-open";
let pendingUrl: string | null = null;

function safeWebUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Queues a web URL for BrowserPane and notifies it immediately if already mounted. */
export function requestBrowserUrl(raw: string): boolean {
  const url = safeWebUrl(raw);
  if (!url) return false;
  pendingUrl = url;
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: url }));
  return true;
}

/** Reads and clears a queued URL when BrowserPane mounts for the first time. */
export function consumePendingBrowserUrl(): string | null {
  const u = pendingUrl;
  pendingUrl = null;
  return u;
}

/** Subscribes to requests to navigate BrowserPane to a URL. */
export function onBrowserOpen(cb: (url: string) => void): () => void {
  const handler = (e: Event) => {
    const url = (e as CustomEvent<string>).detail;
    if (typeof url !== "string") return;
    if (pendingUrl === url) pendingUrl = null;
    cb(url);
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
