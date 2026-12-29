// A website in a window inside the app (Buy Me a Coffee, GitHub when gh isn't set up). It uses the
// Browser pane's rules and cookies, and always shows the address, since people may sign in or pay here.
import { useCallback, useEffect, useRef, useState } from "react";
import { loadError } from "../browser-url";

const EVENT = "zoo:page";
export const openInApp = (title: string, url: string) => window.dispatchEvent(new CustomEvent(EVENT, { detail: { title, url } }));

// Payments and sign-ins open small windows (guardBrowserPage keeps them to web pages). React drops a
// plain `true` here, so it has to be text.
const POPUPS = { allowpopups: "true" as unknown as boolean };

interface Page { title: string; url: string }
export function InAppPages() {
  const [page, setPage] = useState<Page | null>(null);
  useEffect(() => {
    const open = (e: Event) => setPage((e as CustomEvent<Page>).detail);
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, []);
  return page && <InAppPage key={page.url} {...page} onClose={() => setPage(null)} />;
}

function InAppPage({ title, url, onClose }: Page & { onClose: () => void }) {
  const [at, setAt] = useState(url), [loading, setLoading] = useState(true), [failed, setFailed] = useState("");
  const view = useRef<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => {
    if (!el || view.current === el) return;
    view.current = el;
    const here = () => { try { setAt((el as unknown as { getURL(): string }).getURL() || url); } catch { /* not ready yet */ } };
    el.addEventListener("did-start-loading", () => { setLoading(true); setFailed(""); });
    el.addEventListener("did-stop-loading", () => { setLoading(false); here(); });
    el.addEventListener("did-navigate", here);
    el.addEventListener("did-navigate-in-page", here);
    el.addEventListener("did-fail-load", (ev) => {
      const e = ev as Event & { errorCode: number; errorDescription: string; isMainFrame: boolean };
      if (e.isMainFrame && e.errorCode !== -3) setFailed(loadError(e.errorCode, e.errorDescription));
    });
  }, [url]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  let host = at;
  try { const u = new URL(at); host = `${u.protocol === "https:" ? "🔒 " : ""}${u.host}`; } catch { /* shown as it is */ }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal in-app-page" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><div><strong>{title}</strong><p className="muted small" title={at}>{host}{loading ? " · Loading…" : ""}</p></div>
          <span className="set-card-buttons"><button className="btn-small" onClick={() => { window.open(at, "_blank"); onClose(); }}>Use my browser instead</button>
            <button className="icon-btn" autoFocus onClick={onClose} aria-label="Close">×</button></span></div>
        {failed && <p className="panel-error" role="alert">{failed}</p>}
        <webview ref={attach} src={url} partition="persist:browser-pane" {...POPUPS} />
      </div>
    </div>
  );
}
