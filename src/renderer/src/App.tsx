import { REPO, shouldAskStar, StarPrompt } from "./components/StarPrompt";
import { Avatar } from "./components/Avatar";
import { FeedbackCard, shouldAskFeedback } from "./components/Feedback";
import { InAppPages } from "./components/InAppPage";
import { openReport, ReportDialog } from "./components/ReportDialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { STOPPED, type AgentEvent, type AgentId, type PermissionOption, type SessionCommand, type SessionInfo } from "@shared/events";
import { apply, newSession, wasStopped, type Session } from "./state";
import type React from "react";
import { allPacks, packFor, setChosenMascots, setUserPacks, type MascotPack } from "./mascots";
import { makeMascotPrompt } from "./mascots/make-prompt";
import { Mascot, mascotLabel, TintFilters } from "./components/Mascot";
import { Transcript } from "./components/Transcript";
import { ModelHelpContext, type ModelHelp } from "./components/ModelRefused";
import { modelRefusal } from "@shared/model-refused";
import { parseEnvelopes } from "@shared/together";
import { Composer } from "./components/Composer";
import { HomeScreen } from "./components/HomeScreen";
import { UsageDetails, onPlan } from "./components/Usage";
import { CommandPanel, modeLabel } from "./components/Panels";
import { WholeChat } from "./components/WholeChat";
import { SettingsPage, type SettingsTab } from "./components/SettingsPage";
import { ALL_PROJECTS, CloudTask, SessionBrowser, SessionNav, projectOf, sessionRef, useDropTarget, useProjects, type DragLoad } from "./components/SessionSidebar";
import { MAC, shortcutLabel } from "./components/ProjectList";
import { NO_PROJECTS, cleanProjects, keepChosen, returnTo, shortcutIndex, toggleChosen } from "./projects";
import { ShellPane, type ShellState } from "./components/ShellPane";
import { FilesPane } from "./components/FilesPane";
import { RenameInput } from "./components/RenameInput";
import { cleanName, settleNames, withName, type Names } from "./names";
import { BrowserPane } from "./components/BrowserPane";

/** The side tools beside the chat (like Claude's desktop app): one shows at a time. */
type Tool = "terminal" | "files" | "browser" | ZooPane;
const TOOLS: { id: Tool; label: string; icon: React.ReactNode }[] = [
  { id: "terminal", label: "Terminal", icon: <path d="M5 7l5 5-5 5M12 17h7" /> },
  { id: "files", label: "Files", icon: <path d="M4 6.5A1.5 1.5 0 0 1 5.5 5H10l2 2h6.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /> },
  { id: "browser", label: "Browser", icon: <><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c2.5 2.6 2.5 13.4 0 16M12 4c-2.5 2.6-2.5 13.4 0 16" /></> },
  { id: "history", label: "History", icon: <><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="9" r="2" /><path d="M7 8v8M17 11c0 3.500-7 2.500-9.500 5.200" /></> },
  { id: "mail", label: "Mailroom", icon: <path d="M4 6h16v12H4zM4 7l8 6 8-6" /> },
  { id: "work", label: "Tasks", icon: <path d="M5 5h4v14H5zM10.5 5h4v9h-4zM16 5h4v6h-4z" /> },
  { id: "automation", label: "Automations", icon: <><circle cx="12" cy="12" r="8" /><path d="M12 7.5V12l3 2" /></> },
];
import { ZooContext, type ZooPane, type ZooUi } from "./together/ui";
import { MailBadge, MailCourier } from "./together/MailCourier";
import { HistoryPane } from "./together/GitTree";
import { MailPane } from "./together/MailPane";
import { WorkPane } from "./together/WorkPane";
import { PROBLEM_KEYS, ProblemDialog, openProblems } from "./together/Problems";
import { PhoneSync } from "./together/RemoteSettings";
import { AutomationPane } from "./together/AutomationPane";
import { Board } from "./together/Board";
import { BackToLead } from "./together/HelperRequests";
import { useAgentBrowser } from "./together/AgentBrowser";
import { QueueStrip } from "./together/QueueStrip";
import { TeamSection } from "./together/HelpersRail";
import { NeedsYou } from "./together/NeedsYou";
import { SecondOpinion } from "./together/SecondOpinion";
import { SwitchAgent } from "./together/SwitchAgent";
import { SideChat } from "./together/SideChat";
import { PaneFrame } from "./components/ShellPane";
import { subagentsOf } from "./components/Subagents";
import { applySettings, loadSettings, saveSettings, startMode, type Settings } from "./settings";
import { CODEX_PANELS, GEMINI_PANELS, type PanelKind, type PastSession, type UsageLimits } from "@shared/commands";
import { TerminalView, clearTerminalBuffer } from "./components/TerminalView";
import { VOICE } from "./voice";
import { desktopAlert, playSound, type AlertKind } from "./alerts";
import { CommandPalette, type PaletteItem } from "./components/CommandPalette";
import logoUrl from "./assets/agent-zoo-logo.png";

const AGENT_NAMES: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" };

function fmtTokens(n: number) { return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n); }

function ContextRing({ used, total }: { used?: number; total?: number }) {
  if (!used || !total) return null;
  const pct = Math.min(used / total, 1);
  const r = 9, c = 2 * Math.PI * r;
  return (
    <span className="ctx" title={`${fmtTokens(used)} of ${fmtTokens(total)} tokens of context used`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r={r} className="ctx-track" /><circle cx="12" cy="12" r={r} className="ctx-fill" strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 12 12)" /></svg>
      {Math.round(pct * 100)}%
    </span>
  );
}

/** State that survives restarts (panel layout, folded sections). */
function usePersisted<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : initial; } catch { return initial; }
  });
  const set = (v: T) => { setValue(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ } };
  return [value, set];
}

function RailSection({ title, id, folded, setFolded, summary, children }: {
  title: string; id: string; folded: string[]; setFolded: (v: string[]) => void; summary?: string; children: React.ReactNode;
}) {
  const key = `rail:${id}`;
  const isFolded = folded.includes(key);
  return (
    <section>
      <button className="rail-head" aria-expanded={!isFolded} onClick={() => setFolded(isFolded ? folded.filter((f) => f !== key) : [...folded, key])}>
        <span className={`chev-small ${isFolded ? "" : "open"}`} aria-hidden="true">›</span>
        <h2>{title}</h2>{summary && <span className="rail-summary">{summary}</span>}
      </button>
      <div className="fold" data-open={!isFolded}><div className="fold-inner">{children}</div></div>
    </section>
  );
}

const keyOf = (p: { agent: AgentId; id: string }) => `${p.agent}:${p.id}`;
const nativeKey = (s: Session) => { const id = s.nativeId ?? s.info.nativeId; return id && !s.info.cloud ? keyOf({ agent: s.info.agent, id }) : null; };
const HomeIcon = () => <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-7 8 7M6 9.5V20h4.5v-5.5h3V20H18V9.5" /></svg>;
const LIVE_STATUS: Record<string, string> = {
  busy: "It's working on something right now.",
  idle: "It's idle, waiting for its next message.",
  waiting: "It's waiting for an answer in that window.",
};

/** A conversation you're opening is running somewhere else (a terminal, an editor). */
function ElsewhereDialog({ p, onBring, onCopy, onAnyway, onCancel }: { p: PastSession; onBring: () => void; onCopy: () => void; onAnyway: () => void; onCancel: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onCancel]);
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal elsewhere-dialog" role="dialog" aria-label="Open elsewhere" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div><strong>“{p.title}” is open somewhere else</strong>
            <p className="muted small">{LIVE_STATUS[p.liveStatus ?? ""] ?? "Another program has it open right now."}</p></div>
          <button className="icon-btn" onClick={onCancel} aria-label="Cancel">×</button>
        </div>
        <button className="choice primary" autoFocus onClick={onBring}>
          <strong>Bring it here</strong>
          <span>Closes the other copy as soon as it finishes what it's doing, then carries on here with everything it did.</span>
        </button>
        <button className="choice" onClick={onCopy}>
          <strong>Open a copy</strong>
          <span>Starts a separate copy here with everything so far. The other one carries on untouched, and the two go their own ways.</span>
        </button>
        <button className="choice" onClick={onAnyway}>
          <strong>Open here too</strong>
          <span>Both copies keep running. What you send in one won't show up in the other.</span>
        </button>
      </div>
    </div>
  );
}

type UpdateInfo = Awaited<ReturnType<typeof window.agents.updateState>>;
const REOPEN_KEY = "zoo.reopenAfterUpdate";

/** "A new version is ready": waits for working agents, then restarts into it. */
function UpdatePrompt({ update, busy, extras, waiting, problem, onUpdate, onCancel, onLater }: {
  update: UpdateInfo; busy: number; extras: string[]; waiting: boolean; /** Why the last try failed. */ problem: string;
  onUpdate: () => void; onCancel: () => void; onLater: () => void;
}) {
  return (
    <div className="update-toast" role="status" aria-live="polite">
      <div className="update-icon" aria-hidden="true">↑</div>
      <div className="update-text">
        {waiting ? <>
          <strong>Updating once your agents finish</strong>
          <span>{busy} {busy === 1 ? "agent is" : "agents are"} still working. Agent Zoo restarts into {update.version} as soon as {busy === 1 ? "it's" : "they're"} done, and your sessions reopen.</span>
        </> : <>
          <strong>Agent Zoo {update.version} is {update.status === "manual" ? "out" : "ready"}</strong>
          {update.status === "manual" && <span>This downloads it. Then quit Agent Zoo, open the file and drag the new version over the old one.</span>}
          {update.status === "ready" && <>
          <span>Restarts in a moment and reopens your sessions where they were.{busy ? ` It waits for ${busy === 1 ? "the agent that's" : `the ${busy} agents that are`} working.` : ""}</span>
          {extras.map((x) => <span key={x} className="update-extra">{x}</span>)}
          {problem && <span className="update-problem" role="alert">{problem}</span>}
          </>}
        </>}
        <div className="update-actions">
          {waiting
            ? <><button className="btn-small" onClick={onCancel}>Cancel</button></>
            : <><button className="btn-primary" onClick={onUpdate}>{update.status === "manual" ? "Download" : problem ? "Try again" : "Update"}</button><button className="btn-ghost" onClick={onLater}>Later</button></>}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [layoutState, setLayoutState] = usePersisted("zoo.layout", { left: true, right: true });
  const layout = layoutState;
  const setLayout = (patch: Partial<typeof layoutState>) => setLayoutState({ ...layoutState, ...patch });
  const [folded, setFolded] = usePersisted<string[]>("zoo.folded", []);
  const [expanded, setExpanded] = usePersisted<string[]>("zoo.expandedFolders", []);
  const [pinned, setPinned] = usePersisted<string[]>("zoo.pinnedFolders", []);
  const [navFolded, setNavFolded] = usePersisted<string[]>("zoo.navFolded", []);
  /** The project the sidebar shows. */
  const [navProject, setNavProject] = usePersisted<string>("zoo.navProject", "");
  /** The projects kept in the sidebar, and the session last used in each. */
  const [storedProjects, setProjectState] = usePersisted("zoo.projects", NO_PROJECTS);
  const projectState = useMemo(() => cleanProjects(storedProjects), [storedProjects]);
  // Sessions you've opened stay in the sidebar across restarts (asleep until clicked) until you
  // remove them; removed ones also drop out of pinned folders' lists. Keys are "agent:id".
  const [kept, setKept] = usePersisted<string[]>("zoo.keptSessions", []);
  const [hidden, setHidden] = usePersisted<string[]>("zoo.hiddenSessions", []);
  const [lastOpen, setLastOpen] = usePersisted<string | null>("zoo.lastSession", null);
  // "Open elsewhere": the question being asked, and conversations waiting to be brought here.
  const [elsewhere, setElsewhere] = useState<PastSession | null>(null);
  // The session whose Terminal view was opened to talk (shows how voice works there).
  const [voiceHint, setVoiceHint] = useState<string | null>(null);
  const drafts = useRef(new Map<string, string>());
  const draftPictures = useRef(new Map<string, string[]>());
  const [writing, setWriting] = useState<string | null>(null); // the session whose prompt is expanded as a document
  const [draftSeq, setDraftSeq] = useState(0); // bumps when something other than typing changes the draft
  // A new version of the app: what's downloaded, whether it's put off till later, and whether it's waiting for agents.
  const [update, setUpdate] = useState<UpdateInfo>({ status: "idle" });
  const [updateLater, setUpdateLater] = useState(false);
  const [updateWaiting, setUpdateWaiting] = useState(false);
  const [updateProblem, setUpdateProblem] = useState("");
  useEffect(() => { window.agents.updateState().then(setUpdate).catch(() => {}); return window.agents.onUpdate(setUpdate); }, []);
  useEffect(() => setUpdateLater(false), [update.version]); // "Later" was about the version before
  const [bringing, setBringing] = useState<Record<string, { p: PastSession; status: string }>>({});
  // The Terminal pane: shells per session, whether it's showing, and its width.
  const [shells, setShells] = useState<ShellState>({});
  const shellsRef = useRef(shells);
  shellsRef.current = shells;
  const [pane, setPane] = useState<Tool | null>(null);
  const paneOpen = pane !== null;
  const setPaneOpen = (open: boolean) => setPane(open ? "terminal" : null);
  // Which tools have been opened (they stay mounted after, so their state survives hiding).
  const [toolsUsed, setToolsUsed] = useState<Tool[]>([]);
  useEffect(() => { if (pane && !toolsUsed.includes(pane)) setToolsUsed([...toolsUsed, pane]); }, [pane]); // eslint-disable-line react-hooks/exhaustive-deps
  // An agent's page needs the Browser pane, shown or not; it comes up by itself in that agent's chat.
  const agentBrowser = useAgentBrowser();
  useEffect(() => {
    if (!agentBrowser.view) return;
    setToolsUsed((used) => (used.includes("browser") ? used : [...used, "browser"]));
    if (agentBrowser.view.sessionId === activeId) setPane("browser");
  }, [agentBrowser.opened, agentBrowser.view?.partition]); // eslint-disable-line react-hooks/exhaustive-deps
  const [paneWidth, setPaneWidth] = usePersisted("zoo.paneWidth", 460);
  // With the terminal open the details panel steps aside (slim), unless you bring it back.
  const [railWithPane, setRailWithPane] = useState(false);
  useEffect(() => { if (!paneOpen) setRailWithPane(false); }, [paneOpen]);
  const [cloudTask, setCloudTask] = useState<PastSession | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [cwd, setCwd] = useState("");
  const [home, setHome] = useState("");
  const [startError, setStartError] = useState("");
  const [savedPast, setPast] = useState<PastSession[]>([]);
  // Names you gave sessions win over the automatic ones everywhere.
  const [names, setNames] = usePersisted<Names>("zoo.names", {});
  const past = useMemo(() => savedPast.map((p) => { const own = names[keyOf(p)]; return own ? { ...p, title: own } : p; }), [savedPast, names]);
  const [renamingTop, setRenamingTop] = useState(false);
  useEffect(() => setRenamingTop(false), [activeId]);
  const [pastLoading, setPastLoading] = useState(true);
  const [usage, setUsage] = useState<Partial<Record<AgentId, UsageLimits>>>({});
  const [settings, setSettingsState] = useState<Settings>(loadSettings);
  // Colour changes blend by themselves: the colour tokens are animatable (see "Theme blend" in styles.css).
  const setSettings = (s: Settings) => { setSettingsState(s); saveSettings(s); };
  useLayoutEffect(() => { applySettings(settings); }, [settings]);
  // Light or dark right now (a custom theme has a set of colours for each).
  const [osDark, setOsDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const f = () => setOsDark(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  const dark = settings.theme === "dark" || (settings.theme === "system" && osDark);
  const custom = settings.skin === "custom" ? settings.customTheme : null;
  const customColors: Record<string, string> = custom ? { ...custom[dark ? "dark" : "light"] } : {};
  // A changed accent brings its hover shade along.
  if (customColors["--accent"]) customColors["--accent-strong"] = `color-mix(in srgb, ${customColors["--accent"]} 82%, ${dark ? "#fff" : "#000"})`;
  // Mascot packs: the user's own (from the app's data folder) plus the choice per agent.
  const [packs, setPacks] = useState<MascotPack[]>(allPacks);
  const loadPacks = useCallback(() => {
    window.agents.mascots.list().then((raw) => { setUserPacks(raw as MascotPack[]); setPacks(allPacks()); }).catch(() => {});
  }, []);
  useEffect(() => { loadPacks(); return window.agents.mascots.onChanged(loadPacks); }, [loadPacks]);
  setChosenMascots(settings.mascots, settings.mascotTint);
  const [showSettings, setShowSettings] = useState(false);
  const [reading, setReading] = useState<string | null>(null); // the terminal session whose whole chat is open to read
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [user, setUser] = useState("");
  const [appVersion, setAppVersion] = useState("");
  // The input box floats over the chat; the chat leaves room under its last message for it.
  const mainRef = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const dock = dockRef.current, main = mainRef.current;
    if (!dock || !main) return;
    const ro = new ResizeObserver(() => main.style.setProperty("--dock-h", `${dock.offsetHeight}px`));
    ro.observe(dock);
    return () => ro.disconnect();
  });
  const [panel, setPanel] = useState<{ sessionId: string; kind: PanelKind } | null>(null);
  const [lastAgent, setLastAgent] = usePersisted<AgentId>("zoo.lastAgent", "claude");
  const refreshPast = useCallback((fresh = false) => {
    setPastLoading(true);
    window.agents.pastSessions(fresh).then(setPast).catch(() => {}).finally(() => setPastLoading(false));
  }, []);
  useEffect(() => {
    refreshPast();
    window.agents.usage().then(setUsage).catch(() => {});
    // Keep the sessions list current: Claude's saves arrive as they happen; the rest on focus.
    const offChanged = window.agents.onSessionsChanged(() => refreshPast());
    const onFocus = () => refreshPast();
    window.addEventListener("focus", onFocus);
    const offUsage = window.agents.onUsage(setUsage);
    return () => { offChanged(); offUsage(); window.removeEventListener("focus", onFocus); };
  }, [refreshPast]);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const [autoStart, setAutoStart] = useState<AgentId | null>(null);
  // Screenshot automation only: optionally send one prompt, then open the Terminal view.
  const autoView = useRef<"terminal" | null>(null);
  const autoPrompt = useRef<string | null>(null);
  const autoType = useRef<string | null>(null);
  useEffect(() => { window.agents.info().then((i) => { setCwd(i.cwd); setHome(i.home); setUser(i.user); setAppVersion(i.version); setAutoStart(i.autoStart); autoView.current = i.autoView; autoPrompt.current = i.autoPrompt; autoType.current = i.autoType; }); }, []);
  // Events can arrive before the session is added here (Claude sends a reopened conversation's
  // history right away), so events for an unknown session wait until it appears.
  const early = useRef(new Map<string, AgentEvent[]>());
  useEffect(() => window.agents.onEvent((id, e) => {
    if (e.kind === "view" && e.view === "gui") clearTerminalBuffer(id);
    if (id.startsWith("util-") && e.kind === "exited") {
      setShells((prev) => {
        const sid = Object.keys(prev).find((k) => prev[k]!.list.some((x) => x.id === id));
        return sid ? { ...prev, [sid]: { ...prev[sid]!, list: prev[sid]!.list.map((x) => (x.id === id ? { ...x, exited: true } : x)) } } : prev;
      });
    }
    if (!sessionsRef.current[id] && !id.startsWith("util-")) {
      const list = early.current.get(id) ?? [];
      list.push(e);
      early.current.set(id, list);
    }
    setSessions((prev) => (prev[id] ? { ...prev, [id]: apply(prev[id]!, e) } : prev));
  }), []);

  // Sessions the main process opens (helpers, woken sessions, scheduled runs) join the sidebar.
  const adopt = useCallback((info: SessionInfo) => {
    const waiting = early.current.get(info.id) ?? [];
    early.current.delete(info.id);
    setSessions((prev) => (prev[info.id] ? prev : { ...prev, [info.id]: waiting.reduce(apply, newSession(info)) }));
  }, []);
  useEffect(() => {
    const offOpened = window.agents.zoo.on("zoo:session-opened", ({ info, focus }) => { adopt(info); if (focus) { setActiveId(info.id); setShowSettings(false); } });
    const offClosed = window.agents.zoo.on("zoo:session-closed", ({ id }) => {
      for (const t of [id, ...(shellsRef.current[id]?.list.map((x) => x.id) ?? [])]) clearTerminalBuffer(t);
      setSessions((prev) => { const next = { ...prev }; delete next[id]; return next; });
      setActiveId((cur) => (cur === id ? null : cur));
    });
    const offKept = window.agents.zoo.on("conv:side-kept", ({ sessionId }) => {
      setSessions((prev) => (prev[sessionId] ? { ...prev, [sessionId]: { ...prev[sessionId]!, info: { ...prev[sessionId]!.info, sideChat: false } } } : prev));
    });
    return () => { offOpened(); offClosed(); offKept(); };
  }, [adopt]);

  const start = useCallback(async (agent: AgentId, opts: { cwd?: string; prompt?: string; resumeId?: string; cloud?: string; fork?: boolean; background?: boolean } = {}): Promise<string | undefined> => {
    setStartError("");
    try {
      const info = await window.agents.createSession(agent, opts.cwd ?? cwd, opts.resumeId, startMode(settings, agent), opts.cloud, opts.fork);
      if (opts.cloud) setTimeout(() => window.agents.setView(info.id, "terminal").catch(() => {}), 50);
      adopt(info);
      if (!opts.background) {
        setActiveId(info.id);
        setShowSettings(false);
        setLastAgent(agent);
      }
      if (opts.prompt) setTimeout(() => window.agents.command(info.id, { kind: "send", text: opts.prompt! }), 300);
      const prompt = autoPrompt.current;
      if (prompt) { autoPrompt.current = null; setTimeout(() => window.agents.command(info.id, { kind: "send", text: prompt }), 800); }
      else if (autoView.current) { autoView.current = null; setTimeout(() => window.agents.setView(info.id, "terminal"), 1500); }
      return info.id;
    } catch (err) { setStartError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err)); return undefined; }
  }, [cwd, adopt, setLastAgent, settings.claudeMode, settings.codexMode, settings.geminiMode]);

  useEffect(() => { if (autoStart && cwd) { const a = autoStart; setAutoStart(null); start(a); } }, [autoStart, cwd, start]);

  const active = activeId ? sessions[activeId] : undefined;
  // The sidebar follows you to another project, unless it shows them all.
  const activeProject = active && projectOf(active);
  useEffect(() => { if (activeProject && navProject !== ALL_PROJECTS) setNavProject(activeProject); }, [activeId, activeProject]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (autoView.current && active && !autoPrompt.current && active.items.some((i) => i.type === "turn")) {
      autoView.current = null;
      window.agents.setView(active.info.id, "terminal", undefined, undefined, autoType.current ?? undefined);
    }
  }, [active]);
  // With no session open, the app wears the lead agent's colours (the biggest mascot on the home screen).
  const leadAgent: AgentId = settings.defaultAgent === "last" ? lastAgent : settings.defaultAgent;
  const agent: AgentId = active?.info.agent ?? leadAgent;
  const pack = packFor(agent);
  const voice = VOICE[agent];

  const decide = (permId: string, d: PermissionOption["id"]) => { if (activeId) window.agents.command(activeId, { kind: "permission", id: permId, decision: d }); };
  const send = (text: string, images?: string[]) => { if (activeId) window.agents.command(activeId, { kind: "send", text, images }).catch((err) => showError(activeId, err)); };
  const stop = () => { if (activeId) window.agents.command(activeId, { kind: "interrupt" }); };
  const showError = (id: string, err: unknown) => {
    const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err);
    setSessions((prev) => (prev[id] ? { ...prev, [id]: apply(prev[id]!, { kind: "error", message }) } : prev));
  };
  const switchView = async (id: string, view: "gui" | "terminal", typeOnOpen?: string, now?: boolean) => {
    try {
      // An app window left open across an update can run a newer page against an older bridge.
      if (typeof window.agents.setView !== "function") throw new Error("Agent Zoo was updated while it was open. Quit it and start it again to finish updating.");
      await window.agents.setView(id, view, undefined, undefined, typeOnOpen, now);
    } catch (err) { showError(id, err); }
  };
  const runCommand = (id: string, cmd: SessionCommand) => { window.agents.command(id, cmd).catch((err) => showError(id, err)); };
  /** What the "model isn't available" card can do: switch, and send your unanswered message again. */
  const modelHelp = (s: Session): ModelHelp => {
    const at = s.items.findLastIndex((i) => i.type === "user"), asked = s.items[at], id = s.info.id;
    const mine = asked?.type === "user" && !parseEnvelopes(asked.text).length ? asked : undefined;
    return {
      agent: AGENT_NAMES[s.info.agent], plan: usage[s.info.agent]?.plan, models: s.models, resends: Boolean(mine) && !s.running,
      open: s.running ? undefined : s.items.slice(at + 1).findLast((i) => i.type === "error" && modelRefusal(i.message))?.id,
      use: (model) => void window.agents.command(id, { kind: "setModel", model })
        .then(() => (mine ? window.agents.command(id, { kind: "send", text: mine.text, images: mine.images }) : undefined)).catch((err) => showError(id, err)),
    };
  };
  const closeSession = (id: string) => {
    drafts.current.delete(id); draftPictures.current.delete(id);
    for (const t of [id, ...(shells[id]?.list.map((x) => x.id) ?? [])]) clearTerminalBuffer(t);
    window.agents.closeSession(id).then(() => refreshPast()); // also ends its shells
    setShells((prev) => { const next = { ...prev }; delete next[id]; return next; });
    setSessions((prev) => { const next = { ...prev }; delete next[id]; return next; });
    if (activeId === id) setActiveId(null);
  };

  const allList = Object.values(sessions);
  const list = allList.filter((s) => !s.info.sideChat);
  const nameOf = (s: Session) => names[nativeKey(s) ?? s.info.id] ?? names[s.info.id];
  const renameOpen = (s: Session, name: string) => {
    setNames(withName(names, nativeKey(s) ?? s.info.id, name));
    window.agents.zoo.call("zoo:title", { sessionId: s.info.id, title: cleanName(name) || s.title || s.info.title }).catch(() => {});
  };
  useEffect(() => {
    const next = settleNames(names, list.map((s) => ({ id: s.info.id, key: nativeKey(s) })));
    if (next !== names) setNames(next);
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Alerts: an agent finished, stopped with an error, or is waiting on you. "When I'm away" means the
  // window isn't focused, or you're looking at a different session.
  const lastState = useRef(new Map<string, { running: boolean; status: string }>());
  useEffect(() => {
    for (const s of list) {
      const prev = lastState.current.get(s.info.id);
      lastState.current.set(s.info.id, { running: s.running, status: s.status });
      if (!prev || s.view !== "gui" || settings.alerts === "off") continue;
      const kind: AlertKind | null = s.status === "waiting" && prev.status !== "waiting" ? "input"
        : prev.running && !s.running && !s.exited ? (s.status === "error" ? "error" : "done") : null;
      if (!kind) continue;
      const away = !document.hasFocus() || s.info.id !== activeId || showSettings;
      if (settings.alerts === "background" && !away) continue;
      playSound(settings.sound, kind);
      const id = s.info.id;
      desktopAlert(kind, AGENT_NAMES[s.info.agent], `${sessionLabel(s)} · ${s.info.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.info.cwd}`, () => {
        window.agents.focusWindow();
        setActiveId(id); setShowSettings(false);
      });
    }
    for (const id of [...lastState.current.keys()]) if (!sessions[id]) lastState.current.delete(id);
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every session opened here joins the sidebar's kept list (once its agent has given it an id).
  useEffect(() => {
    const live = list.map(nativeKey).filter((k): k is string => Boolean(k));
    const add = live.filter((k) => !kept.includes(k));
    if (add.length) setKept([...kept, ...add]);
    if (hidden.some((k) => live.includes(k))) setHidden(hidden.filter((k) => !live.includes(k)));
    const cur = active ? nativeKey(active) : null;
    if (cur && cur !== lastOpen) setLastOpen(cur);
  }, [sessions, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  // At launch, pick up where you left off: the session you were last in starts again by itself.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || pastLoading || !cwd) return;
    restored.current = true;
    // Back from an update: every session that was open starts again, the one you were in last.
    let after: { keys: string[]; active: string | null } | null = null;
    try { after = JSON.parse(localStorage.getItem(REOPEN_KEY) ?? "null"); localStorage.removeItem(REOPEN_KEY); } catch { /* none */ }
    if (after?.keys.length && !list.length && !autoStart) {
      const order = [...after.keys.filter((k) => k !== after!.active), ...(after.active && after.keys.includes(after.active) ? [after.active] : [])];
      (async () => { for (const k of order) { const p = past.find((x) => keyOf(x) === k); if (p) await start(p.agent, { cwd: p.cwd, resumeId: p.id }); } })();
      return;
    }
    const last = settings.reopenLast && lastOpen && kept.includes(lastOpen) ? past.find((p) => keyOf(p) === lastOpen) : undefined;
    if (last && !last.liveElsewhere && !list.length && !autoStart) start(last.agent, { cwd: last.cwd, resumeId: last.id });
  }, [pastLoading, cwd]); // eslint-disable-line react-hooks/exhaustive-deps
  const dormant = kept.map((k) => past.find((p) => keyOf(p) === k)).filter((p): p is PastSession => Boolean(p) && !list.some((s) => nativeKey(s) === keyOf(p!)));
  /** Takes a conversation off the sidebar (it stays in All sessions). */
  const forget = (key: string) => {
    setKept(kept.filter((k) => k !== key));
    if (!hidden.includes(key)) setHidden([...hidden, key]);
    if (lastOpen === key) setLastOpen(null);
  };
  const removeOpen = (id: string) => { const s = sessions[id]; const k = s && nativeKey(s); closeSession(id); if (k) forget(k); };
  const projects = useProjects({ sessions: list, dormant, past, hidden, pinned, state: projectState, setState: setProjectState, current: navProject, activeId, pastLoading });
  // Waking a session takes a moment: it only comes to the front if you haven't moved on meanwhile.
  const whereRef = useRef({ activeId, navProject });
  whereRef.current = { activeId, navProject };
  const waking = useRef(new Map<string, Promise<string | undefined>>());
  /** Shows a project, back at the session last used there. */
  const goToProject = (key: string) => {
    const project = projects.list.find((p) => p.key === key);
    if (!project) return;
    setShowSettings(false);
    setNavProject(key);
    if (active && projectOf(active) === key) return;
    const to = returnTo(projectState.last[key],
      project.items.map((x) => ({ id: x.info.id, ref: sessionRef(x), helper: Boolean(x.info.parentId) })),
      project.kept.map((p) => ({ ref: keyOf(p), updatedAt: p.updatedAt, elsewhere: p.liveElsewhere || Boolean(bringing[keyOf(p)]) })));
    if (!to) { setActiveId(null); return; } // nothing to go back to: Home, not another project's chat
    if ("open" in to) { setActiveId(to.open); return; }
    const p = project.kept.find((x) => keyOf(x) === to.resume)!, from = activeId;
    let going = waking.current.get(to.resume);
    if (!going) {
      going = start(p.agent, { cwd: p.cwd, resumeId: p.id, background: true }).finally(() => waking.current.delete(to.resume));
      waking.current.set(to.resume, going);
    }
    going.then((id) => { if (id && whereRef.current.activeId === from && whereRef.current.navProject === key) setActiveId(id); });
  };
  // Ctrl (⌘) + 1…9 goes to that row of the project list. It's caught before a terminal can take it.
  const goRef = useRef<(i: number) => boolean>(() => false);
  goRef.current = (i) => {
    const row = projects.list.length > 1 ? projects.rows[i] : undefined;
    if (!row || document.querySelector(".modal-backdrop, .browser-backdrop, dialog[open]")) return false;
    goToProject(row.key);
    return true;
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const i = shortcutIndex(e, MAC);
      if (i === null || !goRef.current(i)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  // Bringing a conversation here: wait for the other copy to finish its turn, close it, reopen it here.
  useEffect(() => window.agents.onTakeOverWaiting((id, status) => setBringing((prev) => {
    const k = Object.keys(prev).find((x) => prev[x]!.p.id === id);
    return k ? { ...prev, [k]: { ...prev[k]!, status } } : prev;
  })), []);
  const stopBringing = (k: string) => setBringing((prev) => { const next = { ...prev }; delete next[k]; return next; });
  const bringHere = async (p: PastSession, now = false) => {
    const k = keyOf(p);
    setBringing((prev) => ({ ...prev, [k]: { p, status: prev[k]?.status ?? p.liveStatus ?? "busy" } }));
    try { await window.agents.takeOver(p.id, now); }
    catch (err) {
      const msg = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err);
      if (!/Cancelled/.test(msg)) { stopBringing(k); setStartError(msg); } // a cancelled wait was replaced or stopped
      return;
    }
    stopBringing(k);
    await start(p.agent, { cwd: p.cwd, resumeId: p.id });
    refreshPast();
  };

  // Updating: wait until no agent is mid-turn, note which sessions to reopen, then restart.
  const busyCount = allList.filter((x) => x.running).length;
  const installNow = () => {
    const keys = list.map(nativeKey).filter((k): k is string => Boolean(k));
    try { localStorage.setItem(REOPEN_KEY, JSON.stringify({ keys, active: active ? nativeKey(active) : null })); } catch { /* storage unavailable */ }
    setUpdateProblem("");
    window.agents.updateInstall().catch((err) => {
      try { localStorage.removeItem(REOPEN_KEY); } catch { /* storage unavailable */ }
      setUpdateWaiting(false); setUpdateLater(false);
      setUpdateProblem((err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    });
  };
  useEffect(() => { if (updateWaiting && busyCount === 0) installNow(); }, [updateWaiting, busyCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const updateOffered = update.status === "ready" || update.status === "manual";
  const [feedback, setFeedback] = useState(false);
  // The feedback card or the star reminder (never both) comes a moment after the last working agent finishes, never in the middle of work.
  const [starAsk, setStarAsk] = useState(false);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busyCount) { wasBusy.current = true; return; }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    const t = setTimeout(() => { if (settings.askFeedback && shouldAskFeedback()) setFeedback(true); else if (settings.askStar && shouldAskStar()) setStarAsk(true); }, 3000);
    return () => clearTimeout(t);
  }, [busyCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const updateExtras = [
    ...(Object.values(shells).some((x) => x.list.some((sh) => !sh.exited)) ? ["Open terminals in the Terminal pane will close."] : []),
    ...(list.some((x) => x.view === "terminal") ? ["Sessions in Terminal view reopen in Chat."] : []),
  ];

  /** Reopens a saved conversation, or switches to it if it's already open here. */
  const resumePast = (ps: PastSession) => {
    const open = list.find((x) => x.info.agent === ps.agent && (x.nativeId ?? x.info.nativeId) === ps.id);
    if (open) { setActiveId(open.info.id); setShowSettings(false); return; }
    if (bringing[keyOf(ps)]) return; // already on its way here
    if (ps.liveElsewhere) { setElsewhere(ps); return; }
    start(ps.agent, { cwd: ps.cwd, resumeId: ps.id });
  };
  /** Opens several saved conversations (Select mode, or a drop on the sidebar), asking once about any running elsewhere. */
  const openMany = async (todo: PastSession[]) => {
    if (todo.length === 1) { resumePast(todo[0]!); return; }
    let fresh = todo.filter((p) => !list.some((x) => x.info.agent === p.agent && (x.nativeId ?? x.info.nativeId) === p.id));
    if (!fresh.length) return;
    if (fresh.length > 6 && !window.confirm(`Open ${fresh.length} sessions? Each one starts its agent.`)) return;
    const elsewhere = fresh.filter((p) => p.liveElsewhere && !bringing[keyOf(p)]);
    if (elsewhere.length) {
      fresh = fresh.filter((p) => !p.liveElsewhere);
      if (window.confirm(`${elsewhere.length} of these are open somewhere else right now. Bring them here? Each one closes there as soon as it finishes what it's doing. (Cancel opens just the others.)`)) elsewhere.forEach((p) => bringHere(p));
    }
    for (const p of fresh) await start(p.agent, { cwd: p.cwd, resumeId: p.id });
  };
  /** A drop from the drawer: folders get pinned (and unfolded), conversations open. */
  const onDropLoad = (load: DragLoad) => {
    if (load.folders.length) {
      setPinned([...new Set([...pinned, ...load.folders])]);
      setProjectState(keepChosen(projectState, load.folders));
      setNavFolded(navFolded.filter((k) => !load.folders.includes(k)));
    }
    const todo = load.sessions.map((x) => past.find((p) => p.agent === x.agent && p.id === x.id)).filter((p): p is PastSession => Boolean(p));
    if (todo.length) openMany(todo);
  };
  const slimDrop = useDropTarget(onDropLoad);
  const selectSession = (id: string) => { setActiveId(id); setShowSettings(false); };
  const newShell = useCallback(async () => {
    const sid = activeId;
    if (!sid) return;
    try {
      const id = await window.agents.shellOpen(sid);
      setShells((prev) => {
        const cur = prev[sid] ?? { list: [], current: null };
        const name = sessionsRef.current[sid]?.info.cwd.split(/[\\/]/).filter(Boolean).pop() ?? "shell";
        const n = cur.list.length ? ` ${cur.list.length + 1}` : "";
        return { ...prev, [sid]: { list: [...cur.list, { id, label: name + n }], current: id } };
      });
    } catch (err) { showError(sid, err); setPaneOpen(false); }
  }, [activeId]);
  const closeShell = (id: string) => {
    window.agents.shellClose(id);
    clearTerminalBuffer(id);
    setShells((prev) => {
      const next: ShellState = {};
      for (const [sid, v] of Object.entries(prev)) {
        const rest = v.list.filter((x) => x.id !== id);
        next[sid] = { list: rest, current: v.current === id ? rest[rest.length - 1]?.id ?? null : v.current };
      }
      return next;
    });
    if (activeId && shellsRef.current[activeId]?.list.length === 1 && shellsRef.current[activeId]!.list[0]!.id === id) setPaneOpen(false);
  };
  const openCloud = (link: string) => start("claude", { cwd: home || cwd, cloud: link });
  const empty = active ? (
    <div className="empty-state">
      <Mascot pack={pack} state="idle" size={120} />
      <h1>What should we work on?</h1>
    </div>
  ) : (
    <>
      <HomeScreen home={home} past={past} loading={pastLoading} usage={usage} lastAgent={leadAgent}
        onPickLead={(a) => { setLastAgent(a); if (settings.defaultAgent !== "last") setSettings({ ...settings, defaultAgent: a }); }}
        onOpenFolder={() => window.agents.pickFolder()}
        onSignIn={() => { setSettingsTab("general"); setShowSettings(true); }}
        onStart={(a, folder, prompt) => { start(a, { cwd: folder, prompt: prompt || undefined }); }}
        onResume={resumePast} />
    </>
  );

  const paneVisible = paneOpen && Boolean(active) && !showSettings;
  const railOpen = layout.right && (!paneVisible || railWithPane);
  const sessionLabel = (s: Session) => nameOf(s) ?? s.title ?? `${AGENT_NAMES[s.info.agent]} session`;

  // The command palette (Ctrl+K, or Ctrl+Shift+P).
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && ((e.key.toLowerCase() === "k" && !e.shiftKey) || (e.key.toLowerCase() === "p" && e.shiftKey))) { e.preventDefault(); setPalette((p) => !p); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const paletteItems = (): PaletteItem[] => {
    const folderOf = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
    const items: PaletteItem[] = [];
    for (const x of list) items.push({ id: `s:${x.info.id}`, group: "Open sessions", label: sessionLabel(x), hint: `${AGENT_NAMES[x.info.agent]} · ${folderOf(x.info.cwd)}`, run: () => selectSession(x.info.id) });
    for (const p of dormant) items.push({ id: `k:${keyOf(p)}`, group: "Open sessions", label: p.title, hint: `${AGENT_NAMES[p.agent]} · ${folderOf(p.cwd)} · asleep`, run: () => resumePast(p) });
    if (projects.list.length > 1) for (const p of projects.list) {
      const at = projects.rows.findIndex((r) => r.key === p.key);
      items.push({ id: `j:${p.key}`, group: "Projects", label: `Go to ${p.name}`, hint: (at >= 0 && shortcutLabel(at)) || p.path, keywords: `project switch ${p.path}`, run: () => goToProject(p.key) });
    }
    const act = (id: string, label: string, run: () => void, hint?: string, keywords?: string) => items.push({ id: `a:${id}`, group: "Actions", label, run, hint, keywords });
    act("new", "Home", () => { setActiveId(null); setShowSettings(false); }, undefined, "new session start");
    act("folder", "Open a folder…", async () => { const f = await window.agents.pickFolder(); if (f) start(leadAgent, { cwd: f }); }, `with ${AGENT_NAMES[leadAgent]}`, "project new");
    act("browse", browsing ? "Hide all sessions" : "Show all sessions", () => setBrowsing(!browsing), undefined, "history past saved drawer");
    if (active) {
      for (const t of TOOLS) act(`tool-${t.id}`, pane === t.id ? `Hide the ${t.label.toLowerCase()}` : `Show the ${t.label.toLowerCase()}`, () => setPane(pane === t.id ? null : t.id), "side panel");
      if (!active.info.cloud) act("view", active.view === "gui" ? "Switch to Terminal view" : "Switch to Chat view", () => switchView(active.info.id, active.view === "gui" ? "terminal" : "gui"), undefined, "tui");
      if (active.running) act("stop", "Stop the agent", stop, "Esc", "interrupt cancel");
      const nid = active.nativeId ?? active.info.nativeId;
      if (nid && active.info.agent !== "grok" && !active.info.cloud && active.items.length) {
        act("copy", "Open a copy of this conversation", () => start(active.info.agent, { cwd: active.info.cwd, resumeId: nid, fork: true }), "a separate branch", "fork duplicate branch clone");
      }
      act("close", "Remove this session from the sidebar", () => removeOpen(active.info.id), undefined, "close end");
    }
    act("left", layout.left ? "Hide the sessions panel" : "Show the sessions panel", () => setLayout({ left: !layout.left }), undefined, "sidebar");
    if (active) act("right", railOpen ? "Hide the details panel" : "Show the details panel", () => setLayout({ right: !railOpen }), undefined, "usage plan subagents rail");
    act("problems", "Write down a problem", openProblems, PROBLEM_KEYS, "problems list issue bug note idea todo linear");
    act("feedback", "Give feedback", () => setFeedback(true), undefined, "rate opinion");
    act("report", "Report a problem with Agent Zoo", openReport, undefined, "bug issue github");
    act("settings", "Settings", () => setShowSettings(true), undefined, "preferences options");
    const tabWords: Record<SettingsTab, string> = { together: "mail helpers phone queue agents", general: "profile accounts sign in about version update feedback star github", appearance: "theme colours colors mascots text size", technical: "sessions voice speech microphone dictation alerts sound shortcuts keys reset", coffee: "support tip donate" };
    for (const t of ["general", "appearance", "technical", "together", "coffee"] as const) act(`settings-${t}`, `Settings: ${t[0]!.toUpperCase()}${t.slice(1)}`, () => { setSettingsTab(t); setShowSettings(true); }, undefined, `preferences ${tabWords[t]}`);
    for (const t of ["system", "light", "dark"] as const) if (settings.theme !== t) act(`theme-${t}`, `Theme: ${t[0]!.toUpperCase()}${t.slice(1)}`, () => setSettings({ ...settings, theme: t }), undefined, "appearance mode");
    act("alerts", settings.alerts === "off" ? "Turn desktop alerts on" : "Turn desktop alerts off", () => setSettings({ ...settings, alerts: settings.alerts === "off" ? "background" : "off" }), undefined, "notifications");
    // Project folders: start any agent there.
    const folders = [...new Map(past.filter((p) => !p.cloud).map((p) => [p.cwd, p])).keys()].slice(0, 40);
    for (const f of folders) for (const a of ["claude", "codex", "grok", "gemini"] as const) {
      items.push({ id: `f:${a}:${f}`, group: "Start in a folder", label: `${AGENT_NAMES[a]} in ${folderOf(f)}`, hint: f, searchOnly: true, run: () => start(a, { cwd: f }) });
    }
    for (const p of past) if (!list.some((x) => nativeKey(x) === keyOf(p)) && !dormant.includes(p)) {
      items.push({ id: `p:${keyOf(p)}`, group: "Saved conversations", label: p.title, hint: `${AGENT_NAMES[p.agent]} · ${folderOf(p.cwd)}`, searchOnly: true, run: () => resumePast(p) });
    }
    return items;
  };

  const zooUi: ZooUi = {
    sessions, active, past, usage, prefs: settings, label: sessionLabel,
    start: (a, opts) => start(a, opts), select: selectSession, close: closeSession, error: showError,
    send: (id, text) => runCommand(id, { kind: "send", text }),
    openPane: setPane,
    setDraft: (text) => { if (activeId) { const typed = drafts.current.get(activeId)?.trimEnd(); drafts.current.set(activeId, typed ? `${typed}\n\n${text}` : text); setDraftSeq((n) => n + 1); } },
  };

  return (
    <ZooContext.Provider value={zooUi}>
    <div className={`app ${layout.left ? "" : "no-left"} ${!active || showSettings ? "no-rail" : railOpen ? "" : "slim-right"}`}
      data-skin={settings.skin === "agent" ? agent : custom ? custom.base : settings.skin}
      style={{ "--agent-claude": settings.agentColors.claude, "--agent-codex": settings.agentColors.codex, "--agent-grok": settings.agentColors.grok, "--agent-gemini": settings.agentColors.gemini, ...customColors } as React.CSSProperties}>
      <TintFilters />
      {layout.left ? (
        <aside className="sidebar">
          <div className="sidebar-head">
            <div className="brand"><img src={logoUrl} alt="" width={32} height={32} />Agent Zoo</div>
            <button className="icon-btn search-btn" onClick={() => setPalette(true)} aria-label="Search (Ctrl+K)" title="Search sessions, folders and actions (Ctrl+K)"><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L21 21" /></svg></button>
            <button className="icon-btn" onClick={() => setLayout({ left: false })} aria-label="Hide the sessions panel" title="Hide the sessions panel">«</button>
          </div>
          <div className="home-and-note">
          <button className={`new-session ${!active && !showSettings ? "on" : ""}`} title="Home: start a session or open a folder" onClick={() => { setActiveId(null); setShowSettings(false); }}><HomeIcon />Home</button>
          <button className="note-problem" onClick={openProblems} aria-label="Problems" title={`Write down a problem, or work on the ones you collected (${PROBLEM_KEYS})`}><svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h8M16.500 4.500l3 3L9 18l-4 1 1-4z" /></svg></button>
          </div>
          <NeedsYou />
          <SessionNav projects={projects} state={projectState} setState={setProjectState} onGoProject={goToProject} onToggleProject={(key) => setProjectState(toggleChosen(projectState, key))}
            folded={navFolded} setFolded={setNavFolded} activeId={activeId} project={navProject} onProject={setNavProject} label={sessionLabel} browsing={browsing}
            named={nameOf} onRenameOpen={renameOpen} onRenameSaved={(p, name) => setNames(withName(names, keyOf(p), name))}
            onResume={resumePast} onUnpin={(path) => setPinned(pinned.filter((p) => p !== path))} onDrop={onDropLoad}
            savedCount={past.filter((p) => !list.some((s) => s.info.agent === p.agent && (s.nativeId ?? s.info.nativeId) === p.id)).length}
            onSelect={selectSession} onClose={removeOpen} onRemove={(p) => forget(keyOf(p))} onBrowse={() => setBrowsing(!browsing)}
            onNew={(a, folder) => { setShowSettings(false); start(a, { cwd: folder }); }} />
          {updateOffered && updateLater && <button className="btn-small primary update-again" onClick={() => setUpdateLater(false)}>↑ Update to {update.version}</button>}
          <button className="feedback-row" onClick={() => setFeedback(true)}>How's Agent Zoo? <span>Give feedback</span></button>
          <button className={`profile-row ${showSettings ? "on" : ""}`} onClick={() => setShowSettings(!showSettings)} title="Settings">
            <Avatar choice={settings.avatar} name={settings.displayName || user} packs={packs} />
            <span className="profile-name">{settings.displayName || user || "You"}</span>
            <span className="profile-gear" aria-hidden="true">⚙</span>
          </button>
        </aside>
      ) : (
        <aside className={`sidebar-slim drop-zone ${slimDrop.over ? "drop-over" : ""}`} {...slimDrop.props}>
          <button className="icon-btn" onClick={() => setLayout({ left: true })} aria-label="Show the sessions panel" title="Show the sessions panel">»</button>
          <button className="icon-btn" onClick={() => { setActiveId(null); setShowSettings(false); }} aria-label="Home" title="Home: start a session or open a folder"><HomeIcon /></button>
          <button className="icon-btn" onClick={() => setBrowsing(!browsing)} aria-label="All sessions" title="All sessions">☰</button>
          {list.map((s) => (
            <button key={s.info.id} className={`slim-session ${s.info.id === activeId ? "active" : ""}`} onClick={() => selectSession(s.info.id)} title={`${sessionLabel(s)} · ${s.info.cwd}`}>
              <span className={`dot agent-${s.info.agent} ${s.status}`} aria-hidden="true" />
            </button>
          ))}
          <button className="icon-btn slim-avatar" onClick={() => setShowSettings(!showSettings)} title="Settings" aria-label="Settings"><Avatar choice={settings.avatar} name={settings.displayName || user} packs={packs} /></button>
        </aside>
      )}

      <main className="main" ref={mainRef}>
        <div className="main-col">
        {startError && !showSettings && (
          <div className="bring-list"><div className="bring-error" role="alert"><span className="bring-text">{startError}</span>
            <button className="icon-btn" onClick={() => setStartError("")} aria-label="Dismiss">×</button></div></div>
        )}
        {Object.keys(bringing).length > 0 && !showSettings && (
          <div className="bring-list" role="status">
            {Object.entries(bringing).map(([k, b]) => (
              <div key={k} className="bring-banner">
                <span className="bring-spin" aria-hidden="true" />
                <span className="bring-text"><strong>Bringing “{b.p.title}” here.</strong>{" "}
                  {b.status === "waiting" ? "It's waiting for an answer in its other window; answer it there, or close it now." : b.status === "idle" ? "Closing the other copy…" : "Waiting for it to finish what it's doing…"}</span>
                <button className="btn-small" onClick={() => bringHere(b.p, true)} title="Close the other copy now, even mid-task">Close it now</button>
                <button className="btn-small" onClick={() => { window.agents.takeOverCancel(b.p.id); stopBringing(k); }}>Cancel</button>
              </div>
            ))}
          </div>
        )}
        {showSettings ? (
          <SettingsPage settings={settings} onChange={setSettings} dark={dark} user={user} version={appVersion} update={updateOffered ? update.version : undefined} onUpdate={() => setUpdateLater(false)} usage={usage} onClose={() => setShowSettings(false)}
            tab={settingsTab} onTab={setSettingsTab} packs={packs} onPacksChanged={loadPacks}
            onFeedback={() => setFeedback(true)}
            onMakeMascot={async (agent, description) => {
              const folder = await window.agents.mascots.newFolder(description.split(/\s+/).slice(0, 4).join(" "));
              start(agent, { cwd: folder, prompt: makeMascotPrompt(description, folder) });
            }} />
        ) : <>
        {active && (
          <header className="topbar">
            <div className="title">{renamingTop
              ? <RenameInput value={nameOf(active) ?? ""} onDone={(name) => { setRenamingTop(false); if (name !== null) renameOpen(active, name); }} />
              : <strong onDoubleClick={() => setRenamingTop(true)} title="Double-click to rename">{nameOf(active) ?? active.info.title}</strong>}<BackToLead otherwise={<span className="muted">{active.info.cwd}</span>} /></div>
            <div className="chips">
              <div className="view-toggle" role="tablist" aria-label="View">
                {(["gui", "terminal"] as const).map((v) => (
                  <button key={v} role="tab" aria-selected={active.view === v} data-next={active.pendingView === v || undefined} disabled={v === "gui" && Boolean(active.info.cloud)}
                    title={v === "terminal" ? "Open this conversation in the agent's own terminal interface" : "Back to the chat view"}
                    onClick={() => switchView(active.info.id, v)}>{v === "gui" ? "Chat" : "Terminal"}</button>
                ))}
              </div>
              {active.view === "terminal" && active.info.agent === "claude" && !active.info.cloud && (
                <button className="btn-small" aria-pressed={reading === active.info.id} onClick={() => setReading(reading === active.info.id ? null : active.info.id)}
                  title="Claude's terminal only shows the latest part of a long chat">{reading === active.info.id ? "Back to the terminal" : "Read the whole chat"}</button>
              )}
              {active.model && <span className="chip">{active.model}</span>}
              <ContextRing used={active.usage?.contextUsed} total={active.usage?.contextWindow} />
              {active.usage?.costUsd !== undefined && !onPlan(usage[active.info.agent]) && <span className="chip" title="What this chat has cost so far">${active.usage.costUsd.toFixed(2)}</span>}
              <SwitchAgent /><SecondOpinion /><SideChat />
              <span className="topbar-tools" role="toolbar" aria-label="Side tools">
                {TOOLS.map((t) => (
                  <button key={t.id} className={`tool-btn ${pane === t.id ? "on" : ""}`} aria-pressed={pane === t.id} onClick={() => setPane(pane === t.id ? null : t.id)}
                    title={pane === t.id ? `Hide the ${t.label.toLowerCase()}` : t.id === "terminal" ? `Open a terminal in ${active.info.cwd}` : t.id === "files" ? `Files in ${active.info.cwd}` : t.id === "browser" ? "Open a browser beside the chat" : t.id === "history" ? "The project's Git history as a tree" : t.id === "mail" ? "Letters between the agents of this project" : t.id === "work" ? "Problems and tasks" : "Scheduled work and workflows"}
                    aria-label={t.label}>
                    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{t.icon}</svg>
                    {t.id === "mail" && <MailBadge />}
                  </button>
                ))}
              </span>
            </div>
          </header>
        )}
        {active?.pendingView && (
          <div className="bring-list" role="status"><div className="bring-banner">
            <span className="bring-spin" aria-hidden="true" />
            <span className="bring-text"><strong>{AGENT_NAMES[active.info.agent]} is still working.</strong> {active.pendingView === "terminal" ? "Terminal" : "Chat"} opens as soon as it's done.</span>
            <button className="btn-small" onClick={() => switchView(active.info.id, active.pendingView!, undefined, true)} title="Stops what it's doing right now">Switch now (stops it)</button>
            <button className="btn-small" onClick={() => switchView(active.info.id, active.view)}>Cancel</button>
          </div></div>
        )}
        {active?.view === "terminal" && <div className="zoo-above in-terminal"><Board /></div>}
        {active?.view === "terminal" && voiceHint === active.info.id && voice && (
          <div className="voice-hint" role="status">
            <span className="voice-dot" aria-hidden="true" />
            <span>{voice.terminal.hint}</span>
            <button className="icon-btn" onClick={() => setVoiceHint(null)} aria-label="Dismiss">×</button>
          </div>
        )}
        {active?.view === "terminal" && reading === active.info.id && <WholeChat session={active} onClose={() => setReading(null)} />}
        {active?.view === "terminal" ? <TerminalView key={active.info.id} sessionId={active.info.id} /> : <>
        {active ? <ModelHelpContext.Provider value={modelHelp(active)}><Transcript items={active.items} onDecide={decide} empty={empty} /></ModelHelpContext.Provider> : <div className="home-scroll">{empty}</div>}
        {active && (
          <div className="composer-dock" ref={dockRef}>
          <div className="zoo-above"><Board /><QueueStrip /></div>
          <Composer key={`${active.info.id}:${draftSeq}`} running={active.running} disabled={active.exited && Boolean(active.info.cloud)} onSend={send}
            onQueue={active.info.cloud ? undefined : (text, images) => { window.agents.zoo.call("zoo:enqueue", { sessionId: active.info.id, text, images }).catch((err) => showError(active.info.id, err)); }}
            onStop={stop}
            commands={active.commands} models={active.models} model={active.model} effort={active.effort}
            onCommand={(cmd, args) => {
              const typed = `/${cmd.name}${args ? " " + args : ""}`;
              if (cmd.run === "terminal") switchView(active.info.id, "terminal", typed + "\r");
              else if (cmd.run === "panel") setPanel({ sessionId: active.info.id, kind: active.info.agent === "codex" ? CODEX_PANELS[cmd.name]!.kind : active.info.agent === "gemini" ? GEMINI_PANELS[cmd.name]!.kind : (cmd.name as PanelKind) });
              else runCommand(active.info.id, { kind: "slash", name: cmd.name, args });
            }}
            onPickModel={(model, effort) => runCommand(active.info.id, { kind: "setModel", model, effort })}
            panel={panel?.sessionId === active.info.id
              ? <CommandPanel key={panel.kind} kind={panel.kind} agent={active.info.agent} sessionId={active.info.id} mode={active.permissionMode} onClose={() => setPanel(null)}
                  onTerminal={(typed) => { setPanel(null); switchView(active.info.id, "terminal", typed); }} />
              : undefined}
            modeLabel={active.info.agent === "claude" ? modeLabel(active.permissionMode ?? "default")
              : active.info.agent === "codex" ? `Access: ${modeLabel(active.permissionMode ?? "auto", "codex")}`
              : active.info.agent === "gemini" ? `Approvals: ${modeLabel(active.permissionMode ?? "default", "gemini")}` : undefined}
            onMode={() => setPanel(panel?.kind === "mode" && panel.sessionId === active.info.id ? null : { sessionId: active.info.id, kind: "mode" })}
            draft={drafts.current.get(active.info.id) ?? ""} big={writing === active.info.id} onBig={(on) => setWriting(on ? active.info.id : null)}
            onDraft={(text) => drafts.current.set(active.info.id, text)}
            pictures={draftPictures.current.get(active.info.id) ?? []} onPictures={(images) => draftPictures.current.set(active.info.id, images)} voice={voice}
            onVoiceTerminal={async () => {
              const id = active.info.id;
              try {
                if (active.info.agent === "codex") await window.agents.openCodexVoice(id);
                else {
                  const typed = await voice?.terminal.typeOnOpen?.().catch(() => undefined);
                  await switchView(id, "terminal", typed);
                }
                setVoiceHint(id);
              } catch (err) { showError(id, err); }
            }}
            mascot={<Mascot pack={pack} state={active.status} size={56} />}
            status={active.exited ? "Stopped. Send a message to start again" : wasStopped(active) ? STOPPED : mascotLabel(active.status)} />
          </div>
        )}
        </>}
        </>}
        </div>
        {toolsUsed.includes("files") && (
          <FilesPane visible={paneVisible && pane === "files"} sessionId={active && !active.info.cloud ? active.info.id : null} folder={active?.info.cwd ?? ""}
            refreshKey={`${active?.info.id}:${active?.running}`} width={paneWidth} setWidth={setPaneWidth} onHide={() => setPane(null)} />
        )}
        {toolsUsed.includes("browser") && <BrowserPane agent={agentBrowser} visible={paneVisible && pane === "browser"} width={paneWidth} setWidth={setPaneWidth} onHide={() => setPane(null)} />}
        {([["history", "History", HistoryPane], ["mail", "Mailroom", MailPane], ["work", "Tasks", WorkPane], ["automation", "Automations", AutomationPane]] as const).map(([id, label, Pane]) => toolsUsed.includes(id) && (
          <PaneFrame key={id} hidden={!(paneVisible && pane === id)} label={label} width={paneWidth} setWidth={setPaneWidth} head={<>
            <strong>{label}</strong><span className="pane-spacer" />
            <button className="icon-btn" onClick={() => setPane(null)} aria-label={`Hide ${label}`} title={`Hide ${label}`}>×</button>
          </>}><div className="zoo-pane"><Pane visible={paneVisible && pane === id} /></div></PaneFrame>
        ))}
        {Object.keys(shells).length > 0 || (pane === "terminal" && active) ? (
          <ShellPane visible={paneVisible && pane === "terminal"} state={shells} sessionId={active?.info.id ?? null}
            folder={active?.info.cwd ?? ""} width={paneWidth} setWidth={setPaneWidth}
            onNew={newShell} onClose={closeShell} onHide={() => setPaneOpen(false)}
            onPick={(id) => activeId && setShells((prev) => ({ ...prev, [activeId]: { ...prev[activeId]!, current: id } }))} />
        ) : null}
      </main>

      {active && !showSettings && railOpen && (
        <aside className="rail">
          <div className="rail-top"><button className="icon-btn" onClick={() => (paneVisible ? setRailWithPane(false) : setLayout({ right: false }))} aria-label="Hide the details panel" title="Hide the details panel">»</button></div>
          <RailSection title="Usage" id="usage" folded={folded} setFolded={setFolded}
            summary={usage[active.info.agent]?.windows[0] ? `${usage[active.info.agent]!.windows[0]!.usedPct}%` : undefined}>
            <UsageDetails agent={active.info.agent} usage={usage[active.info.agent]} sessionCost={active.usage?.costUsd} />
          </RailSection>
          {/* Team and Plan only take up room when there's something in them. */}
          <TeamSection subs={subagentsOf(active.items)} pack={pack} section={(summary, body) =>
            <RailSection title="Team" id="team" folded={folded} setFolded={setFolded} summary={summary}>{body}</RailSection>} />
          {active.plan.length > 0 && (
            <RailSection title="Plan" id="plan" folded={folded} setFolded={setFolded}
              summary={`${active.plan.filter((p) => p.status === "done").length}/${active.plan.length}`}>
              <ul className="plan">{active.plan.map((p, i) => <li key={i} data-status={p.status}>{p.text}</li>)}</ul>
            </RailSection>
          )}
          <RailSection title="Session" id="session" folded={folded} setFolded={setFolded}>
            <dl>
              <dt>Agent</dt><dd>{AGENT_NAMES[active.info.agent]}</dd>
              {active.model && <><dt>Model</dt><dd>{active.model}</dd></>}
              {active.usage && <><dt>Tokens</dt><dd>{fmtTokens(active.usage.inputTokens)} in · {fmtTokens(active.usage.outputTokens)} out</dd></>}
              <dt>Hooks run</dt><dd>{active.hooks}</dd>
            </dl>
          </RailSection>
        </aside>
      )}
      {active && !showSettings && !railOpen && (
        <aside className="rail-slim">
          <button className="icon-btn" onClick={() => { setLayout({ right: true }); if (paneVisible) setRailWithPane(true); }} aria-label="Show the details panel" title="Show the details panel">«</button>
        </aside>
      )}
      {browsing && (
        <SessionBrowser sessions={list} past={past} activeId={activeId} expanded={expanded} setExpanded={setExpanded} label={sessionLabel}
          onSelect={selectSession} onResume={resumePast} onOpenMany={openMany}
          onPin={(path) => { setPinned([...new Set([...pinned, path])]); setProjectState(keepChosen(projectState, [path])); if (navProject !== ALL_PROJECTS) setNavProject(path); setNavFolded(navFolded.filter((k) => k !== path)); }} onOpenCloud={openCloud} onCloudTask={setCloudTask}
          onDismiss={() => setBrowsing(false)} />
      )}
      <MailCourier />
      <PhoneSync />
      <ProblemDialog projects={projects.list} lead={leadAgent} current={activeProject || (navProject && navProject !== ALL_PROJECTS ? navProject : undefined)} />
      {palette && <CommandPalette items={paletteItems()} onClose={() => setPalette(false)} />}
      {updateOffered && !updateLater && (
        <UpdatePrompt update={update} busy={busyCount} extras={updateExtras} waiting={updateWaiting} problem={updateProblem}
          onUpdate={() => {
            if (update.status === "manual") { window.open(`${REPO}/releases/download/v${update.version}/Agent-Zoo-${update.version}-arm64.dmg`, "_blank"); setUpdateLater(true); }
            else if (busyCount) setUpdateWaiting(true);
            else installNow();
          }}
          onCancel={() => setUpdateWaiting(false)} onLater={() => setUpdateLater(true)} />
      )}
      {feedback && <FeedbackCard pack={packFor(active?.info.agent ?? leadAgent)} version={appVersion} onClose={() => setFeedback(false)} />}
      <ReportDialog version={appVersion} />
      <InAppPages />
      {starAsk && !feedback && !(updateOffered && !updateLater) && <StarPrompt onClose={() => setStarAsk(false)} />}
      {elsewhere && (
        <ElsewhereDialog p={elsewhere} onCancel={() => setElsewhere(null)}
          onBring={() => { const p = elsewhere; setElsewhere(null); bringHere(p); }}
          onCopy={() => { const p = elsewhere; setElsewhere(null); start(p.agent, { cwd: p.cwd, resumeId: p.id, fork: true }); }}
          onAnyway={() => { const p = elsewhere; setElsewhere(null); start(p.agent, { cwd: p.cwd, resumeId: p.id }); }} />
      )}
      {cloudTask && <CloudTask task={cloudTask} onPickFolder={() => window.agents.pickFolder()} onClose={() => setCloudTask(null)} />}
    </div>
    </ZooContext.Provider>
  );
}
