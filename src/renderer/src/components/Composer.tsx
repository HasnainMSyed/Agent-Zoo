import { usePictures } from "../usePictures";
import { Pictures } from "./Pictures";
import { PromptEditor } from "./PromptEditor";
import { useMentions } from "../together/useMentions";
import { EffortSlider, effortColor, effortName } from "./EffortSlider";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { modelInUse, type ModelOption, type SlashCommand } from "@shared/commands";
import { formatDuration, type AgentVoice } from "../voice";
import { useVoiceDictation } from "../useVoiceDictation";
import { VoiceSetupCard } from "./VoiceSetupCard";

export const MicIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const StopIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" /></svg>
);

const DocIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9zM13 3v6h6M9 13h6M9 17h4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const RUN_LABEL: Record<SlashCommand["run"], string | null> = { send: null, action: null, model: "Picker", effort: "Picker", terminal: "Opens in Terminal", panel: "Panel" };

/** Ranks commands for the "/" menu: names that start with the query first, then ones that contain it. */
function matchCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(q));
  const contains = commands.filter((c) => !c.name.toLowerCase().startsWith(q) && (c.name.toLowerCase().includes(q) || (q.length > 2 && c.description.toLowerCase().includes(q))));
  return [...starts, ...contains].slice(0, 50);
}

function ModelPicker({ models, model, effort, running, focus, onPick, onClose }: {
  models: ModelOption[]; model?: string; effort?: string; running: boolean; focus: "model" | "effort";
  onPick: (model?: string, effort?: string) => void; onClose: () => void;
}) {
  const current = modelInUse(models, model);
  const efforts = current?.efforts ?? [...new Set(models.flatMap((m) => m.efforts ?? []))];
  return (
    <div className="picker" role="dialog" aria-label="Model and effort">
      <div className="picker-head"><strong>{focus === "effort" ? "Effort" : "Model"}</strong><button onClick={onClose} aria-label="Close">×</button></div>
      {focus === "model" && (
        <div className="picker-list" role="listbox" aria-label="Models">
          {models.length === 0 && <p className="muted small">The agent hasn't listed its models yet. Send a message first, or use the Terminal tab.</p>}
          {models.map((m) => (
            <button key={m.id} role="option" aria-selected={m.id === current?.id} className="picker-row" onClick={() => onPick(m.id, undefined)}>
              <span>{m.label}{m.isDefault && <em className="model-default">Default</em>}</span>{m.description && <small>{m.description}</small>}
            </button>
          ))}
        </div>
      )}
      {efforts.length > 1 && (
        <div className="picker-efforts">
          {focus === "model" && <span className="muted small">Effort</span>}
          <EffortSlider key={current?.id} efforts={efforts} effort={effort} model={current?.label ?? model}
            busy={running} autoFocus={focus === "effort"} onPick={(e) => onPick(undefined, e)} onClose={onClose} />
        </div>
      )}
      {focus === "effort" && efforts.length < 2 && <p className="muted small">This model doesn't offer effort levels.</p>}
    </div>
  );
}

export function Composer({ running, disabled, onSend, onQueue, onStop, mascot, status, commands, models, model, effort, onCommand, onPickModel, panel, modeLabel, onMode, draft, onDraft, pictures, onPictures, big, onBig, voice, onVoiceTerminal }: {
  running: boolean; disabled?: boolean; onSend: (text: string, images?: string[]) => void; onQueue?: (text: string, images?: string[]) => void; onStop: () => void; mascot: ReactNode; status: string;
  commands: SlashCommand[]; models: ModelOption[]; model?: string; effort?: string;
  onCommand: (cmd: SlashCommand, args: string) => void; onPickModel: (model?: string, effort?: string) => void;
  /** An open panel (Claude's /mcp, /status, /context, mode), drawn above the input box. */
  panel?: ReactNode; modeLabel?: string; onMode?: () => void;
  draft: string; onDraft: (text: string) => void;
  /** Pictures waiting to go with the message, kept per session like the draft. */
  pictures: string[]; onPictures: (images: string[]) => void;
  /** Expanded in place as a Markdown document inside the same prompt box. */
  big?: boolean; onBig: (on: boolean) => void;
  voice?: AgentVoice; onVoiceTerminal?: () => void;
}) {
  const [text, setText] = useState(draft);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [picker, setPicker] = useState<null | "model" | "effort">(null);
  const [commitCursor, setCommitCursor] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  const setValue = (v: string) => {
    setText(v); onDraft(v); setHighlight(0); setDismissed(false); setCommitCursor(null);
  };

  const dict = useVoiceDictation(text, (committed, cursor) => {
    setText(committed);
    onDraft(committed);
    setHighlight(0);
    setDismissed(false);
    setCommitCursor(cursor);
    requestAnimationFrame(() => {
      const box = ref.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(cursor, cursor);
    });
  });

  const pics = usePictures(pictures, onPictures, dict.setError);
  const sendable = Boolean(text.trim() || pics.images.length);

  // The menu shows while typing a command name: "/" followed by no space yet.
  const query = !big && !dict.active ? /^\/(\S*)$/.exec(text)?.[1] : undefined;
  const matches = useMemo(() => (query === undefined ? [] : matchCommands(commands, query)), [commands, query]);
  const menuOpen = query !== undefined && !dismissed && matches.length > 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 240) + "px"; }
  }, [dict.displayText, big]);

  // Keep the compact textarea scrolled to the live caret while dictating.
  useEffect(() => {
    const el = ref.current;
    if (!el || big || !dict.active || dict.liveCursor === null) return;
    el.setSelectionRange(dict.liveCursor, dict.liveCursor);
    el.scrollTop = el.scrollHeight;
  }, [dict.displayText, dict.liveCursor, dict.active, big]);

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
    if (!sendable || disabled || dict.active) return;
    if (mentions.submit(t)) { setValue(""); if (pics.images.length) dict.setNote("Letters to other agents only carry words, so the pictures are still here."); return; }
    const m = /^\/(\S+)\s*([\s\S]*)$/.exec(t);
    const cmd = m && commands.find((c) => c.name === m[1]);
    if (cmd) { if (!running || cmd.run === "terminal" || cmd.run === "panel" || cmd.run === "model" || cmd.run === "effort") run(cmd, m![2]!.trim()); return; }
    if (running && !onQueue) return;
    (running ? onQueue! : onSend)(t, pics.images.length ? pics.images : undefined);
    setValue(""); pics.clear();
  };

  const inUse = modelInUse(models, model), modelLabel = inUse?.label ?? model ?? models.find((m) => m.isDefault)?.label;

  const captureTextareaSelection = () => {
    const el = ref.current;
    if (el) dict.captureSelection(el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length);
  };

  const sendActions = (
    <>
      <button
        className={`mic ${dict.status === "recording" ? "recording" : ""} ${dict.status === "transcribing" ? "busy" : ""}`}
        onMouseDown={!big ? captureTextareaSelection : undefined}
        onClick={() => { if (!big) captureTextareaSelection(); void dict.toggle(); }}
        disabled={disabled || dict.status === "starting" || dict.status === "transcribing"}
        aria-pressed={dict.status === "recording"}
        aria-label={dict.status === "recording" ? "Stop voice recording" : dict.status === "starting" ? "Opening microphone" : dict.status === "transcribing" ? "Transcribing speech" : "Voice typing"}
        title={dict.status === "recording" ? "Stop recording and keep text (Esc cancels)" : dict.status === "transcribing" ? "Finishing transcription on this computer…" : "Voice typing on this computer (click to speak)"}>
        {dict.status === "recording" ? <StopIcon /> : <MicIcon />}
      </button>
      {running
        ? <>
            {onQueue && sendable && <button className="send queue" onClick={() => { submit(); if (big) onBig(false); }} disabled={disabled || dict.active} aria-label="Queue message">Queue</button>}
            <button className="send stop" onClick={onStop} aria-label="Stop">Stop</button>
          </>
        : <button className="send" onClick={() => { submit(); if (big) onBig(false); }} disabled={!sendable || disabled || dict.active} aria-label="Send">Send</button>}
    </>
  );

  return (
    <div className={`composer ${big ? "doc" : ""}`}>
      <div className="composer-mascot">{mascot}<span className="composer-status">{status}</span>
        {!big && (
          <button className={`doc-btn ${dict.displayText.trim() ? "typing" : ""}`} onClick={() => onBig(true)} disabled={disabled}
            title="Expand the message box for a longer prompt with headings and lists. Enter never sends it.">
            <DocIcon />Write as a document
          </button>
        )}
      </div>
      {!big && mentions.menu}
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
      {!picker && !dict.setupOpen && panel}
      {dict.setupOpen && dict.voiceModel.status !== "installed" && <VoiceSetupCard state={dict.voiceModel} onClose={() => dict.setSetupOpen(false)} />}
      {picker && <ModelPicker models={models} model={model} effort={effort} running={running} focus={picker} onClose={() => setPicker(null)} onPick={(m, e) => { onPickModel(m, e); if (m) setPicker(null); }} />}
      <div className={`composer-box ${big ? "doc" : ""} ${dict.active ? "live" : ""} ${pics.over ? "picture-over" : ""}`} onPasteCapture={pics.onPasteCapture} {...pics.drop}>
        {pics.images.length > 0 && <Pictures images={pics.images} onRemove={pics.remove} />}
        {big ? (
          <PromptEditor
            text={dict.displayText}
            onChange={setValue}
            onClose={() => { onBig(false); requestAnimationFrame(() => ref.current?.focus()); }}
            onSelectionChange={dict.captureSelection}
            readOnly={dict.active || Boolean(disabled)}
            cursor={dict.active ? dict.liveCursor : commitCursor}
            actions={sendActions}
          />
        ) : (
          <>
            <textarea id="prompt" ref={ref} rows={1} value={dict.displayText} disabled={disabled} readOnly={dict.active}
              placeholder={running ? (onQueue ? "Type a follow-up to queue, or press Esc to stop" : "Working… press Esc to stop") : "Ask for a change, a fix, or an explanation. Type / for commands"}
              onChange={(e) => { setValue(e.target.value); captureTextareaSelection(); }}
              onSelect={captureTextareaSelection}
              onKeyUp={captureTextareaSelection}
              onClick={captureTextareaSelection}
              onKeyDown={(e) => {
                if (dict.active) return;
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
            {sendActions}
          </>
        )}
      </div>
      {(dict.status || dict.note || dict.error) && (
        <div className="voice-actions">
          {dict.status === "recording" && (
            <>
              <span className="voice-dot" aria-hidden="true" />
              <span className="voice-status" role="status">Listening {formatDuration(dict.elapsedSec)}</span>
              <button className="model-chip voice-action recording" onClick={() => { void dict.toggle(); }}>Stop</button>
              <button className="model-chip" onClick={dict.cancel}>Cancel (Esc)</button>
            </>
          )}
          {dict.status === "starting" && (
            <>
              <span className="voice-status" role="status">Opening microphone…</span>
              <button className="model-chip" onClick={dict.cancel}>Cancel (Esc)</button>
            </>
          )}
          {dict.status === "transcribing" && (
            <>
              <span className="spinner voice-spin" aria-hidden="true" />
              <span className="voice-status" role="status">Finishing on this computer…</span>
              <button className="model-chip" onClick={dict.cancel}>Cancel (Esc)</button>
            </>
          )}
          {!dict.status && dict.note && (
            <>
              <span className="voice-status" role="status">{dict.note}</span>
              <button className="icon-btn voice-dismiss" onClick={() => dict.setNote("")} aria-label="Dismiss notice">×</button>
            </>
          )}
          {dict.error && (
            <>
              <span className="voice-error" role="alert">{dict.error}</span>
              <button className="icon-btn voice-dismiss" onClick={() => dict.setError("")} aria-label="Dismiss error">×</button>
            </>
          )}
        </div>
      )}
      <div className="composer-foot">
        <button className="model-chip" onClick={() => setPicker(picker === "model" ? null : "model")} title="Choose the model and effort">
          {modelLabel ?? "Model"}{effort && <> · <span style={{ color: effortColor(inUse?.efforts, effort) }}>{effortName(effort)}</span></>}<span aria-hidden="true"> ▾</span>
        </button>
        {modeLabel && onMode && (
          <button className="model-chip" onClick={onMode} title="Choose what the agent may do without asking">
            {modeLabel}<span aria-hidden="true"> ▾</span>
          </button>
        )}
        {voice?.terminal && onVoiceTerminal && (
          <button className="model-chip voice-action" onClick={onVoiceTerminal} disabled={disabled || running || dict.active}
            title={running ? "Wait for the agent to finish, or stop it, to talk" : voice.terminal.title}>
            {voice.terminal.label}
          </button>
        )}
        <span className="composer-hint">{big ? "Writing as a document · Enter adds a new line" : running && onQueue ? "Enter to queue · Shift+Enter for a new line · Esc to stop" : `Enter to send · Shift+Enter for a new line · / for commands${running ? " · Esc to stop" : ""}`}</span>
      </div>
    </div>
  );
}
