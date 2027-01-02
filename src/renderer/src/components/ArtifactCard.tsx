// Compact card and safe document viewer for Gemini (Antigravity) local artifacts.
// Markdown renders via Markdown.tsx, pictures via MediaView's ImageLightbox, and HTML strictly as
// source code (never executed in the main window, respecting the existing frame-src 'none' CSP).

import { useContext, useEffect, useRef, useState } from "react";
import type { ArtifactContent } from "@shared/artifacts";
import type { ArtifactInfo, DiffHunk } from "@shared/events";
import { formatMediaSize } from "@shared/media";
import { ZooContext } from "../together/ui";
import { Markdown } from "./Markdown";
import { ImageLightbox } from "./MediaView";
import { DiffView } from "./ToolCard";

function fencedSource(text: string, lang: string): string {
  let maxTicks = 2;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length;
  }
  const fence = "`".repeat(maxTicks + 1);
  return `${fence}${lang}\n${text.replace(/\n$/, "")}\n${fence}`;
}

function ArtifactModal({
  artifact,
  sessionId,
  onClose,
}: {
  artifact: ArtifactInfo;
  sessionId?: string;
  onClose: () => void;
}) {
  const [content, setContent] = useState<ArtifactContent | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const closeBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    let url: string | null = null;
    setContent(null);
    setBlobUrl(null);
    setError("");
    if (!sessionId || !window.agents?.artifacts?.read) {
      setError("Artifacts can't be opened here.");
      return;
    }
    window.agents.artifacts.read(sessionId, artifact.path).then(
      (res) => {
        if (!alive) return;
        if (res.kind === "image") {
          url = URL.createObjectURL(new Blob([new Uint8Array(res.data)], { type: res.mime }));
          setBlobUrl(url);
        }
        setContent(res);
      },
      () => {
        if (alive) setError("Couldn't open that artifact.");
      },
    );
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [sessionId, artifact.path]);

  const fileName = content && "name" in content ? content.name : artifact.path.split(/[\\/]/).pop() || artifact.path;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal artifact-modal"
        role="dialog"
        aria-modal="true"
        aria-label={artifact.title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="artifact-modal-title">
            <strong>{artifact.title}</strong>
            <span className="muted small">
              {fileName}
              {content && "size" in content ? ` · ${formatMediaSize(content.size)}` : ""}
            </span>
          </div>
          <button ref={closeBtn} type="button" className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        {artifact.summary && <p className="artifact-modal-summary">{artifact.summary}</p>}
        <div className="artifact-modal-body">
          {error && <p className="panel-error" role="alert">{error}</p>}
          {!error && !content && <p className="muted small">Opening…</p>}
          {content?.kind === "markdown" && <Markdown text={content.text} sessionId={sessionId} />}
          {content?.kind === "image" && blobUrl && (
            <div className="artifact-image-wrap md">
              <ImageLightbox src={blobUrl} alt={artifact.title} caption={content.name} />
            </div>
          )}
          {content?.kind === "source" && (
            <>
              {content.html && (
                <p className="muted small artifact-html-note">
                  Showing HTML source (HTML isn&apos;t run in this window).
                </p>
              )}
              <Markdown text={fencedSource(content.text, content.lang)} sessionId={sessionId} />
            </>
          )}
          {content?.kind === "too-big" && (
            <p className="muted small">
              {content.name} is too large to open here ({formatMediaSize(content.size)}; limit {formatMediaSize(content.limit)}).
            </p>
          )}
          {(content?.kind === "outside" || content?.kind === "not-found" || content?.kind === "unsupported") && (
            <p className="muted small">{content.reason}</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function ArtifactCard({
  artifact,
  ok,
  hunks,
}: {
  artifact: ArtifactInfo;
  ok?: boolean;
  hunks?: DiffHunk[] | null;
}) {
  const zoo = useContext(ZooContext);
  const sessionId = zoo?.active && !zoo.active.info.cloud ? zoo.active.info.id : undefined;
  const [viewerOpen, setViewerOpen] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const running = ok === undefined;
  const failed = ok === false;

  return (
    <div className={`tool artifact-card ${failed ? "is-failed" : ""} ${running ? "is-running" : ""}`}>
      <div className="artifact-card-row">
        <svg className="icon artifact-icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M5 3.5h7l3.5 3.5v9.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1zM12 3.5V7h3.5M7 10.5h6M7 13.5h4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <div className="artifact-card-main">
          <div className="artifact-card-head">
            <span className="artifact-card-title">{artifact.title}</span>
            {artifact.requestFeedback && !failed && <span className="artifact-badge">Review</span>}
            {running && <span className="status running"><span className="spinner" />Saving</span>}
            {failed && <span className="status failed">Failed</span>}
          </div>
          {artifact.summary && <p className="artifact-card-summary" title={artifact.summary}>{artifact.summary}</p>}
        </div>
        <div className="artifact-card-actions">
          {hunks && hunks.length > 0 && (
            <button
              type="button"
              className="btn-small artifact-btn-quiet"
              aria-expanded={showDiff}
              onClick={() => setShowDiff((v) => !v)}
            >
              {showDiff ? "Hide diff" : "Diff"}
            </button>
          )}
          <button
            type="button"
            className="btn-small"
            disabled={running}
            onClick={() => setViewerOpen(true)}
          >
            Open
          </button>
        </div>
      </div>
      {showDiff && hunks && hunks.length > 0 && (
        <div className="tool-body"><DiffView hunks={hunks} /></div>
      )}
      {viewerOpen && (
        <ArtifactModal artifact={artifact} sessionId={sessionId} onClose={() => setViewerOpen(false)} />
      )}
    </div>
  );
}
