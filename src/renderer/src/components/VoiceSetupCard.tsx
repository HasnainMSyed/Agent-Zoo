// First-use setup card and shared state hook for on-computer voice typing.

import { useEffect, useState } from "react";
import { VOICE_MODEL, formatVoiceBytes, type VoiceModelState } from "@shared/voice";

const INITIAL_STATE: VoiceModelState = {
  status: "not-installed",
  installedBytes: 0,
  totalBytes: VOICE_MODEL.totalBytes,
  downloadedBytes: 0,
};

/** Keeps a component in sync with the main process's speech model state. */
export function useVoiceModelState(): VoiceModelState {
  const [state, setState] = useState<VoiceModelState>(INITIAL_STATE);
  useEffect(() => {
    let alive = true;
    window.agents.voice.status().then((s) => { if (alive) setState(s); }).catch(() => {});
    const off = window.agents.voice.onState((s) => { if (alive) setState(s); });
    return () => { alive = false; off(); };
  }, []);
  return state;
}

export function VoiceSetupCard({ state, onClose }: { state: VoiceModelState; onClose: () => void }) {
  const total = state.totalBytes || VOICE_MODEL.totalBytes;
  const pct = total > 0 ? Math.min(100, Math.round((state.downloadedBytes / total) * 100)) : 0;
  const sizeLabel = formatVoiceBytes(total);

  return (
    <div className="voice-card" role="dialog" aria-label="Voice typing setup">
      <div className="voice-card-head">
        <strong>Voice typing on this computer</strong>
        <button className="icon-btn" onClick={onClose} aria-label="Close voice typing setup" title="Close">×</button>
      </div>
      <p className="muted small">
        Turns speech into text offline for every agent. Audio never leaves this computer and is never saved.
      </p>
      {state.status === "not-installed" && (
        <>
          <p className="small">
            One-time download: <strong>{sizeLabel}</strong> ({VOICE_MODEL.displayName}). Nothing is downloaded until you agree.
          </p>
          <div className="voice-card-actions">
            <button className="btn-small primary" onClick={() => { void window.agents.voice.download(); }}>
              Download ({sizeLabel})
            </button>
            <button className="btn-small" onClick={onClose}>Not now</button>
          </div>
        </>
      )}
      {state.status === "downloading" && (
        <>
          <div className="voice-progress" role="progressbar" aria-label="Downloading speech model" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="voice-progress-bar" style={{ width: `${pct}%` }} />
          </div>
          <div className="voice-card-meta">
            <span className="muted small" role="status">
              Downloading… {pct}% ({formatVoiceBytes(state.downloadedBytes)} / {sizeLabel})
            </span>
            <button className="btn-small" onClick={() => { void window.agents.voice.cancel(); }}>Cancel</button>
          </div>
        </>
      )}
      {state.status === "error" && (
        <>
          <p className="voice-error" role="alert">{state.error || "Download failed. Try again."}</p>
          <div className="voice-card-actions">
            <button className="btn-small primary" onClick={() => { void window.agents.voice.download(); }}>Try again</button>
            <button className="btn-small" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </div>
  );
}
