// Owns every session. Each session has two views of one conversation:
//   "gui":      the agent's machine interface, drawn by Agent Zoo
//   "terminal": the agent's own terminal interface in a pseudo-terminal (nothing is ever out of reach)
// Only one view may drive a conversation at a time, so switching closes one and resumes the other.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { STOPPED, type AgentEvent, type AgentId, type SessionCommand, type SessionInfo } from "@shared/events";
import { ClaudeSession, claudeZooArgs, type AgentSession } from "./adapters/claude";
import { claudeHistory, claudeLastMode } from "./adapters/claude-mapper";
import { ReplaySession } from "./adapters/replay";
import { CodexSession } from "./adapters/codex";
import { CODEX_ACCESS } from "./adapters/codex-mapper";
import { GrokSession } from "./adapters/grok";
import { AGY, GeminiSession } from "./adapters/gemini";
import { folderProblem } from "./adapters/process";
import { TerminalSession } from "./terminal";
import { terminalBusy } from "./live-sessions";
import { carryOnText, modeName, whenToSwitch } from "./mode-switch";
import type { OpenOptions, ZooLink } from "./together/core";
import { AGENT_MODES, AGENT_QUERIES, type ModelOption } from "@shared/commands";
import { checkImages } from "@shared/images";

export type View = "gui" | "terminal";

/** Agent Zoo's own tools for agents (src/main/together); absent in tests that don't need them. */
interface Together {
  userMode?(id: string, mode: string): void;
  prepareOpen?(o: OpenOptions): void;
  onOpen(info: SessionInfo, o: OpenOptions): void;
  onClose(id: string): void;
  link(id: string): ZooLink | undefined;
}

interface Sink {
  event(sessionId: string, e: AgentEvent): void;
  termData(sessionId: string, chunk: string): void;
  limits(patch: Extract<AgentEvent, { kind: "limits" }>["limits"]): void;
}

interface Entry {
  info: SessionInfo;
  view: View;
  gen: number; // bumps on every switch, so a closing process's last events are dropped
  agent?: AgentSession;
  term?: TerminalSession;
  nativeId?: string; // the agent's own session id (Claude's is chosen by us up front)
  hadTurn: boolean;
  usedTerminal: boolean;
  running: boolean;
  stopping?: boolean; // Stop was pressed during this turn, so its end is not a failure
  exited: boolean; // the agent's process ended; the next message starts it again on the same conversation
  stopTimer?: NodeJS.Timeout;
  models?: ModelOption[]; // what the agent offers (Gemini: needed to name a model for its Terminal view)
  model?: string;  // chosen in the picker; Claude and Grok apply it by restarting on the same conversation
  effort?: string;
  permissionMode?: string; // Claude's, kept so a restart or the Terminal view keeps the same mode
  forkFrom?: string; // "Open a copy": the conversation this one starts as a copy of (until it has its own)
  codexAccessOverride?: string;
  turnMode?: string; // the mode the running turn started in
  modeWait?: "ask" | "soon"; // a new mode that waits for the right moment in the running turn (see mode-switch.ts)
  carryOn?: boolean; // the turn is being ended only so it can carry on in the new mode
  asks: Set<string>; // approvals waiting for an answer (not questions)
  steps: Set<string>; // edits, commands and other steps in progress
  pendingView?: { view: View; cols: number; rows: number; typeOnOpen?: string; timer?: NodeJS.Timeout }; // a switch waiting for the agent
  termActive?: number; // when the terminal interface last drew something
  pendingType?: () => void; // types a queued command once the terminal interface first draws
}

/** Where Claude saves a conversation (it appears once the conversation has a message). */
const claudeFile = (cwd: string, id: string) => join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
const claudeHasHistory = (cwd: string, id: string) => existsSync(claudeFile(cwd, id));

const NAMES: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" };
/** How long an agent gets to stop by itself after Stop is pressed. */
const STOP_MS = 15_000;

export class SessionManager {
  private sessions = new Map<string, Entry>();

  together?: Together;

  constructor(private sink: Sink) {}

  /** Starts a session; `resumeId` reopens a conversation the agent saved earlier (or, with fork, a copy of it). */
  create(agent: AgentId, cwd: string, resumeId?: string, permissionMode?: string, cloud?: string, fork?: boolean): SessionInfo {
    // Settings → Sessions has a choice per agent. "default" stays unsaid, so what's in the agent's own settings applies.
    const mode = permissionMode !== "default" && agent !== "grok" && AGENT_MODES[agent].some((m) => m.id === permissionMode) ? permissionMode : undefined;
    return this.open({ agent, cwd, resumeId, permissionMode: mode, cloud, fork });
  }

  open(o: OpenOptions): SessionInfo {
    this.together?.prepareOpen?.(o);
    const { agent, cwd, resumeId, permissionMode, cloud, fork } = o;
    if (fork && (!resumeId || agent === "grok")) throw new Error(agent === "grok" ? "Grok can't copy a conversation yet." : "Nothing to copy.");
    if (cloud !== undefined && (agent !== "claude" || !/^[\w:/.?=&%-]{4,300}$/.test(cloud))) throw new Error("That doesn't look like a cloud session link or ID.");
    const info: SessionInfo = { id: randomUUID(), agent, cwd, title: o.title ?? (cloud ? "Cloud session" : basename(cwd)), cloud };
    const entry: Entry = {
      info, view: "gui", gen: 0, hadTurn: Boolean(resumeId), usedTerminal: false, running: false, exited: false, asks: new Set(), steps: new Set(),
      // A copy gets its own id: Claude's is chosen here; Codex's and Gemini's arrive when the copy is made.
      nativeId: fork ? (agent === "claude" ? randomUUID() : undefined) : resumeId ?? (agent === "claude" ? randomUUID() : undefined),
      forkFrom: fork ? resumeId : undefined,
      permissionMode,
      codexAccessOverride: agent === "codex" ? permissionMode : undefined,
      model: o.model, effort: o.effort,
    };
    info.nativeId = entry.nativeId;
    this.sessions.set(info.id, entry);
    if (!cloud) this.together?.onOpen(info, o);
    // Cloud sessions only exist in Claude's own interface: the app opens them in the Terminal view (see setView).
    if (!cloud) this.startGui(entry);
    return info;
  }

  private emitFor(entry: Entry) {
    const gen = entry.gen;
    return (e: AgentEvent) => {
      if (gen !== entry.gen || entry.exited) return;
      if (e.kind === "session.started" && entry.info.agent !== "claude") entry.nativeId = e.sessionId;
      if (e.kind === "user.message") entry.hadTurn = true;
      if (e.kind === "limits") this.sink.limits(e.limits);
      if (e.kind === "mode") entry.permissionMode = e.mode;
      if (e.kind === "models" && entry.info.agent === "gemini") {
        if (e.models.length) entry.models = e.models;
        entry.model = e.current ?? entry.model;
        entry.effort = e.effort ?? entry.effort;
      }
      if (e.kind === "turn.started") { entry.running = true; entry.stopping = false; entry.turnMode = entry.codexAccessOverride ?? entry.permissionMode; entry.steps.clear(); entry.asks.clear(); }
      if (e.kind === "user.message" && entry.carryOn) { e = { kind: "notice", text: `Now in "${modeName(entry.info.agent, entry.turnMode ?? "")}". ${NAMES[entry.info.agent]} carries on.` }; entry.carryOn = false; }
      if (e.kind === "tool.started") entry.steps.add(e.id);
      if (e.kind === "tool.finished") entry.steps.delete(e.id);
      if (e.kind === "permission.resolved") entry.asks.delete(e.id);
      if (e.kind === "permission.request" && !e.question) {
        // Codex reads its access level when a turn starts; until the next one, the app says yes for full access.
        if (entry.codexAccessOverride === "full" && e.options.some((o) => o.id === "allow")) { entry.agent?.respond(e.id, "allow"); return; }
        entry.asks.add(e.id);
        if (entry.modeWait) { this.carryOn(entry); return; }
      }
      if (e.kind === "exited") { this.ended(entry, e.code); return; }
      if (e.kind === "turn.done") {
        clearTimeout(entry.stopTimer); entry.stopTimer = undefined;
        entry.modeWait = undefined;
        if (entry.carryOn && !e.ok && !entry.stopping) { this.resumeTurn(entry); return; }
        entry.carryOn = false;
        entry.running = false;
        // Every agent words this differently ("interrupted", "error_during_execution"); the user only pressed Stop.
        if (entry.stopping && !e.ok) e = { ...e, error: STOPPED };
        entry.stopping = false;
      }
      this.sink.event(entry.info.id, e);
      if (e.kind === "tool.finished" && entry.modeWait === "soon" && !entry.steps.size) this.carryOn(entry);
    };
  }

  /** Ends the running turn between two steps; resumeTurn() goes on from there. */
  private carryOn(entry: Entry) {
    entry.modeWait = undefined;
    entry.carryOn = true;
    const gen = entry.gen;
    // Not inside the event that led here.
    queueMicrotask(() => {
      if (gen !== entry.gen || !entry.running || !entry.carryOn || entry.stopping) return;
      entry.agent?.interrupt();
      if (entry.running && entry.carryOn) entry.stopTimer ??= setTimeout(() => { entry.stopTimer = undefined; if (gen === entry.gen && entry.carryOn) { entry.carryOn = false; this.interrupt(entry); } }, STOP_MS);
    });
  }

  /** The turn ended to make room for the new mode: to everyone else it's still the same turn. */
  private resumeTurn(entry: Entry) {
    const { id, agent } = entry.info, gen = entry.gen;
    for (const step of entry.steps) this.sink.event(id, { kind: "tool.finished", id: step, ok: false, result: { kind: "text", text: "Not run yet: the approval mode changed first." } });
    entry.steps.clear();
    queueMicrotask(() => {
      if (gen !== entry.gen || !entry.carryOn) return;
      entry.turnMode = entry.codexAccessOverride ?? entry.permissionMode;
      entry.agent?.send(carryOnText(agent, entry.turnMode ?? ""));
    });
  }

  /** The user chose another mode while the agent works. */
  private modeChanged(entry: Entry, mode: string) {
    if (!entry.running || !entry.agent || entry.carryOn) return;
    const when = whenToSwitch(entry.info.agent, entry.turnMode, mode);
    entry.modeWait = when === "never" ? undefined : when;
    if (when !== "never" && (entry.asks.size || (when === "soon" && !entry.steps.size))) this.carryOn(entry);
    else if (mode === "full" && when === "never") for (const id of [...entry.asks]) entry.agent.respond(id, "allow");
  }

  /** The agent's process is gone. Whatever was running ends with it, so nothing is left spinning. */
  private ended(entry: Entry, code: number | null) {
    clearTimeout(entry.stopTimer);
    entry.stopTimer = undefined;
    if (entry.running) this.sink.event(entry.info.id, { kind: "turn.done", ok: false, error: code ? `${NAMES[entry.info.agent]} stopped unexpectedly` : STOPPED });
    entry.running = false;
    entry.stopping = false;
    entry.carryOn = false; entry.modeWait = undefined; entry.asks.clear(); entry.steps.clear();
    entry.exited = true;
    this.sink.event(entry.info.id, { kind: "exited", code });
  }

  /** Starts an ended session again, continuing the same conversation. */
  private restart(entry: Entry) {
    entry.gen++;
    this.sink.event(entry.info.id, { kind: "view", view: "gui" });
    this.startGui(entry);
  }

  /** Stops the turn; an agent that doesn't react is closed, and reopens with the next message. */
  private interrupt(entry: Entry) {
    entry.agent?.interrupt();
    if (!entry.running) return;
    entry.stopping = true;
    if (entry.stopTimer) return;
    const gen = entry.gen;
    entry.stopTimer = setTimeout(() => {
      entry.stopTimer = undefined;
      if (gen !== entry.gen || !entry.running) return;
      const name = NAMES[entry.info.agent];
      entry.agent?.close();
      this.sink.event(entry.info.id, { kind: "notice", text: `${name} didn't stop in time, so it was closed. Your next message starts it again where the conversation left off.` });
      this.ended(entry, 0);
    }, STOP_MS);
  }

  private startGui(entry: Entry) {
    const { agent, cwd } = entry.info;
    entry.exited = false;
    const emit = this.emitFor(entry);
    const replay = process.env.AGENTS_GUI_REPLAY;
    if (replay) { entry.agent = new ReplaySession(replay, agent, emit); return; }
    const { model, effort } = entry;
    const zoo = this.together?.link(entry.info.id);
    if (agent === "claude") {
      const resume = claudeHasHistory(cwd, entry.nativeId!);
      // A copy that hasn't had its own first message yet still starts from the original.
      const forkFrom = !resume && entry.forkFrom && claudeHasHistory(cwd, entry.forkFrom) ? entry.forkFrom : undefined;
      // Show the saved conversation first, so Chat matches whatever happened in the Terminal view.
      const shown = resume ? entry.nativeId! : forkFrom;
      if (shown) {
        try { emit({ kind: "history", events: claudeHistory(readFileSync(claudeFile(cwd, shown), "utf8")) }); }
        catch (err) { emit({ kind: "error", message: `Couldn't read the saved conversation: ${(err as Error).message}` }); }
      }
      entry.agent = new ClaudeSession(cwd, emit, { sessionId: entry.nativeId!, resume, forkFrom, model, effort, permissionMode: entry.permissionMode, zoo });
      return;
    }
    // Codex, Grok and Gemini: continue the known conversation, or the newest one if it began in the terminal.
    const resume = entry.nativeId && entry.hadTurn ? entry.nativeId : entry.usedTerminal ? "latest" : undefined;
    // A copy is made once; after that it has its own id and resumes like any other.
    const fork = !entry.nativeId && entry.forkFrom ? entry.forkFrom : undefined;
    if (agent === "gemini") {
      entry.agent = new GeminiSession(cwd, emit, fork ?? resume, { model, effort, mode: entry.permissionMode, fork: Boolean(fork), zoo });
      return;
    }
    entry.agent = agent === "codex" ? new CodexSession(cwd, emit, fork ? undefined : resume, "codex", fork, zoo) : new GrokSession(cwd, emit, resume, { model, effort, zoo });
    if (agent === "codex" && (model || effort)) entry.agent.setModel?.(model, effort);
    if (entry.agent instanceof CodexSession && entry.codexAccessOverride) {
      entry.agent.setAccess(entry.codexAccessOverride);
      emit({ kind: "mode", mode: entry.codexAccessOverride });
    }
  }

  private setModel(entry: Entry, model?: string, effort?: string) {
    // Kept only once it's accepted: a refused choice must not come back at the next start.
    const keep = () => { if (model) entry.model = model; if (effort) entry.effort = effort; };
    if (entry.exited) { keep(); this.restart(entry); return; } // starting again applies the new choice
    // Codex and Gemini change model in place; the others restart on the same conversation.
    if (entry.agent?.setModel) { entry.agent.setModel(model, effort); keep(); return; }
    if (entry.running) throw new Error("Wait for the agent to finish, or stop it, before changing the model.");
    keep();
    entry.gen++;
    entry.agent?.close();
    const label = [model && `model ${model}`, effort && `${effort} effort`].filter(Boolean).join(" and ");
    this.sink.event(entry.info.id, { kind: "notice", text: `Switched to ${label}. The conversation continues where it left off.` });
    this.startGui(entry);
  }

  private terminalCommand(entry: Entry): [string, string[]] {
    const { agent, cwd } = entry.info;
    const id = entry.nativeId;
    const { model, effort } = entry;
    if (entry.info.cloud) return ["claude", ["--cloud", entry.info.cloud]];
    if (agent === "claude") {
      const mode = entry.permissionMode ? ["--permission-mode", entry.permissionMode] : [];
      const flags = [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), ...mode];
      const idArgs = claudeHasHistory(cwd, id!) ? ["--resume", id!]
        : entry.forkFrom && claudeHasHistory(cwd, entry.forkFrom) ? ["--resume", entry.forkFrom, "--fork-session", "--session-id", id!]
        : ["--session-id", id!];
      const zoo = this.together?.link(entry.info.id);
      return ["claude", [...idArgs, ...flags, ...(zoo ? claudeZooArgs(zoo) : [])]];
    }
    const known = id && entry.hadTurn;
    if (agent === "codex") {
      const flags = [...(model ? ["-m", model] : []), ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : [])];
      if (entry.codexAccessOverride) {
        const access = CODEX_ACCESS[entry.codexAccessOverride]!;
        const sandbox = entry.codexAccessOverride === "auto" ? "workspace-write" : entry.codexAccessOverride === "full" ? "danger-full-access" : "read-only";
        flags.push("--sandbox", sandbox, "--ask-for-approval", access.approvalPolicy);
        if (sandbox === "workspace-write") flags.push("-c", "sandbox_workspace_write.network_access=false", "-c", "sandbox_workspace_write.writable_roots=[]", "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=false", "-c", "sandbox_workspace_write.exclude_slash_tmp=false");
      }
      // --no-daemon: the terminal must own the conversation and release it on exit; the shared
      // background server would keep holding it and block the Chat view from resuming.
      return ["codex", known ? ["resume", "--no-daemon", ...flags, id] : ["--no-daemon", ...flags]];
    }
    if (agent === "gemini") {
      // Its command line names a model together with its thinking level.
      const levels = entry.models?.find((m) => m.id === model)?.efforts ?? [];
      const slug = model && effort && levels.includes(effort) ? `${model}-${effort}` : model;
      const flags = [
        ...(slug ? ["--model", slug] : []),
        ...(entry.permissionMode === "full" ? ["--dangerously-skip-permissions"] : entry.permissionMode && entry.permissionMode !== "default" ? ["--mode", entry.permissionMode] : []),
      ];
      return [AGY, known ? [...flags, "--conversation", id] : flags];
    }
    const flags = [...(model ? ["-m", model] : []), ...(effort ? ["--reasoning-effort", effort] : [])];
    return ["grok", known ? [...flags, "--resume", id] : flags];
  }

  /** Types a command into the agent's terminal interface once it has drawn its first screen. */
  private typeWhenReady(entry: Entry, text: string) {
    const gen = entry.gen;
    let sent = false;
    // Type the text, then press Enter separately: sent together, terminal interfaces read them as a
    // paste and Codex, for one, turns the Enter into a new line instead of submitting.
    const body = text.replace(/\r$/, "");
    const send = () => {
      if (sent || gen !== entry.gen) return;
      sent = true;
      entry.term?.write(body);
      if (body !== text) setTimeout(() => { if (gen === entry.gen) entry.term?.write("\r"); }, 250);
    };
    entry.pendingType = () => setTimeout(send, 1200);
    setTimeout(send, 6000); // fallback if the interface stays quiet
  }

  async openCodexVoice(id: string) {
    const entry = this.sessions.get(id);
    const agent = entry?.agent;
    if (!entry || !(agent instanceof CodexSession) || entry.view !== "gui") throw new Error("Open a Codex Chat session to start live voice.");
    if (entry.running) throw new Error("Wait for Codex to finish, or stop it, to talk.");
    const threadId = await agent.prepareVoiceThread();
    if (this.sessions.get(id) !== entry || entry.agent !== agent || entry.running) throw new Error("The Codex session changed. Try opening live voice again.");
    entry.nativeId = threadId;
    entry.hadTurn = true;
    this.setView(id, "terminal");
  }

  /** Whether switching now would cut the agent off. */
  private busy(entry: Entry) {
    return entry.view === "gui" ? entry.running && !entry.exited : Boolean(entry.term) && terminalBusy(entry.info.agent, entry.term!.pid, entry.termActive ?? 0);
  }

  private stopWaiting(entry: Entry) {
    if (!entry.pendingView) return;
    clearTimeout(entry.pendingView.timer);
    entry.pendingView = undefined;
    this.sink.event(entry.info.id, { kind: "view.pending", view: null });
  }

  /**
   * What the Chat and Terminal buttons do. Only one of the two can hold a conversation, so while the
   * agent works the switch waits until it's done, instead of stopping it. `now` doesn't wait; asking
   * for the view that's already showing calls a waiting switch off.
   */
  switchView(id: string, view: View, cols = 100, rows = 30, typeOnOpen?: string, now = false) {
    const entry = this.sessions.get(id);
    if (!entry) throw new Error("That session has ended. Start a new one.");
    const waiting = entry.pendingView;
    if (now && waiting?.view === view) typeOnOpen ??= waiting.typeOnOpen;
    if (entry.view === view) { this.stopWaiting(entry); return; }
    this.checkView(entry, view);
    if (now || !this.busy(entry)) { this.setView(id, view, cols, rows, typeOnOpen); return; }
    clearTimeout(waiting?.timer);
    const next: NonNullable<Entry["pendingView"]> = { view, cols, rows, typeOnOpen };
    entry.pendingView = next;
    this.sink.event(id, { kind: "view.pending", view });
    let quiet = 0;
    const look = () => {
      if (this.sessions.get(id) !== entry || entry.pendingView !== next) return;
      // Quiet twice in a row: a queued message may start the next turn right after this one.
      quiet = this.busy(entry) ? 0 : quiet + 1;
      if (quiet < 2) { next.timer = setTimeout(look, 500); return; }
      try { this.setView(id, view, cols, rows, typeOnOpen); }
      catch (err) { this.stopWaiting(entry); this.sink.event(id, { kind: "error", message: (err as Error).message }); }
    };
    next.timer = setTimeout(look, 500);
  }

  private checkView(entry: Entry, view: View) {
    if (entry.info.cloud && view === "gui") throw new Error("Cloud sessions open in the Terminal view only.");
    if (process.env.AGENTS_GUI_REPLAY) throw new Error("The Terminal view isn't available while replaying a recording.");
    // Checked before leaving Chat: the terminal would only flash open and close again.
    const problem = view === "terminal" && folderProblem(entry.info.cwd);
    if (problem) throw new Error(problem);
  }

  /** Switches at once. */
  setView(id: string, view: View, cols = 100, rows = 30, typeOnOpen?: string) {
    const entry = this.sessions.get(id);
    if (!entry) throw new Error("That session has ended. Start a new one.");
    if (entry.view === view) return;
    this.checkView(entry, view);
    this.stopWaiting(entry);
    entry.gen++;
    clearTimeout(entry.stopTimer);
    entry.stopTimer = undefined;
    entry.view = view;
    this.sink.event(id, { kind: "view", view });

    if (view === "terminal") {
      entry.agent?.close();
      entry.agent = undefined;
      entry.usedTerminal = true;
      const [cmd, args] = this.terminalCommand(entry);
      const gen = entry.gen;
      entry.term = new TerminalSession(cmd, args, entry.info.cwd, {
        data: (chunk) => {
          if (gen !== entry.gen) return;
          this.sink.termData(id, chunk);
          entry.termActive = Date.now();
          const typeNow = entry.pendingType;
          entry.pendingType = undefined;
          typeNow?.();
        },
        // When the agent's terminal UI quits, come back to the graphical view.
        exit: (code) => {
          if (gen !== entry.gen) return;
          if (entry.info.cloud) { entry.term = undefined; this.sink.event(id, { kind: "exited", code }); return; }
          this.setView(id, "gui");
        },
      }, cols, rows);
      if (typeOnOpen) this.typeWhenReady(entry, typeOnOpen);
    } else {
      entry.term?.close();
      entry.term = undefined;
      // The mode chosen in Claude's own interface carries on in Chat.
      if (entry.info.agent === "claude") {
        try { entry.permissionMode = claudeLastMode(readFileSync(claudeFile(entry.info.cwd, entry.nativeId!), "utf8")) ?? entry.permissionMode; } catch { /* nothing saved yet */ }
      }
      this.startGui(entry);
    }
  }

  termInput(id: string, data: string) { (this.sessions.get(id)?.term ?? this.utilities.get(id))?.write(data); }
  termResize(id: string, cols: number, rows: number) { (this.sessions.get(id)?.term ?? this.utilities.get(id))?.resize(cols, rows); }

  /** Small terminals for one-off commands (signing in or out), not tied to a conversation. */
  private utilities = new Map<string, TerminalSession>();
  runUtility(cmd: string, args: string[], cols = 90, rows = 20, cwd = homedir()): string {
    const id = `util-${randomUUID()}`;
    this.utilities.set(id, new TerminalSession(cmd, args, cwd, {
      data: (chunk) => this.sink.termData(id, chunk),
      exit: (code) => { this.utilities.delete(id); this.sink.event(id, { kind: "exited", code }); },
    }, cols, rows));
    return id;
  }
  closeUtility(id: string) { this.utilities.get(id)?.close(); this.utilities.delete(id); }

  /** Everything said so far, from Claude's saved copy: its own terminal only reprints the latest part of a long chat. */
  saved(id: string): AgentEvent[] {
    const s = this.sessions.get(id);
    if (!s || s.info.agent !== "claude" || s.info.cloud || !s.nativeId) throw new Error("There's no saved copy of this chat to read yet.");
    try { return claudeHistory(readFileSync(claudeFile(s.info.cwd, s.nativeId), "utf8")); }
    catch { throw new Error("There's no saved copy of this chat to read yet."); }
  }

  /** A session's folder (for the Files pane); undefined for cloud sessions, which have none here. */
  folderOf(sessionId: string): string | undefined {
    const s = this.sessions.get(sessionId);
    return s && !s.info.cloud ? s.info.cwd : undefined;
  }

  /** Shells beside a conversation (the Terminal pane), started in its folder; they close with it. */
  private shells = new Map<string, Set<string>>();
  openShell(sessionId: string, cols?: number, rows?: number): string {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error("That session has ended. Start a new one.");
    const win = process.platform === "win32";
    const shell = win ? (process.env.COMSPEC || "powershell.exe") : (process.env.SHELL || "/bin/bash");
    const id = this.runUtility(shell, win ? [] : ["-l"], cols, rows, s.info.cloud ? homedir() : s.info.cwd);
    const set = this.shells.get(sessionId) ?? new Set<string>();
    set.add(id);
    this.shells.set(sessionId, set);
    return id;
  }
  closeShell(id: string) {
    this.closeUtility(id);
    for (const set of this.shells.values()) set.delete(id);
  }

  command(id: string, cmd: SessionCommand) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("That session has ended. Start a new one.");
    if (!s.agent) throw new Error("This session is in the Terminal view. Switch back to send from here.");
    if (s.exited && (cmd.kind === "send" || cmd.kind === "slash")) this.restart(s);
    if (cmd.kind === "send") s.agent.send(cmd.text, checkImages(cmd.images));
    else if (cmd.kind === "permission") s.agent.respond(cmd.id, cmd.decision);
    else if (cmd.kind === "interrupt") this.interrupt(s);
    else if (cmd.kind === "slash") s.agent.slash(cmd.name, cmd.args);
    else if (cmd.kind === "setModel") this.setModel(s, cmd.model, cmd.effort);
  }

  /** A panel's request to the agent (Claude's control protocol); only known, safe requests pass. */
  async query(id: string, subtype: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    const s = this.sessions.get(id);
    if (!s) throw new Error("That session has ended. Start a new one.");
    if (!AGENT_QUERIES[s.info.agent].includes(subtype)) throw new Error(`Unknown request: ${subtype}`);
    if (!s.agent) throw new Error("This session is in the Terminal view. Switch back to Chat to use this panel.");
    if (!s.agent.query) throw new Error("This agent doesn't offer that panel.");
    const gen = s.gen;
    const result = await s.agent.query(subtype, payload);
    if (subtype === "set_permission_mode" && gen === s.gen) {
      const mode = String((result as { mode?: string })?.mode ?? payload.mode);
      s.permissionMode = mode;
      this.together?.userMode?.(id, mode);
      if (s.info.agent === "codex") s.codexAccessOverride = mode;
      this.sink.event(id, { kind: "mode", mode });
      this.modeChanged(s, mode);
    }
    return result;
  }

  /** Asks any open Chat-view Claude session (used to refresh plan limits without starting a new one). */
  claudeQuery(subtype: string): Promise<unknown> | undefined {
    for (const s of this.sessions.values()) if (s.info.agent === "claude" && s.agent?.query) return s.agent.query(subtype);
    return undefined;
  }

  close(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    s.gen++;
    clearTimeout(s.stopTimer);
    clearTimeout(s.pendingView?.timer);
    s.agent?.close();
    s.term?.close();
    for (const shell of this.shells.get(id) ?? []) this.closeUtility(shell);
    this.shells.delete(id);
    this.sessions.delete(id);
    this.together?.onClose(id);
  }

  /** What the "agents together" features need to know about a session. */
  state(id: string) {
    const s = this.sessions.get(id);
    return s && { info: s.info, view: s.view, running: s.running, exited: s.exited, nativeId: s.nativeId, model: s.model, effort: s.effort, permissionMode: s.codexAccessOverride ?? s.permissionMode };
  }

  closeAll() {
    for (const id of [...this.sessions.keys()]) this.close(id);
    for (const id of [...this.utilities.keys()]) this.closeUtility(id);
  }
}
