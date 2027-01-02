// The Browser pane: a small browser beside the chat, for looking at what the agents are building
// (a dev server on localhost) or any website. Pages run sandboxed, with their own cookies, and
// can't reach the app. Links that open a new tab open here; sign-in pop-ups get a small window.
// While an agent uses the browser its page is shown instead; the user's own page stays as it was.

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { BrowserState } from "@shared/browser";
import { AgentPage } from "../together/AgentBrowser";
import { ZooContext } from "../together/ui";
import { PaneFrame } from "./ShellPane";
import { loadError, toUrl } from "../browser-url";
import { consumePendingBrowserUrl, onBrowserOpen } from "../browser-nav";
import { addBookmark, loadBookmarks, removeBookmark, safeBookmarkUrl, type Bookmark } from "../browser-bookmarks";

/** The parts of Electron's <webview> element this pane uses. */
interface Webview extends HTMLElement {
  loadURL(url: string): Promise<void>; getURL(): string; getTitle(): string;
  canGoBack(): boolean; canGoForward(): boolean; goBack(): void; goForward(): void; reload(): void; stop(): void;
}

// Sign-ins open small pop-up windows (guardBrowserPage keeps them to web pages). React drops plain `true`.
const POPUPS = { allowpopups: "true" as unknown as boolean };

function bookmarkHost(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export function BrowserPane({ agent, visible, width, setWidth, onHide }: { agent: BrowserState; visible: boolean; width: number; setWidth: (w: number) => void; onHide: () => void }) {
  const zoo = useContext(ZooContext);
  const active = zoo?.active;
  const projectKey = active ? (active.info.cloud ? "cloud:claude" : active.info.project ?? active.info.cwd) : "";

  const view = useRef<Webview | null>(null);
  const ready = useRef(false);
  const wantUrl = useRef<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);     // what the page shows (null: the start page)
  const [typed, setTyped] = useState("");
  const [nav, setNav] = useState({ back: false, forward: false, loading: false, title: "" });
  const [servers, setServers] = useState<{ port: number; name?: string }[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null); // why the page didn't load

  // Whose page is in front. An agent that starts browsing comes to the front.
  const [mine, setMine] = useState(false);
  useEffect(() => { setMine(false); }, [agent.opened]);
  const theirs = Boolean(agent.view) && !mine;

  // Per-project bookmarks.
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => loadBookmarks(projectKey));
  const [bmOpen, setBmOpen] = useState(false);
  const bmBtn = useRef<HTMLButtonElement>(null);
  const bmMenu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setBookmarks(loadBookmarks(projectKey));
    setBmOpen(false);
  }, [projectKey]);

  useEffect(() => {
    if (!bmOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!bmMenu.current?.contains(e.target as Node) && !bmBtn.current?.contains(e.target as Node)) setBmOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setBmOpen(false);
        bmBtn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [bmOpen]);

  // The start page lists dev servers running on this computer.
  const findServers = useCallback(() => { window.agents.browserServers().then(setServers).catch(() => setServers([])); }, []);
  useEffect(() => { if (visible && !url) findServers(); }, [visible, url, findServers]);

  const go = useCallback((input: string) => {
    const next = toUrl(input);
    if (!next) return;
    setMine(true);
    setFailed(null);
    setUrl(next);
    setTyped(next);
    if (view.current && ready.current) view.current.loadURL(next).catch(() => {});
    else wantUrl.current = next; // the page isn't there yet; it opens as soon as it is
  }, []);

  // Open links handed off from chat cards (both before and after first mount).
  useEffect(() => {
    const pending = consumePendingBrowserUrl();
    if (pending) go(pending);
    return onBrowserOpen((next) => go(next));
  }, [go]);

  // Follow the page: address, title, back/forward, loading.
  const attach = useCallback((el: HTMLElement | null) => {
    const w = el as Webview | null;
    if (!w || view.current === w) return;
    view.current = w;
    const sync = () => {
      try {
        setNav({ back: w.canGoBack(), forward: w.canGoForward(), loading: false, title: w.getTitle() });
        const u = w.getURL();
        if (u && u !== "about:blank") { setUrl(u); setTyped(u); }
      } catch { /* not ready yet */ }
    };
    w.addEventListener("dom-ready", () => {
      ready.current = true;
      // Only once: this also runs for every page you go to after it.
      const target = wantUrl.current;
      wantUrl.current = null;
      if (target) w.loadURL(target).catch(() => {});
    });
    w.addEventListener("did-start-loading", () => { setFailed(null); setNav((n) => ({ ...n, loading: true })); });
    w.addEventListener("did-fail-load", (ev) => {
      const e = ev as Event & { errorCode: number; errorDescription: string; isMainFrame: boolean; validatedURL: string };
      if (!e.isMainFrame || e.errorCode === -3) return; // -3: replaced by another load
      setFailed(loadError(e.errorCode, e.errorDescription));
      if (e.validatedURL) { setUrl(e.validatedURL); setTyped(e.validatedURL); }
    });
    w.addEventListener("did-stop-loading", sync);
    w.addEventListener("did-navigate", sync);
    w.addEventListener("did-navigate-in-page", sync);
    w.addEventListener("page-title-updated", sync);
  }, []);

  const currentSafeUrl = url ? safeBookmarkUrl(url) : null;
  const isSaved = Boolean(currentSafeUrl && bookmarks.some((b) => b.url === currentSafeUrl));
  const canSave = Boolean(projectKey && currentSafeUrl);

  const saveCurrent = () => {
    if (!projectKey || !currentSafeUrl) return;
    setBookmarks(addBookmark(projectKey, currentSafeUrl, nav.title));
  };

  const deleteBookmark = (targetUrl: string) => {
    if (!projectKey) return;
    setBookmarks(removeBookmark(projectKey, targetUrl));
  };

  const onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = Array.from(bmMenu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!buttons.length) return;
    e.preventDefault();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (i + 1) % buttons.length : (i <= 0 ? buttons.length - 1 : i - 1);
    buttons[next]?.focus();
  };

  return (
    <PaneFrame hidden={!visible} inert={!visible} label="Browser" width={width} setWidth={setWidth} head={<>
      <strong>Browser</strong>
      {agent.view && <span className="pane-tabs browser-whose" role="group" aria-label="Whose page">
        {[false, true].map((m) => <span key={String(m)} className={`pane-tab ${mine === m ? "on" : ""}`}><button aria-pressed={mine === m} onClick={() => setMine(m)} style={{ padding: "3px 8px" }}>{m ? "Your page" : `${agent.view!.who}'s page`}</button></span>)}
      </span>}
      <span className="pane-spacer" />
      {url && !theirs && <button className="icon-btn" onClick={() => window.open(url, "_blank")} aria-label="Open in your browser" title="Open in your browser">⤴</button>}
      <button className="icon-btn" onClick={onHide} aria-label="Hide the browser" title="Hide the browser">×</button>
    </>}>
      <form className="url-bar" hidden={theirs} onSubmit={(e) => { e.preventDefault(); go(typed); }}>
        <button type="button" className="icon-btn" disabled={!nav.back} onClick={() => view.current?.goBack()} aria-label="Back" title="Back">‹</button>
        <button type="button" className="icon-btn" disabled={!nav.forward} onClick={() => view.current?.goForward()} aria-label="Forward" title="Forward">›</button>
        <button type="button" className="icon-btn" disabled={!url} onClick={() => (nav.loading ? view.current?.stop() : view.current?.reload())}
          aria-label={nav.loading ? "Stop" : "Reload"} title={nav.loading ? "Stop" : "Reload"}>{nav.loading ? "×" : "↻"}</button>
        <input className="text-input" value={typed} onChange={(e) => setTyped(e.target.value)}
          placeholder="Search, or type an address or port" aria-label="Address" spellCheck={false}
          onFocus={(e) => e.currentTarget.select()} />
        {projectKey && (
          <span className="bm-wrap">
            <button
              ref={bmBtn}
              type="button"
              className={`icon-btn bm-btn ${isSaved ? "saved" : ""}`}
              aria-haspopup="menu"
              aria-expanded={bmOpen}
              aria-label="Bookmarks"
              title={isSaved ? "Saved in this project's bookmarks" : "Bookmarks for this project"}
              onClick={() => setBmOpen((o) => !o)}
            >
              {isSaved ? "★" : "☆"}
            </button>
            {bmOpen && (
              <div ref={bmMenu} className="files-menu bm-menu" role="menu" aria-label="Project bookmarks" onKeyDown={onMenuKey}>
                <div className="files-menu-where">Bookmarks for this project</div>
                {canSave && !isSaved && (
                  <button type="button" role="menuitem" className="bm-save" onClick={saveCurrent}>
                    Save this page
                  </button>
                )}
                {canSave && isSaved && (
                  <button type="button" role="menuitem" className="bm-save" onClick={() => deleteBookmark(currentSafeUrl!)}>
                    Remove this page
                  </button>
                )}
                {canSave && <div className="files-menu-sep" role="separator" />}
                {bookmarks.length > 0 ? (
                  <div className="bm-list">
                    {bookmarks.map((b) => (
                      <div key={b.url} className="bm-row">
                        <button
                          type="button"
                          role="menuitem"
                          className="bm-open"
                          title={b.url}
                          onClick={() => { setBmOpen(false); go(b.url); }}
                        >
                          <span className="bm-title">{b.title}</span>
                          <span className="bm-host">{bookmarkHost(b.url)}</span>
                        </button>
                        <button
                          type="button"
                          className="bm-del"
                          aria-label={`Remove ${b.title}`}
                          title="Remove bookmark"
                          onClick={() => deleteBookmark(b.url)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="bm-empty muted tiny">No saved links for this project yet.</p>
                )}
              </div>
            )}
          </span>
        )}
        {url && <button type="button" className="icon-btn" onClick={() => { setUrl(null); setTyped(""); wantUrl.current = null; }} aria-label="Start page" title="Start page">⌂</button>}
      </form>
      {nav.loading && !theirs && <div className="url-progress" aria-hidden="true" />}
      <div className="browser-body">
        {/* The webview stays mounted, so pages keep running while the pane is hidden. */}
        {url && failed && !theirs && (
          <div className="browser-failed">
            <p>{failed}</p>
            <button className="btn-small" onClick={() => view.current?.reload()}>Try again</button>
          </div>
        )}
        <webview ref={attach} src="about:blank" partition="persist:browser-pane" hidden={!url || theirs} className="browser-view" {...POPUPS} />
        {!url && !theirs && (
          <div className="browser-start">
            <p className="muted small">Running on this computer</p>
            {servers === null ? <p className="muted tiny">Looking…</p>
              : servers.length ? (
                <div className="server-list">
                  {servers.map((s) => (
                    <button key={s.port} className="server-row" onClick={() => go(`localhost:${s.port}`)}>
                      <span className="server-port">localhost:{s.port}</span>{s.name && <span className="muted tiny">{s.name}</span>}
                    </button>
                  ))}
                </div>
              ) : <p className="muted tiny">No dev servers found. Start one (npm run dev, for example), or search or type any web address above.</p>}
            <button className="btn-small" onClick={findServers}>Look again</button>
          </div>
        )}
        {agent.view && <AgentPage key={agent.view.partition} state={agent} shown={theirs} />}
      </div>
    </PaneFrame>
  );
}
