// The Settings page, in tabs: General (profile, accounts, feedback, about), Appearance (theme, mascots),
// Technical (sessions, alerts, shortcuts, your settings) and Coffee.
// Nothing here leaves the computer; sign-in and sign-out run each agent's own command.

import { desktopAlert, playSound } from "../alerts";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentId } from "@shared/events";
import { AGENT_MODES, type AccountInfo, type UsageLimits } from "@shared/commands";
import { AGENT_COLOR_DEFAULTS, CUSTOM_DEFAULT, DEFAULT_SETTINGS, THEME_TOKENS, parseSettings, parseTheme, type CustomTheme, type Settings, type ThemeToken } from "../settings";
import { packFor, type MascotPack } from "../mascots";
import type { MascotState } from "../state";
import { Mascot } from "./Mascot";
import { AvatarPicker } from "./Avatar";
import { openReport } from "./ReportDialog";
import { StarButton } from "./StarPrompt";
import { CoffeeCard } from "./Coffee";
import { RemoveCard } from "./RemoveCard";
import { feedbackCount } from "./Feedback";
import { AGENT_NAMES, LimitBars } from "./Usage";
import { TerminalView, clearTerminalBuffer } from "./TerminalView";
import { VOICE_MODEL, formatVoiceBytes } from "@shared/voice";
import { resetVoiceWorker } from "../voice";
import { installedFonts } from "../fonts";
import { useVoiceModelState } from "./VoiceSetupCard";

const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];


import { MailSettings } from "../together/MailSettings";
import { Favourites } from "../together/Favourites";
import { HelperSettings } from "../together/HelperSettings";
import { ConversationSettings } from "../together/ConversationSettings";
import { RemoteSettings } from "../together/RemoteSettings";

export type SettingsTab = "general" | "appearance" | "technical" | "together" | "coffee";
const TABS: [SettingsTab, string, string][] = [
  ["general", "General", "Profile, accounts, about"],
  ["appearance", "Appearance", "Theme, colours, mascots"],
  ["technical", "Technical", "Sessions, voice, alerts"],
  ["together", "Together", "Mail, helpers, phone"],
  ["coffee", "Coffee", "Support Agent Zoo"],
];
const icon = (d: string) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
const TAB_ICONS: Record<SettingsTab, ReactNode> = {
  general: icon("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0"),
  appearance: icon("M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.2 0-1.1.9-2 2-2h2.3A4.7 4.7 0 0 0 21 9.8C21 6 17 3 12 3zM7.5 12.5h.01M9.5 8h.01M14.5 8h.01"),
  technical: icon("M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4"),
  together: icon("M4 6h16v12H4zM4 7l8 6 8-6"),
  coffee: icon("M5 9h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3c-.8 1 .8 2 0 3M12 3c-.8 1 .8 2 0 3"),
};

const mod = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl";
const SHORTCUTS: [string[], string][] = [
  [[mod, "K"], "Command palette: sessions, folders and actions"],
  [[mod, "Shift", "P"], "Command palette (the editor habit)"],
  [[mod, "1 – 9"], "Go to a project in the sidebar"],
  [["Enter"], "Send a message"],
  [["Shift", "Enter"], "New line in a message"],
  [["/"], "Commands, at the start of a message"],
  [["F2"], "Rename the session you're on in the sidebar"],
  [["Esc"], "Cancel voice recording, or close a dialog"],
];

/** Settings → Appearance: the font for the app, and the one for code. */
function FontRows({ text, code, set }: { text: string; code: string; set: (key: "textFont" | "codeFont", font: string) => void }) {
  const [fonts, setFonts] = useState<{ text: string[]; code: string[] }>({ text: [], code: [] });
  useEffect(() => { let here = true; void installedFonts().then((f) => { if (here) setFonts(f); }); return () => { here = false; }; }, []);
  const pick = (label: string, value: string, key: "textFont" | "codeFont", usual: [string, string][], list: string[]) => (
    <select className="text-input font-pick" aria-label={label} value={value} onChange={(e) => set(key, e.target.value)}>
      {usual.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      {value && !usual.some(([id]) => id === value) && !list.includes(value) && <option value={value}>{value}</option>}
      {list.length > 0 && <optgroup label="On this computer">{list.map((f) => <option key={f} value={f}>{f}</option>)}</optgroup>}
    </select>
  );
  return <>
    <Row title="Font" hint="For the whole app">{pick("Font", text, "textFont", [["", "Default"], ["sans", "Your system's font"], ["serif", "Book style (serif)"]], fonts.text)}</Row>
    <Row title="Code font" hint="For code, output and terminals">{pick("Code font", code, "codeFont", [["", "Default"]], fonts.code)}</Row>
  </>;
}

/** A piece of chat in the chosen size and fonts. */
function TextSample() {
  return (
    <div className="text-sample" aria-label="Example">
      <small>This is how your chats look</small>
      <div className="md"><p>The tests pass now. I changed two files and left the prices as they were.</p><pre><code>{"const total = price * (1 + tax); // 0O 1lI"}</code></pre></div>
    </div>
  );
}

/** Settings → Technical → Voice typing: shows speech model install status, size, download and removal. */
function VoiceSettings({ live, onLive }: { live: boolean; onLive: (v: boolean) => void }) {
  const voice = useVoiceModelState();
  const [removeArmed, setRemoveArmed] = useState(false);
  const [note, setNote] = useState("");
  const total = voice.totalBytes || VOICE_MODEL.totalBytes;
  const pct = total > 0 ? Math.min(100, Math.round((voice.downloadedBytes / total) * 100)) : 0;
  const sizeLabel = formatVoiceBytes(voice.status === "installed" ? voice.installedBytes : total);

  const remove = async () => {
    setRemoveArmed(false);
    setNote("");
    resetVoiceWorker();
    await window.agents.voice.remove();
    setNote("Speech model removed.");
  };

  return (
    <section id="set-voice" className="set-card">
      <h2>Voice typing</h2>
      <Row
        title="Speech model"
        hint={`${VOICE_MODEL.displayName}. Runs offline on this computer; audio never leaves this computer and is never saved.`}
      >
        <div className="voice-set-control">
          {voice.status === "installed" && (
            <>
              <span className="muted small">Installed · {sizeLabel}</span>
              <button
                className={`btn-small ${removeArmed ? "danger" : ""}`}
                onBlur={() => setRemoveArmed(false)}
                onClick={() => { if (!removeArmed) { setRemoveArmed(true); return; } void remove(); }}
              >
                {removeArmed ? "Click again to remove" : "Remove speech model"}
              </button>
            </>
          )}
          {voice.status === "not-installed" && (
            <>
              <span className="muted small">Not installed · {sizeLabel}</span>
              <button className="btn-small primary" onClick={() => { setNote(""); void window.agents.voice.download(); }}>
                Download ({sizeLabel})
              </button>
            </>
          )}
          {voice.status === "downloading" && (
            <>
              <span className="muted small" role="status">Downloading… {pct}% ({formatVoiceBytes(voice.downloadedBytes)} / {sizeLabel})</span>
              <button className="btn-small" onClick={() => { void window.agents.voice.cancel(); }}>Cancel</button>
            </>
          )}
          {voice.status === "error" && (
            <>
              <span className="voice-error" role="alert">{voice.error || "Download failed."}</span>
              <button className="btn-small primary" onClick={() => { setNote(""); void window.agents.voice.download(); }}>Try again</button>
            </>
          )}
        </div>
      </Row>
      {voice.status === "downloading" && (
        <div className="voice-progress" role="progressbar" aria-label="Downloading speech model" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="voice-progress-bar" style={{ width: `${pct}%` }} />
        </div>
      )}
      {note && <span className="muted small" role="status">{note}</span>}
      <Row title="Show words while I speak" hint="Off: the text appears once, after you press Stop">
        <Toggle label="Show words while I speak" on={live} onChange={onLive} />
      </Row>
    </section>
  );
}

export function Choice<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => <button key={v} role="radio" aria-checked={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}

export function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <div className="set-row"><div className="set-label"><span>{title}</span>{hint && <small>{hint}</small>}</div><div className="set-control">{children}</div></div>;
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button className="toggle" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}><span /></button>;
}

/** Runs an agent's sign-in or sign-out in a small terminal, then refreshes the account cards. */
function AccountTerminal({ agent, action, onDone }: { agent: AgentId; action: "login" | "logout"; onDone: () => void }) {
  const [id, setId] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    let mine: string | null = null;
    let alive = true;
    window.agents.accountRun(agent, action).then((tid) => { mine = tid; if (alive) setId(tid); else window.agents.accountClose(tid); });
    const off = window.agents.onEvent((sid, e) => { if (sid === mine && e.kind === "exited") setEnded(true); });
    return () => { alive = false; off(); if (mine) { window.agents.accountClose(mine); clearTerminalBuffer(mine); } };
  }, [agent, action]);
  return (
    <div className="account-term" data-skin={agent}>
      <div className="account-term-head">
        <strong>{action === "login" ? "Sign in to" : "Sign out of"} {AGENT_NAMES[agent]}</strong>
        <span className="muted small">{ended ? "Finished." : "Follow the steps below."}</span>
        <button className="btn-small" onClick={onDone}>{ended ? "Done" : "Cancel"}</button>
      </div>
      {id && <TerminalView sessionId={id} />}
    </div>
  );
}

/** A colour as #rrggbb (colour inputs need that form); computed colours come back as rgb(). */
function toHex(c: string): string {
  const v = c.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + [...v.slice(1)].map((x) => x + x).join("").toLowerCase();
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(v);
  return m ? "#" + m.slice(1, 4).map((n) => Math.round(Number(n)).toString(16).padStart(2, "0")).join("") : "#000000";
}

/** The base palette's colours right now (light or dark), read from a hidden sample of that skin. */
function baseColors(base: AgentId): Record<ThemeToken, string> {
  const probe = document.createElement("div");
  probe.dataset.skin = base;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out = Object.fromEntries(THEME_TOKENS.map(([t]) => [t, toHex(cs.getPropertyValue(t))])) as Record<ThemeToken, string>;
  probe.remove();
  return out;
}

/** Settings → Appearance → Custom: a base palette with any colours changed, for light and dark separately. */
function ThemeEditor({ theme, dark, onChange }: { theme: CustomTheme; dark: boolean; onChange: (t: CustomTheme) => void }) {
  const mode = dark ? "dark" : "light";
  const base = baseColors(theme.base);
  const mine = theme[mode];
  const [note, setNote] = useState("");
  const setToken = (t: ThemeToken, v: string | null) => {
    const next = { ...mine };
    if (v === null || v === base[t]) delete next[t]; else next[t] = v;
    onChange({ ...theme, [mode]: next });
  };
  return (
    <div className="theme-editor">
      <div className="theme-editor-head">
        <Choice label="Start from" value={theme.base} onChange={(v) => onChange({ ...theme, base: v })} options={[["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["gemini", "Gemini"]]} />
        <span className="muted tiny">Editing the {mode} colours. Switch Theme above to edit the {dark ? "light" : "dark"} ones.</span>
      </div>
      <div className="theme-grid">
        {THEME_TOKENS.map(([t, label]) => (
          <label key={t} className={`theme-swatch ${mine[t] ? "changed" : ""}`}>
            <input type="color" value={mine[t] ?? base[t]} onChange={(e) => setToken(t, e.target.value)} />
            <span>{label}</span>
            {mine[t] && <button className="swatch-reset" onClick={(e) => { e.preventDefault(); setToken(t, null); }} aria-label={`Reset ${label}`} title="Back to the base colour">↺</button>}
          </label>
        ))}
      </div>
      <div className="theme-actions">
        <button className="btn-small" onClick={() => onChange({ ...theme, [mode]: {} })} disabled={!Object.keys(mine).length}>Reset {mode} colours</button>
        <button className="btn-small" onClick={() => { navigator.clipboard.writeText(JSON.stringify(theme, null, 1)).then(() => setNote("Copied. Paste it anywhere to share it."), () => setNote("Couldn't copy.")); }}>Copy theme</button>
        <button className="btn-small" onClick={async () => {
          const t = parseTheme(await navigator.clipboard.readText().catch(() => ""));
          if (t) { onChange(t); setNote("Theme pasted."); } else setNote("The clipboard doesn't hold a theme.");
        }}>Paste theme</button>
        {note && <span className="muted tiny" role="status">{note}</span>}
      </div>
    </div>
  );
}

export function SettingsPage({ update, onUpdate, settings, onChange, dark, user, version, usage, onClose, packs, onMakeMascot, onPacksChanged, onFeedback, tab, onTab }: {
  /** The new version on offer, if any; onUpdate brings its window back. */
  update?: string; onUpdate: () => void;
  settings: Settings; onChange: (s: Settings) => void; dark: boolean; user: string; version: string;
  usage: Partial<Record<AgentId, UsageLimits>>; onClose: () => void;
  packs: MascotPack[]; onMakeMascot: (agent: AgentId, description: string) => void; onFeedback: () => void; onPacksChanged: () => void;
  tab: SettingsTab; onTab: (t: SettingsTab) => void;
}) {
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });
  const [accts, setAccts] = useState<Record<AgentId, AccountInfo> | null>(null);
  const [term, setTerm] = useState<{ agent: AgentId; action: "login" | "logout" } | null>(null);
  const refresh = useCallback(() => { setAccts(null); window.agents.accounts().then(setAccts).catch(() => {}); }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const [updateNote, setUpdateNote] = useState("");
  const [dataNote, setDataNote] = useState("");
  const [resetArmed, setResetArmed] = useState(false);
  const given = feedbackCount();
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bodyRef.current?.scrollTo({ top: 0 }); }, [tab]);

  const name = settings.displayName || user || "You";

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings">
        <div className="settings-title"><h1>Settings</h1><button className="icon-btn" onClick={onClose} aria-label="Close settings" title="Close settings">×</button></div>
        <div role="tablist" aria-orientation="vertical" className="settings-tabs">
          {TABS.map(([id, label, sub]) => (
            <button key={id} role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls="settings-panel" className={tab === id ? "on" : ""} onClick={() => onTab(id)}>
              <span className="tab-icon" aria-hidden="true">{TAB_ICONS[id]}</span>
              <span className="tab-text"><span>{label}</span><small>{sub}</small></span>
            </button>
          ))}
        </div>
      </nav>
      <div className="settings-body" ref={bodyRef} id="settings-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "general" && <>
        <section id="set-profile" className="set-card">
          <h2>Profile</h2>
          <div className="profile-head">
            <div><strong>{name}</strong><span className="muted small">A local profile on this computer. There's no Agent Zoo account; each agent keeps its own sign-in.</span></div>
          </div>
          <AvatarPicker choice={settings.avatar} name={name} packs={packs} onChange={(a) => set("avatar", a)} />
          <Row title="Display name" hint={`Leave empty to use your computer's user name (${user || "unknown"})`}>
            <input className="text-input" value={settings.displayName} placeholder={user} onChange={(e) => set("displayName", e.target.value)} />
          </Row>
        </section>

        <section id="set-accounts" className="set-card">
          <div className="set-card-head"><h2>Agents &amp; accounts</h2><button className="btn-small" onClick={refresh}>Refresh</button></div>
          {term && <AccountTerminal key={`${term.agent}-${term.action}`} agent={term.agent} action={term.action} onDone={() => { setTerm(null); refresh(); }} />}
          <div className="account-list">
            {AGENTS.map((a) => {
              const info = accts?.[a];
              const plan = info?.plan ?? usage[a]?.plan;
              const state = !info ? "checking" : !info.installed ? "missing" : info.signedIn ? "in" : info.signedIn === false ? "out" : "unknown";
              const label = { checking: "Checking…", missing: "Not installed", in: "Signed in", out: "Signed out", unknown: "Unknown" }[state];
              return (
                <div key={a} className="account-card" data-skin={a}>
                  <Mascot pack={packFor(a)} state="idle" size={38} />
                  <div className="account-main">
                    <div className="account-name"><strong>{AGENT_NAMES[a]}</strong><span className={`acct-pill ${state}`}>{label}</span></div>
                    <div className="muted small">{[plan, info?.method, info?.who].filter(Boolean).join(" · ") || (state === "missing" ? `Install the ${a} CLI to use it here.` : "")}</div>
                    {usage[a]?.windows.length ? <LimitBars usage={usage[a]} compact /> : null}
                  </div>
                  {info?.installed && (
                    <div className="account-actions">
                      {info.signedIn
                        ? <button className="btn-small" onClick={() => setTerm({ agent: a, action: "logout" })}>Sign out</button>
                        : <button className="btn-small primary" onClick={() => setTerm({ agent: a, action: "login" })}>Sign in</button>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section id="set-feedback" className="set-card">
          <h2>Feedback</h2>
          <Row title="Ask me how it's going" hint="Every few days, after an agent finishes, a small card asks. Two weeks off after you answer.">
            <Toggle label="Ask me how it's going" on={settings.askFeedback} onChange={(v) => set("askFeedback", v)} />
          </Row>
          <Row title="Star reminder" hint="Now and then, after an agent finishes, a small window asks for a star on GitHub. Four times at most.">
            <Toggle label="Star reminder" on={settings.askStar} onChange={(v) => set("askStar", v)} />
          </Row>
          <Row title="Tell us now" hint={given ? `You've given feedback ${given} time${given === 1 ? "" : "s"}. Thank you.` : "Bad, fine or good, with a note if you like"}>
            <button className="btn-small" onClick={onFeedback}>Give feedback</button>
          </Row>
        </section>

        <section id="set-about" className="set-card">
          <div className="set-card-head"><h2>About</h2><span className="set-card-buttons">{update && <button className="btn-small primary" onClick={onUpdate}>Update to {update}</button>}<button className="btn-small" disabled={updateNote === "Checking…"} onClick={() => { setUpdateNote("Checking…"); window.agents.updateCheck().then(setUpdateNote, () => setUpdateNote("Couldn't check for updates.")); }}>Check for updates</button></span></div>
          {updateNote && <span className="muted small" role="status">{updateNote}</span>}
          <dl className="about">
            <dt>Agent Zoo</dt><dd>{version}</dd>
            {AGENTS.map((a) => (
              <Fragment key={a}><dt>{AGENT_NAMES[a]}</dt><dd>{accts ? (accts[a].installed ? accts[a].version ?? "installed" : "not installed") : "…"}</dd></Fragment>
            ))}
          </dl>
          <div className="about-links">
            <StarButton className="btn-small" />
            <button className="btn-small" onClick={openReport}>Report a problem</button>
          </div>
        </section>

        <RemoveCard />
        </>}

        {tab === "appearance" && <>
        <section id="set-appearance" className="set-card">
          <h2>Appearance</h2>
          <Row title="Theme"><Choice label="Theme" value={settings.theme} onChange={(v) => set("theme", v)} options={[["system", "System"], ["light", "Light"], ["dark", "Dark"]]} /></Row>
          <Row title="Colours" hint="Follow the agent you're working with, or keep one look everywhere">
            <Choice label="Colours" value={settings.skin} onChange={(v) => set("skin", v)} options={[["agent", "Follow agent"], ["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["gemini", "Gemini"], ["custom", "Custom"]]} />
          </Row>
          {settings.skin === "custom" && <ThemeEditor theme={settings.customTheme ?? CUSTOM_DEFAULT} dark={dark} onChange={(t) => set("customTheme", t)} />}
          <Row title="Agent colours" hint="Used for session dots and agent markers">
            <div className="color-row">
              {AGENTS.map((a) => (
                <label key={a} className="color-pick" title={AGENT_NAMES[a]}>
                  <input type="color" value={settings.agentColors[a]} onChange={(e) => set("agentColors", { ...settings.agentColors, [a]: e.target.value })} />
                  <span>{AGENT_NAMES[a]}</span>
                </label>
              ))}
              <button className="btn-small" onClick={() => set("agentColors", AGENT_COLOR_DEFAULTS)}>Reset</button>
            </div>
          </Row>
          <Row title="Text size" hint="For chats, prompts, files and terminals. Buttons and menus stay the same."><Choice label="Text size" value={settings.textSize} onChange={(v) => set("textSize", v)} options={[["small", "Small"], ["default", "Default"], ["large", "Large"], ["larger", "Larger"]]} /></Row>
          <FontRows text={settings.textFont} code={settings.codeFont} set={set} />
          <TextSample />
          <Row title="Reduce motion" hint="Turns off folding animations and mascot movement"><Toggle label="Reduce motion" on={settings.reduceMotion} onChange={(v) => set("reduceMotion", v)} /></Row>
        </section>

        <section id="set-mascots" className="set-card">
          <MascotSettings settings={settings} set={set} packs={packs} accts={accts} onMake={onMakeMascot} onChanged={onPacksChanged} />
        </section>
        </>}

        {tab === "technical" && <>
        <section id="set-defaults" className="set-card">
          <h2>Sessions</h2>
          <Row title="Reopen where you left off" hint="At launch, the session you were last in starts again. The others stay in the sidebar until you open them.">
            <Toggle label="Reopen where you left off" on={settings.reopenLast} onChange={(v) => set("reopenLast", v)} />
          </Row>
          <Row title="Agent picked first" hint="On a project's start card">
            <Choice label="Default agent" value={settings.defaultAgent} onChange={(v) => set("defaultAgent", v)} options={[["last", "Last used"], ["claude", "Claude"], ["codex", "Codex"], ["grok", "Grok"], ["gemini", "Gemini"]]} />
          </Row>
          <Row title="What agents may do" hint="When you start a session. A helper starts with it too, as long as that's no more than the chat it works for may do, and you can change it before you allow the helper.">
            <div className="mode-rows">
              {([["claude", "claudeMode", "Ask before edits"], ["codex", "codexMode", "As set in Codex"], ["gemini", "geminiMode", "Ask before commands"]] as const).map(([agent, key, usual]) => (
                <label key={agent}><span>{agent === "claude" ? "Claude" : agent === "codex" ? "Codex" : "Gemini"}</span>
                  <select className="text-input" value={settings[key]} onChange={(e) => set(key, e.target.value)}>
                    <option value="default">{usual}</option>
                    {AGENT_MODES[agent].filter((m) => m.id !== "default").map((m) => <option key={m.id} value={m.id} title={m.description}>{m.label}</option>)}
                  </select></label>
              ))}
              <small className="muted">Grok always asks before edits and commands in Chat.</small>
            </div>
          </Row>
        </section>

        <VoiceSettings live={settings.voiceLive} onLive={(v) => set("voiceLive", v)} />

        <section id="set-alerts" className="set-card">
          <h2>Alerts</h2>
          <Row title="Desktop alerts" hint="When an agent finishes, stops with an error, or needs your answer">
            <Choice label="Desktop alerts" value={settings.alerts} onChange={(v) => set("alerts", v)} options={[["background", "When I'm away"], ["always", "Always"], ["off", "Off"]]} />
          </Row>
          <Row title="Sound" hint="Rises when an agent needs you, falls on an error">
            <div className="sound-row">
              <Choice label="Sound" value={settings.sound} onChange={(v) => { set("sound", v); playSound(v); }} options={[["off", "Off"], ["chime", "Chime"], ["pop", "Pop"], ["bell", "Bell"]]} />
              {settings.sound !== "off" && <button className="btn-small" onClick={() => { playSound(settings.sound, "done"); setTimeout(() => playSound(settings.sound, "input"), 900); }}>Play</button>}
            </div>
          </Row>
          <Row title="Try it" hint="Shows a desktop alert now (your system may ask to allow them)">
            <button className="btn-small" onClick={() => { desktopAlert("done", "Claude Code", "This is what an alert looks like.", () => {}); playSound(settings.sound); }}>Send a test alert</button>
          </Row>
        </section>

        <section id="set-shortcuts" className="set-card">
          <h2>Keyboard shortcuts</h2>
          <dl className="shortcuts">
            {SHORTCUTS.map(([keys, what]) => (
              <Fragment key={what}><dt>{keys.map((k, i) => <Fragment key={i}>{i > 0 && " "}<kbd>{k}</kbd></Fragment>)}</dt><dd>{what}</dd></Fragment>
            ))}
          </dl>
        </section>

        <section id="set-data" className="set-card">
          <h2>Your settings</h2>
          <Row title="Move to another computer" hint="Copies every setting here as text; paste it into Agent Zoo on the other computer">
            <div className="sound-row">
              <button className="btn-small" onClick={() => navigator.clipboard.writeText(JSON.stringify(settings, null, 1)).then(() => setDataNote("Settings copied."), () => setDataNote("Couldn't copy."))}>Copy settings</button>
              <button className="btn-small" onClick={async () => {
                const next = parseSettings(await navigator.clipboard.readText().catch(() => ""));
                if (next) { onChange(next); setDataNote("Settings pasted."); } else setDataNote("The clipboard doesn't hold Agent Zoo settings.");
              }}>Paste settings</button>
            </div>
          </Row>
          <Row title="Start over" hint="Puts every setting back to how it was at install. Sessions, accounts and mascots you made stay.">
            <button className={`btn-small ${resetArmed ? "danger" : ""}`} onBlur={() => setResetArmed(false)}
              onClick={() => { if (!resetArmed) { setResetArmed(true); return; } setResetArmed(false); onChange(DEFAULT_SETTINGS); setDataNote("Settings reset."); }}>
              {resetArmed ? "Click again to reset" : "Reset all settings"}
            </button>
          </Row>
          {dataNote && <span className="muted small" role="status">{dataNote}</span>}
        </section>
        </>}

        {tab === "together" && <><Favourites /><HelperSettings /><MailSettings /><ConversationSettings /><RemoteSettings /></>}

        {tab === "coffee" && <>
        <CoffeeCard packs={AGENTS.map((a) => [a, packFor(a, settings.mascots[a])])} />
        </>}
      </div>
    </div>
  );
}

const STATES: MascotState[] = ["idle", "thinking", "working", "waiting", "done", "error"];

/** Choose a mascot per agent, preview it in every state, and add your own packs. */
function MascotSettings({ settings, set, packs, accts, onMake, onChanged }: {
  settings: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void; packs: MascotPack[];
  accts: Record<AgentId, AccountInfo> | null; onMake: (agent: AgentId, description: string) => void; onChanged: () => void;
}) {
  const [open, setOpen] = useState(""), [find, setFind] = useState("");
  const [making, setMaking] = useState<string | null>(null);
  const [maker, setMaker] = useState<AgentId>("claude");
  const able = (a: AgentId) => !accts || (accts[a].installed && accts[a].signedIn !== false);
  const by = able(maker) ? maker : AGENTS.find(able) ?? maker;
  const [error, setError] = useState("");
  const pick = (agent: AgentId, id: string) => set("mascots", { ...settings.mascots, [agent]: id });
  const q = find.trim().toLowerCase();
  const rows = packs.filter((p) => !q || `${p.name} ${p.description}`.toLowerCase().includes(q)).sort((a, b) => Number(!!b.user) - Number(!!a.user) || a.name.localeCompare(b.name));
  const run = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); onChanged(); } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)); } };
  return (
    <>
      <h2>Mascots</h2>
      <Row title="Show mascots"><Toggle label="Show mascots" on={settings.showMascots} onChange={(v) => set("showMascots", v)} /></Row>
      <Row title="Shade in the agent's colour" hint="A mascot made for another agent takes on a shade of the one it works for.">
        <Toggle label="Shade in the agent's colour" on={settings.mascotTint} onChange={(v) => set("mascotTint", v)} /></Row>
      {packs.length > 8 && <input className="text-input pack-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Search ${packs.length} mascots`} aria-label="Search mascots" />}
      <div className="pack-table">
        <table>
          <thead><tr><th scope="col">Mascot</th>{AGENTS.map((a) => <th key={a} scope="col" className="pack-use">{AGENT_NAMES[a].split(" ")[0]}</th>)}<th aria-label="Remove" /></tr></thead>
          <tbody>
            {rows.map((p) => <Fragment key={p.id}>
              <tr>
                <td><button className="pack-name" aria-expanded={open === p.id} title="Show its faces" onClick={() => setOpen(open === p.id ? "" : p.id)}>
                  <Mascot pack={p} state="idle" size={34} /><span><strong>{p.name}{p.user && <span className="tag">Yours</span>}</strong><span className="muted tiny">{p.description}</span></span></button></td>
                {AGENTS.map((a) => { const mine = packFor(a), on = mine?.id === p.id; return (
                  <td key={a} className="pack-use"><button data-skin={a} role="radio" aria-checked={on} aria-label={`${p.name} for ${AGENT_NAMES[a]}`} title={`Use for ${AGENT_NAMES[a]}`} onClick={() => pick(a, p.id)}>{on && <Mascot pack={mine} state="idle" size={28} />}</button></td>); })}
                <td>{p.user && <button className="icon-btn" aria-label={`Remove ${p.name}`} title="Remove this mascot" onClick={() => { if (window.confirm(`Remove the mascot “${p.name}”? This deletes it for good.`)) run(() => window.agents.mascots.remove(p.id)); }}>×</button>}</td>
              </tr>
              {open === p.id && <tr className="pack-faces"><td colSpan={AGENTS.length + 2}><div className="pack-preview">
                {STATES.map((st) => <div key={st} className="pp-state"><Mascot pack={p} state={st} size={48} /><span className="muted tiny">{st}</span></div>)}</div></td></tr>}
            </Fragment>)}
          </tbody>
        </table>
        {rows.length === 0 && <p className="muted small">No mascot by that name.</p>}
      </div>
      <div className="pack-actions">
        {making === null
          ? <button className="btn-small primary" onClick={() => setMaking("")}>✦ Make a mascot…</button>
          : (
            <form className="make-form" onSubmit={(e) => { e.preventDefault(); if (making.trim()) { onMake(by, making.trim()); setMaking(null); } }}>
              <input className="text-input" autoFocus value={making} onChange={(e) => setMaking(e.target.value)} placeholder="Describe it, e.g. a sleepy pixel cat with a tiny wizard hat" />
              <div className="agent-choice" role="radiogroup" aria-label="Who draws it">{AGENTS.map((a) => (
                <button key={a} type="button" role="radio" aria-checked={a === by} data-skin={a} disabled={!able(a)} title={able(a) ? undefined : `${AGENT_NAMES[a]} isn't installed or signed in`} onClick={() => setMaker(a)}>
                  <Mascot pack={packFor(a)} state="idle" size={26} /><span>{AGENT_NAMES[a]}</span></button>))}</div>
              <button className="btn-small primary" type="submit" disabled={!making.trim()}>Make it with {AGENT_NAMES[by]}</button>
              <button className="btn-small" type="button" onClick={() => setMaking(null)}>Cancel</button>
            </form>
          )}
      </div>
      {error && <p className="panel-error" role="alert">{error}</p>}
      <p className="muted small">Describe a mascot and pick who draws it. The agent works in a chat of its own, and the mascot appears here when it's done.</p>
    </>
  );
}
