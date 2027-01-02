// Inline media previews for chat messages:
// - Local files inside the session's folder (read via main-process IPC, never file://; SVG strictly as <img>)
// - Remote media URLs never auto-load: show a compact card with the host name and a "Load" button.

import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { formatMediaSize, hostLabel, type LocalMediaResult, type MediaKind } from "@shared/media";

const KIND_LABEL: Record<"image" | "audio" | "video", string> = {
  image: "Image",
  audio: "Audio",
  video: "Video",
};

/** Click-to-enlarge image viewer using a native modal <dialog> (Esc closes lightbox without stopping the agent). */
export function ImageLightbox({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  return (
    <span className="rich-img-wrap">
      <button
        type="button"
        className="rich-img-btn"
        onClick={() => setOpen(true)}
        aria-label={alt ? `Enlarge image: ${alt}` : "Enlarge image"}
      >
        {/* SVG and raster images are always rendered via <img>, never inline SVG or <object>. */}
        <img src={src} alt={alt} />
      </button>
      {caption && <span className="rich-media-caption">{caption}</span>}
      {open && (
        <dialog
          ref={dialog}
          className="picture-big rich-lightbox"
          aria-label={alt || "Image preview"}
          onClose={() => setOpen(false)}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            autoFocus
            onClick={() => dialog.current?.close()}
            aria-label="Close image preview"
          >
            <img src={src} alt={alt} />
          </button>
        </dialog>
      )}
    </span>
  );
}

type RemoteState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; kind: "image" | "audio" | "video"; blobUrl: string; size: number }
  | { status: "error"; reason: string };

/** Remote media card: never loads automatically; fetches only when the user clicks "Load". */
export const RemoteMediaCard = memo(function RemoteMediaCard({
  url,
  alt,
  kind,
}: {
  url: string;
  alt?: string;
  kind: "image" | "audio" | "video";
}) {
  const [state, setState] = useState<RemoteState>({ status: "idle" });
  const blobRef = useRef<string | null>(null);
  const host = hostLabel(url);

  useEffect(() => {
    return () => {
      if (blobRef.current) {
        URL.revokeObjectURL(blobRef.current);
        blobRef.current = null;
      }
    };
  }, []);

  // Reset if the URL prop changes.
  useEffect(() => {
    if (blobRef.current) {
      URL.revokeObjectURL(blobRef.current);
      blobRef.current = null;
    }
    setState({ status: "idle" });
  }, [url]);

  const load = async () => {
    if (!window.agents?.media?.fetchRemote) {
      setState({ status: "error", reason: "Remote loading isn't available here." });
      return;
    }
    setState({ status: "loading" });
    try {
      const res = await window.agents.media.fetchRemote(url);
      if (!res.ok) {
        setState({ status: "error", reason: res.reason });
        return;
      }
      if (blobRef.current) URL.revokeObjectURL(blobRef.current);
      const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(res.data)], { type: res.mime }));
      blobRef.current = blobUrl;
      setState({ status: "loaded", kind: res.kind, blobUrl, size: res.size });
    } catch {
      setState({ status: "error", reason: "Couldn't load that link." });
    }
  };

  if (state.status === "loaded") {
    if (state.kind === "image") {
      return <ImageLightbox src={state.blobUrl} alt={alt || host} caption={`${alt ? `${alt} · ` : ""}${host}`} />;
    }
    if (state.kind === "audio") {
      return (
        <span className="rich-media-player">
          <span className="rich-media-meta">
            <span className="rich-media-name">{alt || host}</span>
            <span className="rich-media-sub">{host} · {formatMediaSize(state.size)}</span>
          </span>
          <audio controls preload="metadata" src={state.blobUrl} />
        </span>
      );
    }
    return (
      <span className="rich-media-player rich-media-video">
        <video controls preload="metadata" src={state.blobUrl} />
        <span className="rich-media-caption">{alt ? `${alt} · ` : ""}{host} · {formatMediaSize(state.size)}</span>
      </span>
    );
  }

  return (
    <span className="rich-remote-card" data-host={host}>
      <span className="rich-remote-info">
        <span className="rich-remote-title">{KIND_LABEL[kind]} from <strong>{host}</strong></span>
        {alt && alt !== url && <span className="rich-remote-alt">{alt}</span>}
        {state.status === "error" && <span className="rich-remote-err">{state.reason}</span>}
      </span>
      <span className="rich-remote-actions">
        <button type="button" className="rich-btn" onClick={load} disabled={state.status === "loading"}>
          {state.status === "loading" ? "Loading…" : state.status === "error" ? "Try again" : "Load"}
        </button>
      </span>
    </span>
  );
});

/** Remote media link: keeps the normal clickable link and offers an opt-in Load card beside it. */
export const RemoteMediaLink = memo(function RemoteMediaLink({
  url,
  kind,
  children,
}: {
  url: string;
  kind: "image" | "audio" | "video";
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const host = hostLabel(url);

  if (expanded) {
    return (
      <span className="rich-remote-link-expanded">
        <a href={url} target="_blank" rel="noreferrer">{children}</a>
        <RemoteMediaCard url={url} kind={kind} />
      </span>
    );
  }

  return (
    <span className="rich-remote-link">
      <a href={url} target="_blank" rel="noreferrer">{children}</a>
      <button
        type="button"
        className="rich-btn rich-btn-inline"
        onClick={() => setExpanded(true)}
        title={`Show preview card for ${host} (nothing loads until you click Load)`}
      >
        Preview ({host})
      </button>
    </span>
  );
});

/** PDF card inside a message: shows file name & size, opens the PDF via main-process check, or reveals in folder. */
function PdfCard({ sessionId, name, rel, size }: { sessionId: string; name: string; rel: string; size: number }) {
  const [err, setErr] = useState("");
  const open = async () => {
    setErr("");
    try {
      await window.agents.files.openPdf(sessionId, rel);
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Couldn't open PDF.");
    }
  };
  return (
    <span className="rich-pdf-card">
      <span className="rich-pdf-badge" aria-hidden="true">PDF</span>
      <span className="rich-pdf-info">
        <span className="rich-media-name" title={rel}>{name}</span>
        <span className="rich-media-sub">{rel !== name ? `${rel} · ` : ""}{formatMediaSize(size)}</span>
        {err && <span className="rich-remote-err">{err}</span>}
      </span>
      <span className="rich-remote-actions">
        <button type="button" className="rich-btn" onClick={open}>Open</button>
        <button type="button" className="rich-btn rich-btn-quiet" onClick={() => void window.agents.files.reveal(sessionId, rel)}>
          Show in folder
        </button>
      </span>
    </span>
  );
}

type LocalState =
  | { status: "waiting" }
  | { status: "loading" }
  | { status: "ready"; res: LocalMediaResult; blobUrl?: string }
  | { status: "error" };

/** Loads and displays a local media file strictly inside the session's folder via IPC (never file://). */
export const LocalMediaCard = memo(function LocalMediaCard({
  sessionId,
  refPath,
  alt,
  label,
  explicit,
}: {
  sessionId: string;
  refPath: string;
  alt?: string;
  label?: ReactNode;
  /** True for Markdown `![...](...)` or `[...](...)`; false for speculative bare paths in prose. */
  explicit: boolean;
}) {
  const [state, setState] = useState<LocalState>({ status: "waiting" });
  const spot = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);

  // Read only once it's about to come into sight: a long chat can mention many large files.
  useEffect(() => {
    if (near || !spot.current) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) setNear(true); }, { scrollMargin: "600px" } as IntersectionObserverInit);
    watch.observe(spot.current);
    return () => watch.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    if (!window.agents?.files?.readMedia) {
      setState({ status: "error" });
      return;
    }
    let alive = true;
    let blobUrl: string | undefined;
    setState({ status: "loading" });

    window.agents.files.readMedia(sessionId, refPath).then(
      (res) => {
        if (!alive) return;
        if (res.kind === "image" || res.kind === "audio" || res.kind === "video") {
          blobUrl = URL.createObjectURL(new Blob([new Uint8Array(res.data)], { type: res.mime }));
        }
        setState({ status: "ready", res, blobUrl });
      },
      () => {
        if (alive) setState({ status: "error" });
      },
    );

    return () => {
      alive = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [near, sessionId, refPath]);

  if (state.status === "waiting") return <span ref={spot} className="rich-media-wait">{explicit ? alt || refPath : ""}</span>;

  if (state.status === "loading") {
    if (!explicit) return null;
    return <span className="rich-media-note">Loading {alt || refPath}…</span>;
  }

  if (state.status === "error") {
    if (!explicit) return null;
    return <span className="rich-media-note">{label ?? (alt || refPath)}</span>;
  }

  const { res, blobUrl } = state;

  if (res.kind === "image" && blobUrl) {
    return <ImageLightbox src={blobUrl} alt={alt || res.name} caption={alt && alt !== res.name ? `${alt} (${res.rel})` : res.rel} />;
  }

  if (res.kind === "audio" && blobUrl) {
    return (
      <span className="rich-media-player">
        <span className="rich-media-meta">
          <span className="rich-media-name" title={res.rel}>{res.name}</span>
          <span className="rich-media-sub">{formatMediaSize(res.size)}</span>
        </span>
        <audio controls preload="metadata" src={blobUrl} />
      </span>
    );
  }

  if (res.kind === "video" && blobUrl) {
    return (
      <span className="rich-media-player rich-media-video">
        <video controls preload="metadata" src={blobUrl} />
        <span className="rich-media-caption" title={res.rel}>{res.name} · {formatMediaSize(res.size)}</span>
      </span>
    );
  }

  if (res.kind === "pdf") {
    return <PdfCard sessionId={sessionId} name={res.name} rel={res.rel} size={res.size} />;
  }

  if (res.kind === "too-big") {
    const kindWord: Record<MediaKind, string> = { image: "Image", audio: "Audio", video: "Video", pdf: "PDF" };
    return (
      <span className="rich-remote-card">
        <span className="rich-remote-info">
          <span className="rich-remote-title">{kindWord[res.mediaKind]} is too big to show here: <strong>{res.name}</strong></span>
          <span className="rich-remote-alt">{formatMediaSize(res.size)} (limit {formatMediaSize(res.limit)})</span>
        </span>
        <span className="rich-remote-actions">
          <button type="button" className="rich-btn rich-btn-quiet" onClick={() => void window.agents.files.reveal(sessionId, res.rel)}>
            Show in folder
          </button>
        </span>
      </span>
    );
  }

  if (!explicit) return null;

  if (res.kind === "outside") {
    return (
      <span className="rich-media-note" title={refPath}>
        Can&apos;t show {alt || refPath} — it&apos;s outside this session&apos;s folder.
      </span>
    );
  }

  // Explicit markdown link to a missing file degrades gracefully to its label.
  if (label !== undefined) {
    return <span className="rich-local-link" title={refPath}>{label}</span>;
  }

  return <span className="rich-media-note" title={refPath}>Image couldn&apos;t be found: {alt || refPath}</span>;
});

/** Displays verified inline previews for bare local media paths mentioned in a message. */
export const MediaAttachments = memo(function MediaAttachments({
  sessionId,
  paths,
}: {
  sessionId: string;
  paths: string[];
}) {
  if (!paths.length) return null;
  return (
    <div className="rich-media-strip">
      {paths.map((p) => (
        <LocalMediaCard key={p} sessionId={sessionId} refPath={p} explicit={false} />
      ))}
    </div>
  );
});
