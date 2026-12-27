// The Settings page, in tabs: General (profile, accounts, feedback, about), Appearance (theme, mascots),
// Technical (sessions, alerts, shortcuts, your settings) and Coffee.
// Nothing here leaves the computer; sign-in and sign-out run each agent's own command.

import { desktopAlert, playSound } from "../alerts";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentId } from "@shared/events";
import { PERMISSION_MODES, type AccountInfo, type UsageLimits } from "@shared/commands";
import { AGENT_COLOR_DEFAULTS, CUSTOM_DEFAULT, DEFAULT_SETTINGS, THEME_TOKENS, parseSettings, parseTheme, type CustomTheme, type Settings, type ThemeToken } from "../settings";
import { packFor, type MascotPack } from "../mascots";
import type { MascotState } from "../state";
import { Mascot } from "./Mascot";
import { openStar, REPO } from "./StarPrompt";
import { FeedbackCard, feedbackCount, shouldAskFeedback } from "./Feedback";
import { AGENT_NAMES, LimitBars } from "./Usage";
import { TerminalView, clearTerminalBuffer } from "./TerminalView";

const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];
/** Where "Buy me a coffee" goes (Buy Me a Coffee, Ko-fi or GitHub Sponsors). Empty until there's a page. */
const COFFEE_URL = "";


import { MailSettings } from "../together/MailSettings";
import { HelperSettings } from "../together/HelperSettings";
import { ConversationSettings } from "../together/ConversationSettings";
import { RemoteSettings } from "../together/RemoteSettings";

export type SettingsTab = "general" | "appearance" | "technical" | "together" | "coffee";
const TABS: [SettingsTab, string, string][] = [
  ["general", "General", "Profile, accounts, about"],
  ["appearance", "Appearance", "Theme, colours, mascots"],
  ["technical", "Technical", "Sessions, alerts, keys"],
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
  [["Enter"], "Send a message"],
  [["Shift", "Enter"], "New line in a message"],
  [["/"], "Commands, at the start of a message"],
  [["Esc"], "Close a dialog or the palette"],
];

export const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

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

export function SettingsPage({ update, onUpdate, settings, onChange, dark, user, version, usage, onClose, packs, onMakeMascot, onPacksChanged, tab, onTab }: {
  /** The new version on offer, if any; onUpdate brings its window back. */
  update?: string; onUpdate: () => void;
  settings: Settings; onChange: (s: Settings) => void; dark: boolean; user: string; version: string;
  usage: Partial<Record<AgentId, UsageLimits>>; onClose: () => void;
  packs: MascotPack[]; onMakeMascot: (description: string) => void; onPacksChanged: () => void;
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
  // The feedback card: now and then on its own (see shouldAskFeedback), or from General → Feedback.
  const [ask, setAsk] = useState(() => settings.askFeedback && shouldAskFeedback());
  const [askAgent] = useState(() => AGENTS[Math.floor(Math.random() * AGENTS.length)]!);
  const [given, setGiven] = useState(feedbackCount);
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
        {ask && <FeedbackCard pack={packFor(askAgent, settings.mascots[askAgent])} version={version} onClose={() => { setAsk(false); setGiven(feedbackCount()); }} />}

        {tab === "general" && <>
        <section id="set-profile" className="set-card">
          <h2>Profile</h2>
          <div className="profile-head">
            <span className="avatar big" aria-hidden="true">{initials(name)}</span>
            <div><strong>{name}</strong><span className="muted small">A local profile on this computer. There's no Agent Zoo account; each agent keeps its own sign-in.</span></div>
          </div>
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
          <Row title="Ask me how it's going" hint="Now and then, a one-click question appears here in Settings. Never more than once a week.">
            <Toggle label="Ask me how it's going" on={settings.askFeedback} onChange={(v) => set("askFeedback", v)} />
          </Row>
          <Row title="Star reminder" hint="Now and then, after an agent finishes, a small window asks for a star on GitHub. Four times at most.">
            <Toggle label="Star reminder" on={settings.askStar} onChange={(v) => set("askStar", v)} />
          </Row>
          <Row title="Tell us now" hint={given ? `You've given feedback ${given} time${given === 1 ? "" : "s"}. Thank you.` : "Bad, fine or good, with a note if you like"}>
            <button className="btn-small" onClick={() => { setAsk(true); bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" }); }}>Give feedback</button>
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
            <button className="btn-small" onClick={openStar}>★ Star on GitHub</button>
            <button className="btn-small" onClick={() => window.open(REPO, "_blank")}>Source on GitHub</button>
            <button className="btn-small" onClick={() => window.open(`${REPO}/issues/new`, "_blank")}>Report a bug</button>
          </div>
        </section>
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
          <Row title="Text size"><Choice label="Text size" value={settings.textSize} onChange={(v) => set("textSize", v)} options={[["small", "Small"], ["default", "Default"], ["large", "Large"]]} /></Row>
          <Row title="Reduce motion" hint="Turns off folding animations and mascot movement"><Toggle label="Reduce motion" on={settings.reduceMotion} onChange={(v) => set("reduceMotion", v)} /></Row>
        </section>

        <section id="set-mascots" className="set-card">
          <MascotSettings settings={settings} set={set} packs={packs} onMake={onMakeMascot} onChanged={onPacksChanged} />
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
          <Row title="Claude permission mode" hint="What new Claude sessions may do without asking">
            <select className="text-input" value={settings.claudeMode} onChange={(e) => set("claudeMode", e.target.value)}>
              {PERMISSION_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Row>
        </section>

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

        {tab === "together" && <><MailSettings /><HelperSettings /><ConversationSettings /><RemoteSettings /></>}

        {tab === "coffee" && <>
        <section id="set-coffee" className="set-card coffee">
          <h2>Coffee</h2>
          <div className="coffee-body">
            <svg className="coffee-cup" viewBox="0 0 64 64" aria-hidden="true">
              <path className="steam" d="M24 14c-3-4 3-6 0-10M32 14c-3-4 3-6 0-10M40 14c-3-4 3-6 0-10" />
              <path className="cup" d="M14 22h36v14a16 16 0 0 1-16 16h-4a16 16 0 0 1-16-16z" />
              <path className="handle" d="M50 26h3a7 7 0 0 1 0 14h-4" />
              <path className="saucer" d="M8 56h48" />
            </svg>
            <div>
              <p>Agent Zoo is free, and it keeps four agents fed. If it saves you some time, you can buy its keeper a coffee.</p>
              <p className="muted small">The zoo runs on caffeine and good bug reports. Both are welcome.</p>
              {COFFEE_URL
                ? <button className="btn-primary" onClick={() => window.open(COFFEE_URL, "_blank")}>Buy me a coffee</button>
                : <button className="btn-primary" disabled title="The tip jar isn't set up yet">Tip jar coming soon</button>}
            </div>
          </div>
        </section>
        </>}
      </div>
    </div>
  );
}

const STATES: MascotState[] = ["idle", "thinking", "working", "waiting", "done", "error"];

/** Choose a mascot per agent, preview it in every state, and add your own packs. */
function MascotSettings({ settings, set, packs, onMake, onChanged }: {
  settings: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void; packs: MascotPack[];
  onMake: (description: string) => void; onChanged: () => void;
}) {
  const [focus, setFocus] = useState<AgentId>("claude");
  const [making, setMaking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const chosen = packFor(focus);
  const pick = (agent: AgentId, id: string) => set("mascots", { ...settings.mascots, [agent]: id });
  const userPacks = packs.filter((p) => p.user);
  const run = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); onChanged(); } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)); } };
  return (
    <>
      <h2>Mascots</h2>
      <Row title="Show mascots"><Toggle label="Show mascots" on={settings.showMascots} onChange={(v) => set("showMascots", v)} /></Row>
      <div className="mascot-agents seg" role="tablist" aria-label="Agent">
        {AGENTS.map((a) => <button key={a} role="tab" aria-checked={a === focus} onClick={() => setFocus(a)}>{AGENT_NAMES[a]}</button>)}
      </div>
      <div className="pack-grid" role="radiogroup" aria-label={`Mascot for ${AGENT_NAMES[focus]}`}>
        {packs.map((p) => (
          <button key={p.id} role="radio" aria-checked={chosen?.id === p.id} className="pack-card" data-skin={focus} onClick={() => pick(focus, p.id)} title={p.description || p.name}>
            <Mascot pack={p} state="idle" size={52} />
            <strong>{p.name}</strong>
            <span className="muted tiny">{p.user ? "Yours" : p.agent ? `Made for ${AGENT_NAMES[p.agent]}` : "Built in"}</span>
          </button>
        ))}
      </div>
      {chosen && (
        <div className="pack-preview" data-skin={focus}>
          {STATES.map((st) => <div key={st} className="pp-state"><Mascot pack={chosen} state={st} size={48} /><span className="muted tiny">{st}</span></div>)}
        </div>
      )}
      <div className="pack-actions">
        {making === null
          ? <button className="btn-small primary" onClick={() => setMaking("")}>✦ Make a mascot…</button>
          : (
            <form className="make-form" onSubmit={(e) => { e.preventDefault(); if (making.trim()) { onMake(making.trim()); setMaking(null); } }}>
              <input className="text-input" autoFocus value={making} onChange={(e) => setMaking(e.target.value)} placeholder="Describe it, e.g. a sleepy pixel cat with a tiny wizard hat" />
              <button className="btn-small primary" type="submit">Make it with Claude</button>
              <button className="btn-small" type="button" onClick={() => setMaking(null)}>Cancel</button>
            </form>
          )}
        <button className="btn-small" onClick={() => run(() => window.agents.mascots.import())}>Import…</button>
        <button className="btn-small" onClick={() => window.agents.mascots.open()}>Open packs folder</button>
      </div>
      {error && <p className="panel-error" role="alert">{error}</p>}
      {userPacks.length > 0 && (
        <div className="user-packs">
          <span className="muted small">Your packs</span>
          {userPacks.map((p) => (
            <span key={p.id} className="user-pack">{p.name}
              <button aria-label={`Remove ${p.name}`} title="Remove this pack" onClick={() => { if (window.confirm(`Remove the mascot pack “${p.name}”? This deletes its folder.`)) run(() => window.agents.mascots.remove(p.id)); }}>×</button>
            </span>
          ))}
        </div>
      )}
      <p className="muted small">“Make a mascot” opens a Claude session in a new pack folder; the mascot appears here when Claude finishes. Packs are an SVG plus a small JSON file; the app animates them.</p>
    </>
  );
}
