// Shared live voice typing hook for both the compact prompt box and the expanded document editor.
// Keeps the underlying draft untouched while recording: Esc restores it, Stop commits the final text.

import { useEffect, useRef, useState } from "react";
import { insertTranscriptAtCursor } from "@shared/voice";
import { dictateLocal } from "./voice";
import { loadSettings } from "./settings";
import { useVoiceModelState } from "./components/VoiceSetupCard";

export type DictationStatus = "starting" | "recording" | "transcribing" | null;

interface DictationJob {
  controller: AbortController;
  stop?: () => void;
}

export function useVoiceDictation(
  draftText: string,
  onCommit: (text: string, cursor: number) => void,
) {
  const voiceModel = useVoiceModelState();
  const [setupOpen, setSetupOpen] = useState(false);
  const [status, setStatus] = useState<DictationStatus>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveText, setLiveText] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const jobRef = useRef<DictationJob | null>(null);
  const selectionRef = useRef<{ start: number; end: number } | null>(null);
  const baseRef = useRef<{ text: string; start: number; end: number }>({ text: "", start: 0, end: 0 });
  const prevModelStatus = useRef(voiceModel.status);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  useEffect(() => () => jobRef.current?.controller.abort(), []);

  useEffect(() => {
    if (prevModelStatus.current !== "installed" && voiceModel.status === "installed" && setupOpen) {
      setSetupOpen(false);
      setNote("Voice typing is ready. Click the microphone to start.");
    }
    prevModelStatus.current = voiceModel.status;
  }, [voiceModel.status, setupOpen]);

  useEffect(() => {
    if (status !== "recording") { setElapsedSec(0); return; }
    const started = Date.now();
    const id = setInterval(() => setElapsedSec(Math.floor((Date.now() - started) / 1000)), 500);
    return () => clearInterval(id);
  }, [status]);

  const cancel = () => {
    jobRef.current?.controller.abort();
    jobRef.current = null;
    setStatus(null);
    setLiveText("");
  };

  useEffect(() => {
    if (!status && !setupOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (jobRef.current) cancel();
      else setSetupOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [status, setupOpen]);

  const captureSelection = (start: number, end: number) => {
    if (!jobRef.current) selectionRef.current = { start, end };
  };

  const toggle = async () => {
    if (jobRef.current) { jobRef.current.stop?.(); return; }
    setError("");
    setNote("");

    if (voiceModel.status !== "installed") {
      setSetupOpen((open) => !open);
      return;
    }

    setSetupOpen(false);
    const len = draftText.length;
    const sel = selectionRef.current;
    const start = sel ? Math.max(0, Math.min(len, sel.start)) : len;
    const end = sel ? Math.max(start, Math.min(len, sel.end)) : start;
    baseRef.current = { text: draftText, start, end };

    const controller = new AbortController();
    const job: DictationJob = { controller };
    jobRef.current = job;
    setLiveText("");
    setStatus("starting");
    let partialWarning = "";

    try {
      const transcript = await dictateLocal(controller.signal, {
        onRecording: (stop) => { job.stop = stop; setStatus("recording"); },
        onTranscribing: () => { job.stop = undefined; setStatus("transcribing"); },
        ...(loadSettings().voiceLive && { onInterim: (interim: string) => { if (!controller.signal.aborted) setLiveText(interim); } }),
        onLimitReached: () => setNote("Reached the 3-minute recording limit. Finishing up…"),
        onPartialError: (msg) => { partialWarning = msg; setNote(msg); },
      });
      if (controller.signal.aborted) return;
      const base = baseRef.current;
      const inserted = insertTranscriptAtCursor(base.text, base.start, base.end, transcript);
      selectionRef.current = { start: inserted.cursor, end: inserted.cursor };
      jobRef.current = null;
      setStatus(null);
      setLiveText("");
      if (!partialWarning) setNote("");
      commitRef.current(inserted.text, inserted.cursor);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!controller.signal.aborted) {
        setError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
      }
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setStatus(null);
        setLiveText("");
      }
    }
  };

  const livePreview = status !== null
    ? insertTranscriptAtCursor(baseRef.current.text, baseRef.current.start, baseRef.current.end, liveText)
    : null;

  return {
    voiceModel,
    setupOpen,
    setSetupOpen,
    status,
    active: status !== null,
    elapsedSec,
    note,
    setNote,
    error,
    setError,
    displayText: livePreview ? livePreview.text : draftText,
    liveCursor: livePreview ? livePreview.cursor : null,
    captureSelection,
    toggle,
    cancel,
  };
}
