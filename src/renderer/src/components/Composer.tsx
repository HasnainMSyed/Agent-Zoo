import { createPortal } from "react-dom";
import { PromptEditor } from "./PromptEditor";
import { useMentions } from "../together/useMentions";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ModelOption, SlashCommand } from "@shared/commands";
import type { AgentVoice } from "../voice";

const MicIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const DocIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9zM13 3v6h6M9 13h6M9 17h4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const RUN_LABEL: Record<SlashCommand["run"], string | null> = { send: null, action: null, model: "Picker", effort: "Picker", terminal: "Opens in Terminal", panel: "Panel" };

interface DictationJob { controller: AbortController; stop?: () => void }

/** Ranks commands for the "/" menu: names that start with the query first, then ones that contain it. */
function matchCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(q));
  const contains = commands.filter((c) => !c.name.toLowerCase().startsWith(q) && (c.name.toLowerCase().includes(q) || (q.length > 2 && c.description.toLowerCase().includes(q))));
  return [...starts, ...contains].slice(0, 50);
}

function ModelPicker({ models, model, effort, focus, onPick, onClose }: {
  models: ModelOption[]; model?: string; effort?: string; focus: "model" | "effort";
  onPick: (model?: string, effort?: string) => void; onClose: () => void;
}) {
  const current = models.find((m) => m.id === model) ?? models.find((m) => m.label === model);
  const efforts = current?.efforts ?? [...new Set(models.flatMap((m) => m.efforts ?? []))];
  return (
    <div className="picker" role="dialog" aria-label="Model and effort">
      <div className="picker-head"><strong>{focus === "effort" ? "Effort" : "Model"}</strong><button onClick={onClose} aria-label="Close">×</button></div>
      {focus === "model" && (
        <div className="picker-list" role="listbox" aria-label="Models">
          {models.length === 0 && <p className="muted small">The agent hasn't listed its models yet. Send a message first, or use the Terminal tab.</p>}
          {models.map((m) => (
            <button key={m.id} role="option" aria-selected={m.id === current?.id} className="picker-row" onClick={() => onPick(m.id, undefined)}>
              <span>{m.label}</span>{m.description && <small>{m.description}</small>}
            </button>
          ))}
        </div>
      )}
      {efforts.length > 0 && (
        <div className="picker-efforts">
          {focus === "model" && <span className="muted small">Effort</span>}
          <div className="effort-row">
            {efforts.map((e) => <button key={e} aria-pressed={e === effort} onClick={() => onPick(undefined, e)}>{e}</button>)}
          </div>
        </div>
      )}
      {focus === "effort" && efforts.length === 0 && <p className="muted small">This model doesn't offer effort levels.</p>}
    </div>
  );
}

export function Composer({ running, disabled, onSend, onQueue, onStop, mascot, status, commands, models, model, effort, onCommand, onPickModel, panel, modeLabel, onMode, draft, onDraft, big, onBig, voice, onVoiceTerminal }: {
  running: boolean; disabled?: boolean; onSend: (text: string) => void; onQueue?: (text: string) => void; onStop: () => void; mascot: ReactNode; status: string;
  commands: SlashCommand[]; models: ModelOption[]; model?: string; effort?: string;
  onCommand: (cmd: SlashCommand, args: string) => void; onPickModel: (model?: string, effort?: string) => void;
  /** An open panel (Claude's /mcp, /status, /context, mode), drawn above the input box. */
  panel?: ReactNode; modeLabel?: string; onMode?: () => void;
  draft: string; onDraft: (text: string) => void;
  /** Writing the prompt as a document, over the chat (the element it covers), instead of in the box. */
  big?: HTMLElement | null; onBig: (on: boolean) => void;
  voice?: AgentVoice; onVoiceTerminal?: () => void;
}) {
  const [text, setText] = useState(draft);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [picker, setPicker] = useState<null | "model" | "effort">(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [dictation, setDictation] = useState<"starting" | "recording" | "transcribing" | null>(null);
  const [voiceError, setVoiceError] = useState("");
  const recording = useRef<DictationJob | null>(null);
  useEffect(() => () => recording.current?.controller.abort(), []);

  // The menu shows while typing a command name: "/" followed by no space yet.
  const query = /^\/(\S*)$/.exec(text)?.[1];
  const matches = useMemo(() => (query === undefined ? [] : matchCommands(commands, query)), [commands, query]);
  const menuOpen = query !== undefined && !dismissed && matches.length > 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 240) + "px"; }
  }, [text, big]); // hidden (and without a height) while the document is open

  const setValue = (v: string) => {
    setText(v); onDraft(v); setHighlight(0); setDismissed(false);
  };

  const run = (cmd: SlashCommand, args: string) => {
    setValue("");
    if ((cmd.run === "model" || cmd.run === "effort") && !args) { setPicker(cmd.run); return; }
    if (cmd.run === "model") { onPickModel(args, undefined); return; }
    if (cmd.run === "effort") { onPickModel(undefined, args); return; }
    onCommand(cmd, args);
  };

  const choose = (cmd: SlashCommand) => {
    // Commands that take arguments wait for them; the rest run straight away.
    if (cmd.hint && cmd.run !== "model" && cmd.run !== "effort" && cmd.run !== "terminal" && cmd.run !== "panel") { setValue(`/${cmd.name} `); ref.current?.focus(); return; }
    run(cmd, "");
  };

  const mentions = useMentions(text, setValue, highlight, setHighlight, () => setDismissed(true), dismissed);
  const submit = () => {
    const t = text.trim();
    if (!t || disabled || recording.current) return;
    if (mentions.submit(t)) { setValue(""); return; }
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(t);
    const cmd = m && commands.find((c) => c.name === m[1]);
    if (cmd) { if (!running || cmd.run === "terminal" || cmd.run === "panel" || cmd.run === "model" || cmd.run === "effort") run(cmd, m![2]!.trim()); return; }
    if (running) {
      if (onQueue) { onQueue(t); setValue(""); }
      return;
    }
    onSend(t);
    setValue("");
  };

  const modelLabel = models.find((m) => m.id === model)?.label ?? model;

  const cancelDictation = () => {
    recording.current?.controller.abort();
    recording.current = null;
    setDictation(null);
  };

  const toggleDictation = async () => {
    if (recording.current) { recording.current.stop?.(); return; }
    if (!voice?.dictate) return;
    setVoiceError("");
    const controller = new AbortController();
    const job: DictationJob = { controller };
    recording.current = job;
    setDictation("starting");
    try {
      const transcript = await voice.dictate(controller.signal, {
        onRecording: (stop) => { job.stop = stop; setDictation("recording"); },
        onTranscribing: () => { job.stop = undefined; setDictation("transcribing"); },
      });
      if (controller.signal.aborted) return;
      const current = ref.current?.value ?? "";
      const separator = current && !/\s$/.test(current) ? " " : "";
      setValue(current + separator + transcript);
      ref.current?.focus();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!controller.signal.aborted) setVoiceError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      if (recording.current === job) { recording.current = null; setDictation(null); }
    }
  };

  return (
    <div className="composer" onKeyDownCapture={(e) => {
      if (e.key === "Escape" && recording.current) { e.preventDefault(); e.stopPropagation(); cancelDictation(); }
    }}>
      <div className="composer-mascot">{mascot}<span className="composer-status">{status}</span>
        <button className={`doc-btn ${text.trim() ? "typing" : ""}`} onClick={() => onBig(true)} disabled={disabled} title="More room for a long prompt, with headings and lists. Enter never sends it.">
          <DocIcon />Write as a document
        </button>
      </div>
      {mentions.menu}
      {menuOpen && (
        <div className="slash-menu" role="listbox" aria-label="Commands">
          {matches.map((c, i) => (
            <button key={c.name} role="option" aria-selected={i === highlight} className="slash-row"
              onMouseEnter={() => setHighlight(i)} onMouseDown={(e) => { e.preventDefault(); choose(c); }}
              ref={(el) => { if (i === highlight) el?.scrollIntoView({ block: "nearest" }); }}>
              <span className="slash-name">/{c.name}{c.hint && <span className="slash-hint"> {c.hint}</span>}</span>
              <span className="slash-desc">{c.description}</span>
              {RUN_LABEL[c.run] && <span className={`slash-tag ${c.run}`}>{RUN_LABEL[c.run]}</span>}
            </button>
          ))}
        </div>
      )}
      {!picker && panel}
      {picker && <ModelPicker models={models} model={model} effort={effort} focus={picker} onClose={() => setPicker(null)} onPick={(m, e) => { onPickModel(m, e); setPicker(null); }} />}
      {big && createPortal(<PromptEditor text={text} onChange={setValue} onClose={() => { onBig(false); ref.current?.focus(); }}
        status={status} canSend={Boolean(text.trim()) && !disabled && !dictation && (!running || Boolean(onQueue))} sendLabel={running ? "Queue" : "Send"} onSend={() => { submit(); onBig(false); }} />, big)}
      <div className="composer-box">
        <textarea id="prompt" ref={ref} rows={1} value={text} disabled={disabled}
          placeholder={running ? (onQueue ? "Type a follow-up to queue, or press Esc to stop" : "Working… press Esc to stop") : "Ask for a change, a fix, or an explanation. Type / for commands"}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (mentions.key(e)) return;
            if (menuOpen) {
              if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((h) => (h + 1) % matches.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => (h - 1 + matches.length) % matches.length); return; }
              if (e.key === "Tab") { e.preventDefault(); setValue(`/${matches[highlight]!.name} `); return; }
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); choose(matches[highlight]!); return; }
              if (e.key === "Escape") { e.preventDefault(); setDismissed(true); return; }
            }
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
            if (e.key === "Escape" && running) onStop();
            if (e.key === "Escape" && picker) setPicker(null);
          }} />
        {voice && !voice.dictate && (
          <button className="mic" onClick={onVoiceTerminal} disabled={disabled || running}
            aria-label={voice.terminal.title} title={running ? "Wait for the agent to finish, or stop it, to talk" : voice.terminal.title}>
            <MicIcon />
          </button>
        )}
        {running
          ? <>
              {onQueue && text.trim() && <button className="send queue" onClick={submit} disabled={disabled || Boolean(dictation)} aria-label="Queue message">Queue</button>}
              <button className="send stop" onClick={onStop} aria-label="Stop">Stop</button>
            </>
          : <button className="send" onClick={submit} disabled={!text.trim() || disabled || Boolean(dictation)} aria-label="Send">Send</button>}
      </div>
      {voice?.dictate && (
        <div className="voice-actions">
          <button className={`model-chip voice-action ${dictation === "recording" ? "recording" : ""}`} onClick={toggleDictation}
            disabled={disabled || dictation === "starting" || dictation === "transcribing"}
            title="Record a prompt draft with OpenAI transcription">
            <MicIcon />{dictation === "recording" ? "Stop dictation" : dictation === "starting" ? "Opening mic…" : dictation === "transcribing" ? "Transcribing…" : "Dictate prompt"}
          </button>
          <button className="model-chip voice-action" onClick={onVoiceTerminal} disabled={disabled || running || Boolean(dictation)}
            title={running ? "Wait for Codex to finish, or stop it, to talk" : voice.terminal.title}>Talk to Codex live</button>
          {dictation && <button className="model-chip" onClick={cancelDictation}>Cancel dictation</button>}
          <span className="voice-status" role="status">{dictation === "recording" ? "Recording" : dictation === "transcribing" ? "Transcribing your recording" : ""}</span>
          {voiceError && <span className="voice-error" role="alert">{voiceError}</span>}
        </div>
      )}
      <div className="composer-foot">
        <button className="model-chip" onClick={() => setPicker(picker === "model" ? null : "model")} title="Choose the model and effort">
          {modelLabel ?? "Model"}{effort ? ` · ${effort}` : ""}<span aria-hidden="true"> ▾</span>
        </button>
        {modeLabel && onMode && (
          <button className="model-chip" onClick={onMode} title="Choose what the agent may do without asking">
            {modeLabel}<span aria-hidden="true"> ▾</span>
          </button>
        )}
        <span className="composer-hint">{running && onQueue ? "Enter to queue · Shift+Enter for a new line · Esc to stop" : `Enter to send · Shift+Enter for a new line · / for commands${running ? " · Esc to stop" : ""}`}</span>
      </div>
    </div>
  );
}
