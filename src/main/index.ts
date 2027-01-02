/// <reference types="electron-vite/node" />
import { app, BrowserWindow, clipboard, dialog, ipcMain, session, systemPreferences } from "electron";
import { problemLog } from "./problem-log";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { AgentEvent, AgentId, SessionCommand } from "@shared/events";
import { createZoo } from "./together";
import { SessionManager } from "./session-manager";
import { UsageStore } from "./usage-store";
import { codexLimitsNow, pastSessions, watchClaudeSessions } from "./history-index";
import { claudeUsageOnce } from "./adapters/claude";
import { claudeUsageLimits } from "./adapters/claude-mapper";
import { accounts, ACCOUNT_COMMANDS } from "./accounts";
import { grokUsage } from "./grok-usage";
import { geminiUsage } from "./adapters/gemini";
import { MascotStore } from "./mascots";
import { userInfo } from "node:os";
import { endPtys, ptysRunning } from "./terminal";
import { loadShellPath } from "./env";
import { takeOverClaude } from "./live-sessions";
import { githubReport, githubStar, githubUser } from "./github";
import { removalInfo, removeApp } from "./removal";
import { installUpdate, startUpdates, updateState, checkForUpdates } from "./updater";
import { copiedFiles, createEntry, fetchRemoteMedia, fileStat, importInto, inside, listDir, moveEntry, readFileFor, readMediaFor, renameEntry, verifyPdfForOpen, writeFileFor } from "./files";
import { geminiBrainDir, readArtifactFor } from "./artifacts";
import { localServers } from "./local-servers";
import { guardBrowserPage, PARTITION as BROWSER_PARTITION, setUpBrowserSession } from "./browser-pane";
import { AgentPages } from "./agent-page";
import { VoiceModelStore } from "./voice-model";
import type { MicAccessStatus } from "@shared/voice";
import logoPath from "../renderer/src/assets/agent-zoo-logo.png?asset";

// Screenshot runs get a throwaway profile, so test clicks never change the real app's saved layout.
// AGENTS_GUI_TEST_PROFILE=name keeps one between runs (to test what survives a restart).
// AGENTS_GUI_REAL_PROFILE is for clean test machines, to check that removing the app removes its real folder.
if (process.env.AGENTS_GUI_SCREENSHOT && !process.env.AGENTS_GUI_REAL_PROFILE) app.setPath("userData", join(app.getPath("temp"), `agent-zoo-test-${process.env.AGENTS_GUI_TEST_PROFILE || process.pid}`));
// Development runs keep their own settings, apart from the installed app's (so the two never mix).
else if (!app.isPackaged) app.setPath("userData", join(app.getPath("appData"), "agent-zoo-dev"));

// One copy of the app at a time: starting it again brings the open window forward instead of
// running a second copy against the same settings and sessions.
if (!process.env.AGENTS_GUI_SCREENSHOT && !app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

let win: BrowserWindow | null = null;
let usage: UsageStore | undefined; // created once the app is ready (it needs the data folder)
let mascots: MascotStore | undefined;
let voiceModel: VoiceModelStore | undefined;
const manager = new SessionManager({
  event: (sessionId, event) => { win?.webContents.send("session:event", sessionId, event); zoo.onEvent(sessionId, event); },
  termData: (sessionId, chunk) => win?.webContents.send("term:data", sessionId, chunk),
  limits: (patch) => usage?.update(patch),
});

// Agents working together: mail, helpers and the rest (docs/TOGETHER.md).
const agentPages = new AgentPages(); // the browser as agents use it (together/browser.ts)
app.on("child-process-gone", (_e, d) => { if (d.reason !== "clean-exit") problemLog(join(app.getPath("userData"), "logs", "problems.log"))(`${d.type} process ended: ${d.reason} (${d.exitCode})`); });
const zoo = createZoo(join(app.getPath("userData"), "together"), manager, (name, payload) => win?.webContents.send("zoo:event", name, payload), agentPages);
manager.together = zoo;
zoo.usage = () => usage?.all() ?? {};
ipcMain.handle("zoo:call", (_e, name: string, input: unknown) => zoo.onCall(name, input));

/** A Claude API endpoint other than Anthropic's (e.g. a proxy) is worth showing next to billing. */
function claudeEndpoint(): string | undefined {
  const url = process.env.ANTHROPIC_BASE_URL;
  if (!url) return undefined;
  try { return new URL(url).host; } catch { return url; }
}

function createWindow() {
  // Screenshot runs render off-screen, so test windows never appear on (or take clicks from) the desktop.
  const offscreen = Boolean(process.env.AGENTS_GUI_SCREENSHOT);
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 760, minHeight: 520, show: !offscreen,
    title: "Agent Zoo", icon: logoPath, backgroundColor: "#191919", autoHideMenuBar: true,
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, offscreen, webviewTag: true,
      enableBlinkFeatures: "SharedArrayBuffer" },
  });
  // Links in agent output open in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) import("electron").then(({ shell }) => shell.openExternal(url));
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // The Browser pane's <webview>: web pages only, with no preload, no Node, sandboxed, and their
  // own cookie storage (see browser-pane.ts). An agent's page gets that agent's own storage and
  // stricter rules (agent-page.ts); it only opens while that agent has the browser.
  win.webContents.on("will-attach-webview", (e, prefs, params) => {
    delete (prefs as { preload?: string }).preload;
    prefs.nodeIntegration = false; prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true; prefs.sandbox = true; prefs.webSecurity = true;
    if (agentPages.expects(params.partition)) { if (params.src !== "about:blank") e.preventDefault(); else agentPages.preferences(prefs); return; }
    if (!/^(https?:|about:blank)/.test(params.src ?? "") || params.partition !== BROWSER_PARTITION) e.preventDefault();
  });
  win.webContents.on("did-attach-webview", (_e, contents) => { if (!agentPages.attached(contents)) guardBrowserPage(contents); });
  const note = problemLog(join(app.getPath("userData"), "logs", "problems.log"));
  win.on("unresponsive", () => note("window stopped responding"));
  win.on("responsive", () => note("window works again"));
  win.webContents.on("render-process-gone", (_e, d) => note(`window crashed: ${d.reason} (${d.exitCode})`));
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  win.on("closed", () => { win = null; });

  // AGENTS_GUI_SCREENSHOT=out.png [AGENTS_GUI_SCREENSHOT_DELAY=ms]: capture the window, then quit.
  const shot = process.env.AGENTS_GUI_SCREENSHOT;
  if (shot) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        // AGENTS_GUI_SCREENSHOT_JS: optional script run in the page first (e.g. to type into the input box).
        const js = process.env.AGENTS_GUI_SCREENSHOT_JS;
        if (js) {
          const result = await win!.webContents.executeJavaScript(js).catch((e) => `error: ${e}`);
          // AGENTS_GUI_SCREENSHOT_OUT: where to save what the script returned (for layout checks).
          if (process.env.AGENTS_GUI_SCREENSHOT_OUT) writeFileSync(process.env.AGENTS_GUI_SCREENSHOT_OUT, JSON.stringify(result, null, 1));
          await new Promise((r) => setTimeout(r, 600));
        }
        const img = await win!.webContents.capturePage();
        writeFileSync(shot, img.toPNG());
        app.quit();
      }, Number(process.env.AGENTS_GUI_SCREENSHOT_DELAY ?? 8000));
    });
  }
}

ipcMain.handle("session:create", (_e, agent: AgentId, cwd: string, resumeId?: string, permissionMode?: string, cloud?: string, fork?: boolean) => manager.create(agent, cwd, resumeId, permissionMode, cloud, fork));
// Codex Cloud tasks: show a task's diff, or apply it to a local folder. Task ids are checked before use.
ipcMain.handle("cloud:run", (_e, action: "diff" | "apply", taskId: string, cwd?: string, cols?: number, rows?: number) => {
  if (!/^[\w-]{3,120}$/.test(taskId) || (action !== "diff" && action !== "apply")) throw new Error("Unknown cloud task.");
  // "diff" runs from a private folder (Codex Cloud writes a debug log where it runs); "apply" must run in the chosen folder.
  const where = action === "apply" && cwd ? cwd : join(app.getPath("temp"), "agent-zoo-codex-cloud");
  mkdirSync(where, { recursive: true });
  return manager.runUtility("codex", ["cloud", action, taskId], cols, rows, where);
});
ipcMain.handle("app:accounts", () => accounts());
ipcMain.handle("github:user", () => githubUser());
ipcMain.handle("github:star", () => githubStar());
ipcMain.handle("github:report", (_e, title: unknown, body: unknown) => githubReport(title, body));
// Mascot packs the user adds (see mascots.ts).
ipcMain.handle("mascots:list", () => mascots?.list() ?? []);
ipcMain.handle("mascots:remove", (_e, id: string) => mascots?.remove(id));
ipcMain.handle("mascots:newFolder", (_e, name: string) => mascots?.newFolder(name));
/** Gemini's plan limits, from Antigravity's own usage command. */
const readGemini = () => geminiUsage().then((r) => { if (r?.limits) usage?.update(r.limits); });
// Refresh buttons: re-read plan limits for one agent, or all. No messages are sent.
const readUsage = async (agent?: AgentId) => {
  const apply = (evs: AgentEvent[]) => evs.forEach((e) => { if (e.kind === "limits") usage?.update(e.limits); });
  const jobs: Promise<unknown>[] = [];
  if (!agent || agent === "claude") {
    jobs.push((manager.claudeQuery("get_usage") ?? claudeUsageOnce(app.getPath("home"))).then((r) => apply(claudeUsageLimits(r as Record<string, any>))).catch(() => {}));
  }
  if (!agent || agent === "codex") jobs.push(codexLimitsNow(apply).catch(() => {}));
  if (!agent || agent === "grok") jobs.push(grokUsage(app.getPath("userData")).then((l) => { if (l) usage?.update(l); }).catch(() => {}));
  if (!agent || agent === "gemini") jobs.push(readGemini());
  await Promise.all(jobs);
  return usage?.all() ?? {};
};
ipcMain.handle("usage:refresh", (_e, agent?: AgentId) => readUsage(agent));
// Screenshot runs never start an agent just to read its limits.
if (!process.env.AGENTS_GUI_SCREENSHOT) zoo.readUsage = readUsage;
ipcMain.handle("account:run", (_e, agent: AgentId, action: "login" | "logout", cols?: number, rows?: number) => {
  const cmd = ACCOUNT_COMMANDS[agent]?.[action];
  if (!cmd) throw new Error("Unknown account action.");
  return manager.runUtility(cmd[0]!, cmd.slice(1), cols, rows);
});
ipcMain.handle("account:close", (_e, id: string) => manager.closeUtility(id));
ipcMain.handle("shell:open", (_e, sessionId: string, cols?: number, rows?: number) => manager.openShell(sessionId, cols, rows));
ipcMain.handle("shell:close", (_e, id: string) => manager.closeShell(id));
// The Files pane: only inside an open session's own folder (files.ts refuses anything outside it).
const folderFor = (sessionId: string) => {
  const root = manager.folderOf(sessionId);
  if (!root) throw new Error("This session has no folder on this computer.");
  return root;
};
// Web servers listening on this computer (for the Browser pane's quick links).
ipcMain.handle("browser:servers", () => localServers());
ipcMain.handle("files:list", (_e, sessionId: string, rel: string) => listDir(folderFor(sessionId), rel));
ipcMain.handle("files:read", (_e, sessionId: string, rel: string) => readFileFor(folderFor(sessionId), rel));
ipcMain.handle("files:stat", (_e, sessionId: string, rel: string) => fileStat(folderFor(sessionId), rel));
ipcMain.handle("files:write", (_e, sessionId: string, rel: string, text: string, expectMtime?: number) => writeFileFor(folderFor(sessionId), rel, text, expectMtime));
ipcMain.handle("files:create", (_e, sessionId: string, dirRel: string, name: string, isDir: boolean) => createEntry(folderFor(sessionId), dirRel, name, isDir));
ipcMain.handle("files:rename", (_e, sessionId: string, rel: string, name: string) => renameEntry(folderFor(sessionId), rel, name));
ipcMain.handle("files:move", (_e, sessionId: string, rel: string, dirRel: string) => moveEntry(folderFor(sessionId), rel, dirRel));
ipcMain.handle("files:import", (_e, sessionId: string, dirRel: string, sources: unknown) => importInto(folderFor(sessionId), dirRel, sources));
// Ctrl+V of files from a Linux file manager that offers only its own format, which the page can't see.
ipcMain.handle("files:paste", async (_e, sessionId: string, dirRel: string) => {
  const root = folderFor(sessionId);
  if (process.platform !== "linux") return null;
  const type = 'electron application/osclipboard;format="x-special/gnome-copied-files"';
  const item = (await clipboard.read()).find((i) => i.types.includes(type));
  if (!item) return null;
  const paths = copiedFiles(await ((await item.getType(type)) as Blob).text());
  return paths.length ? importInto(root, dirRel, paths) : null;
});
ipcMain.handle("files:pick", async (_e, sessionId: string, dirRel: string, kind: "files" | "folder") => {
  if (kind !== "files" && kind !== "folder") throw new Error("Unknown picker kind.");
  const root = folderFor(sessionId);
  await inside(root, dirRel);
  const opts = kind === "folder"
    ? { properties: ["openDirectory" as const], title: "Add a folder" }
    : { properties: ["openFile" as const, "multiSelections" as const], title: "Add files" };
  const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
  if (r.canceled || !r.filePaths.length) return null;
  return importInto(root, dirRel, r.filePaths);
});
ipcMain.handle("files:reveal", async (_e, sessionId: string, rel: string) => {
  const { shell } = await import("electron");
  shell.showItemInFolder(await inside(folderFor(sessionId), rel));
});
ipcMain.handle("files:readMedia", (event, sessionId: string, ref: unknown) => {
  assertMainWindow(event);
  if (typeof ref !== "string") throw new Error("Bad file path.");
  return readMediaFor(folderFor(sessionId), ref);
});
ipcMain.handle("files:openPdf", async (event, sessionId: string, ref: unknown) => {
  assertMainWindow(event);
  if (typeof ref !== "string") throw new Error("Bad file path.");
  const target = await verifyPdfForOpen(folderFor(sessionId), ref);
  const { shell } = await import("electron");
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
});
ipcMain.handle("media:fetchRemote", (event, url: unknown) => {
  assertMainWindow(event);
  if (typeof url !== "string") return { ok: false as const, reason: "Invalid web address." };
  return fetchRemoteMedia(url);
});
ipcMain.handle("artifacts:read", (event, sessionId: unknown, filePath: unknown) => {
  assertMainWindow(event);
  if (typeof sessionId !== "string" || typeof filePath !== "string") {
    return { kind: "outside" as const, reason: "Invalid artifact request." };
  }
  const s = manager.state(sessionId);
  if (!s || s.info.agent !== "gemini") {
    return { kind: "outside" as const, reason: "Artifacts can only be opened for a Gemini session." };
  }
  const nativeId = s.nativeId ?? s.info.nativeId;
  const dir = nativeId ? geminiBrainDir(nativeId, app.getPath("home")) : null;
  if (!dir) return { kind: "not-found" as const, reason: "This session doesn't have an artifacts folder yet." };
  return readArtifactFor(dir, filePath);
});
// Claude Code's voice mode setting (~/.claude/settings.json); only these two fields are read.
ipcMain.handle("claude:voiceOn", () => {
  try {
    const cfg = JSON.parse(readFileSync(join(app.getPath("home"), ".claude", "settings.json"), "utf8"));
    return cfg?.voice?.enabled === true || cfg?.voiceEnabled === true;
  } catch { return false; }
});
ipcMain.handle("codex:voiceOpen", (_event, sessionId: string) => manager.openCodexVoice(sessionId));

// Local on-computer voice typing: model download, verification, removal, and read-only file access.
const VOICE_RUNTIME_FILES = new Set(["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]);
const assertMainWindow = (event: Electron.IpcMainInvokeEvent) => {
  if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("Voice typing is available in the app window.");
  }
};
ipcMain.handle("voice:status", (event) => {
  assertMainWindow(event);
  return voiceModel?.status() ?? { status: "not-installed", installedBytes: 0, totalBytes: 0, downloadedBytes: 0 };
});
ipcMain.handle("voice:download", (event) => {
  assertMainWindow(event);
  if (!voiceModel) throw new Error("Voice typing isn't ready yet.");
  return voiceModel.download();
});
ipcMain.handle("voice:cancel", (event) => {
  assertMainWindow(event);
  if (!voiceModel) throw new Error("Voice typing isn't ready yet.");
  return voiceModel.cancel();
});
ipcMain.handle("voice:remove", (event) => {
  assertMainWindow(event);
  if (!voiceModel) throw new Error("Voice typing isn't ready yet.");
  return voiceModel.remove();
});
ipcMain.handle("voice:readModelFile", (event, relPath: unknown) => {
  assertMainWindow(event);
  if (typeof relPath !== "string" || !voiceModel) throw new Error("Unknown speech model file.");
  return voiceModel.readFile(relPath);
});
ipcMain.handle("voice:readRuntimeFile", async (event, fileName: unknown) => {
  assertMainWindow(event);
  if (typeof fileName !== "string" || !VOICE_RUNTIME_FILES.has(fileName)) {
    throw new Error("Unknown speech runtime file.");
  }
  const builtPath = join(import.meta.dirname, "../renderer/ort", fileName);
  const devPath = join(app.getAppPath(), "node_modules/onnxruntime-web/dist", fileName);
  const target = existsSync(builtPath) ? builtPath : (!app.isPackaged && existsSync(devPath) ? devPath : null);
  if (!target) throw new Error(`Speech runtime file is missing: ${fileName}`);
  const buf = await readFile(target);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});
ipcMain.handle("voice:micAccess", async (event): Promise<MicAccessStatus> => {
  assertMainWindow(event);
  if (process.platform !== "darwin") return "granted";
  const current = systemPreferences.getMediaAccessStatus("microphone");
  if (current === "granted") return "granted";
  if (current === "restricted") return "restricted";
  if (current === "denied") return "denied";
  const ok = await systemPreferences.askForMediaAccess("microphone").catch(() => false);
  return ok ? "granted" : "denied";
});
// "Bring it here": close the copy of a Claude conversation running elsewhere once its turn is
// over, so the app can reopen it with everything it did. Progress goes to the page as it waits.
const takeovers = new Map<string, { cancelled: boolean }>();
ipcMain.handle("session:takeOver", async (_e, sessionId: string, now?: boolean) => {
  if (typeof sessionId !== "string" || !/^[\w-]{8,80}$/.test(sessionId)) throw new Error("Unknown session.");
  const job = { cancelled: false };
  const prev = takeovers.get(sessionId);
  if (prev) prev.cancelled = true;
  takeovers.set(sessionId, job);
  try {
    return await takeOverClaude(sessionId, { now, cancelled: () => job.cancelled, onWaiting: (status) => win?.webContents.send("takeover:waiting", sessionId, status) });
  } finally { if (takeovers.get(sessionId) === job) takeovers.delete(sessionId); }
});
ipcMain.handle("session:takeOverCancel", (_e, sessionId: string) => { const j = takeovers.get(sessionId); if (j) j.cancelled = true; });
ipcMain.handle("update:get", () => updateState());
ipcMain.handle("app:focus", () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
ipcMain.handle("update:install", () => installUpdate());
ipcMain.handle("update:check", () => checkForUpdates());
ipcMain.handle("usage:get", () => usage?.all() ?? {});
ipcMain.handle("sessions:past", (_e, fresh?: boolean) => pastSessions((patches) => patches.forEach((p) => usage?.update(p)), fresh));
ipcMain.handle("session:command", (_e, id: string, cmd: SessionCommand) => { manager.command(id, cmd); zoo.onUser(id, cmd); });
ipcMain.handle("session:query", (_e, id: string, subtype: string, payload?: Record<string, unknown>) => manager.query(id, subtype, payload));
ipcMain.handle("session:saved", (_e, id: string) => manager.saved(id));
ipcMain.handle("session:close", (_e, id: string) => manager.close(id));
ipcMain.handle("session:view", (_e, id: string, view: "gui" | "terminal", cols?: number, rows?: number, typeOnOpen?: string, now?: boolean) => manager.switchView(id, view, cols, rows, typeOnOpen, now));
ipcMain.on("term:input", (_e, id: string, data: string) => manager.termInput(id, data));
ipcMain.on("term:resize", (_e, id: string, cols: number, rows: number) => manager.termResize(id, cols, rows));
ipcMain.handle("dialog:pickFolder", async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory"], title: "Choose a project folder" });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
ipcMain.handle("app:removal", () => removalInfo());
ipcMain.handle("app:remove", () => removeApp());
ipcMain.handle("app:info", () => ({
  home: app.getPath("home"),
  user: (() => { try { return userInfo().username; } catch { return ""; } })(),
  version: app.getVersion(),
  cwd: process.env.AGENTS_GUI_CWD || process.cwd(),
  // Screenshot runs start themselves: a replay's agent comes from the fixture's name, or AGENTS_GUI_AUTOSTART names one.
  autoStart: process.env.AGENTS_GUI_SCREENSHOT
    ? (process.env.AGENTS_GUI_AUTOSTART as AgentId | undefined)
      ?? (process.env.AGENTS_GUI_REPLAY ? (["codex", "grok", "gemini", "claude"] as const).find((a) => process.env.AGENTS_GUI_REPLAY!.includes(a)) ?? "claude" : null)
    : null,
  autoView: process.env.AGENTS_GUI_SCREENSHOT && process.env.AGENTS_GUI_AUTOVIEW === "terminal" ? "terminal" : null,
  autoPrompt: process.env.AGENTS_GUI_SCREENSHOT ? process.env.AGENTS_GUI_AUTOPROMPT ?? null : null,
  autoType: process.env.AGENTS_GUI_SCREENSHOT ? process.env.AGENTS_GUI_AUTOTYPE ?? null : null,
}));

app.whenReady().then(async () => {
  // Installed copies start from the desktop menu, without a terminal's PATH (see env.ts).
  if (app.isPackaged) await loadShellPath();
  setUpBrowserSession();
  usage = new UsageStore((all) => { win?.webContents.send("usage:update", all); zoo.pump(); });
  // Main app session permissions: audio-only microphone (never camera), alerts, clipboard, fullscreen.
  const APP_PERMS = new Set(["local-fonts", "notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen"]);
  const rendererRoot = resolve(import.meta.dirname, "../renderer");
  const devUrl = process.env.ELECTRON_RENDERER_URL ? new URL(process.env.ELECTRON_RENDERER_URL) : null;
  const appCsp = devUrl
    ? `default-src 'none'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval' ${devUrl.origin}; style-src 'self' 'unsafe-inline' ${devUrl.origin}; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' blob: ${devUrl.origin} ws://${devUrl.host} wss://${devUrl.host}; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    : "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  // Keep the main renderer window isolated from direct remote network fetches and outside file:// paths.
  // Browser pane and agent webviews run in their own partitions and are unaffected.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (!win || details.webContentsId !== win.webContents.id) { callback({}); return; }
    const url = details.url;
    if (url.startsWith("file://")) {
      try {
        const target = resolve(fileURLToPath(url));
        const allowed = target === rendererRoot || target.startsWith(rendererRoot + sep);
        callback({ cancel: !allowed });
      } catch {
        callback({ cancel: true });
      }
      return;
    }
    if (/^(https?|wss?):\/\//i.test(url)) {
      if (devUrl) {
        try {
          if (new URL(url).host === devUrl.host) { callback({}); return; }
        } catch { /* fall through to cancel */ }
      }
      callback({ cancel: true });
      return;
    }
    callback({});
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (!win || details.webContentsId !== win.webContents.id) { callback({}); return; }
    const headers = { ...details.responseHeaders };
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "content-security-policy") delete headers[k];
    }
    headers["Content-Security-Policy"] = [appCsp];
    callback({ responseHeaders: headers });
  });
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (wc !== win?.webContents) { callback(false); return; }
    if (permission === "media") {
      const types = (details as { mediaTypes?: string[] }).mediaTypes;
      callback(!types || types.every((t) => t === "audio"));
      return;
    }
    callback(APP_PERMS.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => {
    if (wc !== win?.webContents) return false;
    if (permission === "media") {
      const type = (details as { mediaType?: string }).mediaType;
      return !type || type === "audio" || type === "unknown";
    }
    return APP_PERMS.has(permission);
  });
  mascots = new MascotStore(join(app.getPath("userData"), "mascots"));
  voiceModel = new VoiceModelStore(join(app.getPath("userData"), "voice", "models"), {
    onState: (state) => win?.webContents.send("voice:state", state),
  });
  // New or edited packs (including ones Claude draws in "Make a mascot") show up by themselves.
  let mascotTimer: NodeJS.Timeout | undefined;
  try {
    watch(mascots.dir, { recursive: true }, () => { clearTimeout(mascotTimer); mascotTimer = setTimeout(() => win?.webContents.send("mascots:changed"), 800); });
  } catch { /* watching isn't available */ }
  const endpoint = claudeEndpoint();
  if (endpoint) usage.update({ agent: "claude", endpoint });
  await zoo.start().catch((err) => console.error("Agent tools are off:", err));
  createWindow();
  if (!process.env.AGENTS_GUI_SCREENSHOT || process.env.AGENTS_GUI_UPDATE_URL || process.env.AGENTS_GUI_FAKE_UPDATE) startUpdates(() => win);
  // Sessions saved by Claude anywhere (including plain terminals) show up in the sidebar.
  watchClaudeSessions(() => win?.webContents.send("sessions:changed"));
  // Grok's plan limits are read from its own /usage screen: at launch, then every 15 minutes.
  // Screenshot runs skip this so tests never start Grok.
  if (!process.env.AGENTS_GUI_SCREENSHOT || process.env.AGENTS_GUI_GROK_USAGE) {
    const readGrok = () => grokUsage(app.getPath("userData")).then((l) => { if (l) usage?.update(l); }).catch(() => {});
    setTimeout(readGrok, 4000);
    setInterval(readGrok, 15 * 60_000).unref();
    setTimeout(readGemini, 5000);
    setInterval(readGemini, 15 * 60_000).unref();
  }
});
app.on("window-all-closed", () => { zoo.quit(); manager.closeAll(); app.quit(); });
let terminalsEnded = false;
app.on("before-quit", (e) => {
  if (terminalsEnded) return;
  zoo.quit(); manager.closeAll(); zoo.shutdown();
  if (process.platform !== "win32" || !ptysRunning()) return;
  // Windows: let the terminals end first, then quit (see endPtys).
  e.preventDefault();
  win?.hide();
  void endPtys().finally(() => { terminalsEnded = true; app.quit(); });
});
