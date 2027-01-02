import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AgentEvent, AgentId, SessionCommand, SessionInfo } from "@shared/events";
import type { ZooCalls, ZooEvents } from "@shared/together";
import type { AccountInfo, PastSession, UsageLimits } from "@shared/commands";
import type { MicAccessStatus, VoiceModelState } from "@shared/voice";
import type { LocalMediaResult, RemoteMediaResult } from "@shared/media";
import type { ArtifactContent } from "@shared/artifacts";

const api = {
  /** fork: open a copy of the resumed conversation (Claude and Codex). */
  createSession: (agent: AgentId, cwd: string, resumeId?: string, permissionMode?: string, cloud?: string, fork?: boolean): Promise<SessionInfo> => ipcRenderer.invoke("session:create", agent, cwd, resumeId, permissionMode, cloud, fork),
  cloudRun: (action: "diff" | "apply", taskId: string, cwd?: string): Promise<string> => ipcRenderer.invoke("cloud:run", action, taskId, cwd),
  onSessionsChanged(cb: () => void) {
    const listener = () => cb();
    ipcRenderer.on("sessions:changed", listener);
    return () => { ipcRenderer.removeListener("sessions:changed", listener); };
  },
  /** Agents working together: requests and events are listed in shared/together.ts. */
  zoo: {
    call: <K extends keyof ZooCalls>(name: K, input: ZooCalls[K]["in"]): Promise<ZooCalls[K]["out"]> => ipcRenderer.invoke("zoo:call", name, input),
    on<K extends keyof ZooEvents>(name: K, cb: (payload: ZooEvents[K]) => void) {
      const listener = (_: unknown, n: string, payload: ZooEvents[K]) => { if (n === name) cb(payload); };
      ipcRenderer.on("zoo:event", listener);
      return () => { ipcRenderer.removeListener("zoo:event", listener); };
    },
  },
  github: {
    /** Who GitHub's command-line tool is signed in as, if it's here. */
    user: (): Promise<string | undefined> => ipcRenderer.invoke("github:user"),
    star: (): Promise<void> => ipcRenderer.invoke("github:star"),
    report: (title: string, body: string): Promise<string> => ipcRenderer.invoke("github:report", title, body),
  },
  mascots: {
    list: (): Promise<{ id: string; name: string; agent?: string; description: string; svg: string; user: true }[]> => ipcRenderer.invoke("mascots:list"),
    remove: (id: string): Promise<void> => ipcRenderer.invoke("mascots:remove", id),
    newFolder: (name: string): Promise<string> => ipcRenderer.invoke("mascots:newFolder", name),
    onChanged(cb: () => void) {
      const listener = () => cb();
      ipcRenderer.on("mascots:changed", listener);
      return () => { ipcRenderer.removeListener("mascots:changed", listener); };
    },
  },
  accounts: (): Promise<Record<AgentId, AccountInfo>> => ipcRenderer.invoke("app:accounts"),
  /** Runs an agent's own sign-in or sign-out in a small terminal; returns its terminal id. */
  accountRun: (agent: AgentId, action: "login" | "logout", cols?: number, rows?: number): Promise<string> => ipcRenderer.invoke("account:run", agent, action, cols, rows),
  accountClose: (id: string): Promise<void> => ipcRenderer.invoke("account:close", id),
  /** A shell in a session's folder for the Terminal pane; returns its terminal id. */
  shellOpen: (sessionId: string, cols?: number, rows?: number): Promise<string> => ipcRenderer.invoke("shell:open", sessionId, cols, rows),
  shellClose: (id: string): Promise<void> => ipcRenderer.invoke("shell:close", id),
  /** A new version: whether one is downloading or ready, and restarting into it. */
  updateState: (): Promise<{ status: "idle" | "downloading" | "ready" | "manual" | "error"; version?: string; percent?: number; error?: string }> => ipcRenderer.invoke("update:get"),
  updateInstall: (): Promise<void> => ipcRenderer.invoke("update:install"),
  /** Looks for a new version now; resolves to a sentence saying what it found. */
  updateCheck: (): Promise<string> => ipcRenderer.invoke("update:check"),
  onUpdate(cb: (s: { status: "idle" | "downloading" | "ready" | "manual" | "error"; version?: string; percent?: number; error?: string }) => void) {
    const listener = (_: unknown, s: Parameters<typeof cb>[0]) => cb(s);
    ipcRenderer.on("update:state", listener);
    return () => { ipcRenderer.removeListener("update:state", listener); };
  },
  /** Local web servers (dev servers) for the Browser pane: port and the program listening. */
  browserServers: (): Promise<{ port: number; name?: string }[]> => ipcRenderer.invoke("browser:servers"),
  /** The Files pane: a session's folder (paths are relative to it). */
  files: {
    list: (sessionId: string, rel: string): Promise<{ name: string; dir: boolean }[]> => ipcRenderer.invoke("files:list", sessionId, rel),
    read: (sessionId: string, rel: string): Promise<
      | { kind: "text"; text: string; mtime: number; size: number }
      | { kind: "image"; dataUrl: string; mtime: number; size: number }
      | { kind: "binary" | "too-big"; mtime: number; size: number }> => ipcRenderer.invoke("files:read", sessionId, rel),
    stat: (sessionId: string, rel: string): Promise<{ mtime: number; size: number } | null> => ipcRenderer.invoke("files:stat", sessionId, rel),
    write: (sessionId: string, rel: string, text: string, expectMtime?: number): Promise<{ mtime: number }> => ipcRenderer.invoke("files:write", sessionId, rel, text, expectMtime),
    create: (sessionId: string, dirRel: string, name: string, isDir: boolean): Promise<{ rel: string; dir: boolean }> => ipcRenderer.invoke("files:create", sessionId, dirRel, name, isDir),
    rename: (sessionId: string, rel: string, name: string): Promise<void> => ipcRenderer.invoke("files:rename", sessionId, rel, name),
    move: (sessionId: string, rel: string, dirRel: string): Promise<void> => ipcRenderer.invoke("files:move", sessionId, rel, dirRel),
    import: (sessionId: string, dirRel: string, sources: string[]): Promise<{ added: { rel: string; dir: boolean }[]; failed: { name: string; reason: string }[] }> => ipcRenderer.invoke("files:import", sessionId, dirRel, sources),
    paste: (sessionId: string, dirRel: string): Promise<{ added: { rel: string; dir: boolean }[]; failed: { name: string; reason: string }[] } | null> => ipcRenderer.invoke("files:paste", sessionId, dirRel),
    pick: (sessionId: string, dirRel: string, kind: "files" | "folder"): Promise<{ added: { rel: string; dir: boolean }[]; failed: { name: string; reason: string }[] } | null> => ipcRenderer.invoke("files:pick", sessionId, dirRel, kind),
    pathFor: (file: File): string => { try { return webUtils.getPathForFile(file); } catch { return ""; } },
    reveal: (sessionId: string, rel: string): Promise<void> => ipcRenderer.invoke("files:reveal", sessionId, rel),
    readMedia: (sessionId: string, ref: string): Promise<LocalMediaResult> => ipcRenderer.invoke("files:readMedia", sessionId, ref),
    openPdf: (sessionId: string, ref: string): Promise<void> => ipcRenderer.invoke("files:openPdf", sessionId, ref),
  },
  /** Explicit user-triggered remote media loading (never called automatically). */
  media: {
    fetchRemote: (url: string): Promise<RemoteMediaResult> => ipcRenderer.invoke("media:fetchRemote", url),
  },
  /** Safe read-only access to Gemini (Antigravity) local artifacts inside the session's brain folder. */
  artifacts: {
    read: (sessionId: string, filePath: string): Promise<ArtifactContent> => ipcRenderer.invoke("artifacts:read", sessionId, filePath),
  },
  /** Brings the app window forward (clicking a desktop alert). */
  focusWindow: (): Promise<void> => ipcRenderer.invoke("app:focus"),
  /** Whether Claude Code's voice mode (/voice) is switched on in its settings. */
  claudeVoiceOn: (): Promise<boolean> => ipcRenderer.invoke("claude:voiceOn"),
  openCodexVoice: (sessionId: string): Promise<void> => ipcRenderer.invoke("codex:voiceOpen", sessionId),
  /** On-computer voice typing: pinned speech model management and offline file reads. */
  voice: {
    status: (): Promise<VoiceModelState> => ipcRenderer.invoke("voice:status"),
    download: (): Promise<VoiceModelState> => ipcRenderer.invoke("voice:download"),
    cancel: (): Promise<VoiceModelState> => ipcRenderer.invoke("voice:cancel"),
    remove: (): Promise<VoiceModelState> => ipcRenderer.invoke("voice:remove"),
    readModelFile: (relPath: string): Promise<Uint8Array> => ipcRenderer.invoke("voice:readModelFile", relPath),
    readRuntimeFile: (fileName: string): Promise<Uint8Array> => ipcRenderer.invoke("voice:readRuntimeFile", fileName),
    micAccess: (): Promise<MicAccessStatus> => ipcRenderer.invoke("voice:micAccess"),
    onState(cb: (state: VoiceModelState) => void) {
      const listener = (_: unknown, state: VoiceModelState) => cb(state);
      ipcRenderer.on("voice:state", listener);
      return () => { ipcRenderer.removeListener("voice:state", listener); };
    },
  },
  /** Closes the copy of a Claude conversation running elsewhere once its turn is over (now: don't wait). */
  takeOver: (sessionId: string, now?: boolean): Promise<"closed" | "gone"> => ipcRenderer.invoke("session:takeOver", sessionId, now),
  takeOverCancel: (sessionId: string): Promise<void> => ipcRenderer.invoke("session:takeOverCancel", sessionId),
  onTakeOverWaiting(cb: (sessionId: string, status: string) => void) {
    const listener = (_: unknown, id: string, status: string) => cb(id, status);
    ipcRenderer.on("takeover:waiting", listener);
    return () => { ipcRenderer.removeListener("takeover:waiting", listener); };
  },
  usage: (): Promise<Partial<Record<AgentId, UsageLimits>>> => ipcRenderer.invoke("usage:get"),
  /** Re-reads plan limits (one agent, or all when omitted). */
  refreshUsage: (agent?: AgentId): Promise<Partial<Record<AgentId, UsageLimits>>> => ipcRenderer.invoke("usage:refresh", agent),
  pastSessions: (fresh?: boolean): Promise<PastSession[]> => ipcRenderer.invoke("sessions:past", fresh),
  onUsage(cb: (all: Partial<Record<AgentId, UsageLimits>>) => void) {
    const listener = (_: unknown, all: Partial<Record<AgentId, UsageLimits>>) => cb(all);
    ipcRenderer.on("usage:update", listener);
    return () => { ipcRenderer.removeListener("usage:update", listener); };
  },
  command: (id: string, cmd: SessionCommand): Promise<void> => ipcRenderer.invoke("session:command", id, cmd),
  /** Data for a panel (Claude's /mcp, /status, /context) or a setting change, straight from the agent. */
  saved: (id: string): Promise<AgentEvent[]> => ipcRenderer.invoke("session:saved", id),
  query: (id: string, subtype: string, payload?: Record<string, unknown>): Promise<any> => ipcRenderer.invoke("session:query", id, subtype, payload),
  closeSession: (id: string): Promise<void> => ipcRenderer.invoke("session:close", id),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("dialog:pickFolder"),
  info: (): Promise<{ home: string; user: string; version: string; cwd: string; autoStart: AgentId | null; autoView: "terminal" | null; autoPrompt: string | null; autoType: string | null }> => ipcRenderer.invoke("app:info"),
  /** Switches a session's view, once its agent has finished what it's doing (now: at once, which stops it). */
  setView: (id: string, view: "gui" | "terminal", cols?: number, rows?: number, typeOnOpen?: string, now?: boolean): Promise<void> => ipcRenderer.invoke("session:view", id, view, cols, rows, typeOnOpen, now),
  /** Settings → Remove Agent Zoo: what it would delete, and doing it. */
  removalInfo: (): Promise<{ kind: "deb" | "appimage" | "mac" | "windows" | "dev"; data: string[] }> => ipcRenderer.invoke("app:removal"),
  removeApp: (): Promise<void> => ipcRenderer.invoke("app:remove"),
  termInput: (id: string, data: string) => ipcRenderer.send("term:input", id, data),
  termResize: (id: string, cols: number, rows: number) => ipcRenderer.send("term:resize", id, cols, rows),
  onTermData(cb: (sessionId: string, chunk: string) => void) {
    const listener = (_: unknown, id: string, chunk: string) => cb(id, chunk);
    ipcRenderer.on("term:data", listener);
    return () => { ipcRenderer.removeListener("term:data", listener); };
  },
  onEvent(cb: (sessionId: string, e: AgentEvent) => void) {
    const listener = (_: unknown, id: string, e: AgentEvent) => cb(id, e);
    ipcRenderer.on("session:event", listener);
    return () => { ipcRenderer.removeListener("session:event", listener); };
  },
};

export type AgentsApi = typeof api;
contextBridge.exposeInMainWorld("agents", api);
