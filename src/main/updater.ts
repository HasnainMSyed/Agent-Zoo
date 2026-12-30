// Updates: installed copies look for a new release on GitHub at launch, every quarter of an hour
// and when you come back to the window, and download it in the background. The page then offers it; installing waits until no agent is in
// the middle of a turn (the page decides that), restarts the app, and the sessions that were open
// start again. The .deb asks for the computer's password to install; the AppImage doesn't.
// macOS only lets apps signed with a paid certificate replace themselves, so there the page offers
// the new version's download instead ("manual").

import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow } from "electron";
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;
const MINUTE = 60_000, EVERY = 15 * MINUTE;
/** After a failed look (offline, or GitHub is slow), and the shortest wait when the window is opened. */
const AGAIN = 2 * MINUTE;

export interface UpdateState { status: "idle" | "downloading" | "ready" | "manual" | "error"; version?: string; percent?: number; error?: string }

let state: UpdateState = { status: "idle" };
let enabled = false;
const manual = process.platform === "darwin";

/**
 * Decides when to look. It's asked every minute and goes by the clock on the wall, because a long timer
 * stands still while the computer sleeps.
 */
export function lookout(look: () => Promise<unknown>, now = Date.now) {
  let last = -Infinity, wait = 0, busy = false;
  return async (cameBack = false) => {
    if (busy || now() - last < (cameBack ? Math.min(wait, AGAIN) : wait)) return;
    busy = true;
    try { await look(); wait = EVERY; } catch { wait = AGAIN; } finally { last = now(); busy = false; }
  };
}

export function startUpdates(win: () => BrowserWindow | null) {
  // Only installed copies update themselves (AGENTS_GUI_UPDATE_URL points a test build at a local server).
  const testFeed = process.env.AGENTS_GUI_UPDATE_URL;
  // AGENTS_GUI_FAKE_UPDATE=version (screenshot runs only): pretend that version is downloaded, to test the prompt.
  // "manual:version" shows the macOS one.
  const fake = process.env.AGENTS_GUI_SCREENSHOT && process.env.AGENTS_GUI_FAKE_UPDATE;
  if (fake) { state = { status: fake.startsWith("manual:") ? "manual" : "ready", version: fake.replace(/^manual:/, "") }; return; }
  if (!app.isPackaged && !testFeed) return;
  enabled = true;
  if (testFeed) autoUpdater.setFeedURL({ provider: "generic", url: testFeed });
  autoUpdater.autoDownload = false; // started below, so looking again doesn't fetch a version that's already here
  autoUpdater.autoInstallOnAppQuit = false; // only when you choose to update
  askOnce(autoUpdater);
  if (process.platform === "linux") {
    const adapter = (autoUpdater as unknown as { app?: { relaunch: () => void } }).app;
    if (adapter) adapter.relaunch = () => reopenAfter(process.pid, [process.execPath, ...process.argv.slice(1)]);
  }
  autoUpdater.logger = { info: log, warn: log, error: log };
  const send = (next: UpdateState) => { state = next; win()?.webContents.send("update:state", state); };
  autoUpdater.on("update-available", (i) => {
    if (i.version === state.version && state.status !== "error") return;
    send(manual ? { status: "manual", version: i.version } : { status: "downloading", version: i.version, percent: 0 });
    if (!manual) autoUpdater.downloadUpdate().catch(() => {}); // "error" below tells the page
  });
  autoUpdater.on("download-progress", (p) => send({ ...state, status: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => send({ status: "ready", version: i.version }));
  // Being offline, or no release yet, isn't worth a message: just try again later.
  autoUpdater.on("error", (e) => { if (state.status === "downloading") send({ status: "error", version: state.version, error: e.message }); });
  const look = lookout(async () => { if (state.status !== "downloading") await autoUpdater.checkForUpdates(); });
  setTimeout(() => {
    void look();
    setInterval(() => void look(), MINUTE).unref();
    app.on("browser-window-focus", () => void look(true));
  }, 15_000);
}

export const updateState = () => state;

/** Settings → About → Check for updates: says what it found, in words for the page. */
export async function checkForUpdates(): Promise<string> {
  if (state.status === "ready") return `Version ${state.version} is ready to install.`;
  if (state.status === "downloading") return `Version ${state.version} is downloading.`;
  if (!enabled) return "This copy doesn't update itself (it isn't an installed copy).";
  try {
    const r = await autoUpdater.checkForUpdates();
    const v = r?.updateInfo.version;
    return v && v !== app.getVersion() ? `Version ${v} found. ${manual ? "Use the Update button to get it." : "It's downloading now."}` : "You have the latest version.";
  } catch { return "Couldn't reach GitHub. Try again when you're online."; }
}

/** What the updater did, in update.log beside the settings: a failed install is otherwise hard to explain later. */
function log(message?: unknown) {
  try {
    const file = join(app.getPath("userData"), "update.log");
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 200_000) rmSync(file);
    appendFileSync(file, `${new Date().toISOString()} ${message instanceof Error ? message.stack : String(message)}\n`);
  } catch { /* the log is a nicety */ }
}

/** The .deb installer answers a closed password window by asking again, for a repair that isn't needed. One "no" is enough. */
export function askOnce(updater: object) {
  const u = updater as { runCommandWithSudoIfNeeded?: (cmd: string[]) => string };
  const run = u.runCommandWithSudoIfNeeded;
  if (!run) return; // not a .deb
  let refused: unknown;
  u.runCommandWithSudoIfNeeded = (cmd) => {
    if (refused && cmd[0] === "apt-get") { const e = refused; refused = undefined; throw e; }
    refused = undefined;
    try { return run.call(updater, cmd); }
    catch (e) { if (/ code 12[67]\b/.test(String(e))) refused = e; throw e; }
  };
}

/** Linux: true when neither this copy nor anything it starts can get admin rights, not even with the password. */
export function locked(status = () => readFileSync("/proc/self/status", "utf8")): boolean {
  if (process.platform !== "linux") return false;
  try { return /^NoNewPrivs:\s*1/m.test(status()); } catch { return false; }
}

/**
 * Linux: starts the app again once this copy (`pid`) has ended. Electron's own app.relaunch() marks the new copy
 * "no new privileges" for good, so its next update could never ask for the password, and sudo failed in its terminals.
 */
export function reopenAfter(pid: number, command: string[]) {
  // Files and ports this copy has open would otherwise pass to the new one, which then can't use them itself.
  const close = 'for f in /proc/self/fd/*; do f=${f##*/}; [ "$f" -gt 2 ] && eval "exec $f>&-"; done 2>/dev/null';
  const wait = 'pid=$1; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 300 ]; do sleep 0.2; n=$((n+1)); done; exec "$@"';
  // bash, because plain sh can't close files numbered above 9. The .deb install needs bash as well.
  spawn("/bin/bash", ["-c", `${close}; ${wait}`, "bash", String(pid), ...command], { detached: true, stdio: "ignore" }).unref();
}

/** Why an install didn't start, in plain words. */
export function installProblem(message: string): string {
  // pkexec: 126 = the password window was closed, 127 = not allowed or no password window could be shown.
  if (/pkexec.* code 126/.test(message)) return "The update wasn't installed, because the password window was closed. Try again when you're ready.";
  if (/(pkexec|sudo).* code \d+/.test(message)) return "The update couldn't be installed: your computer didn't accept the password request, or another program is installing something. Try again in a minute.";
  return `The update couldn't be installed: ${message}`;
}

/** Restarts into the downloaded version. Rejects, with the reason, when the installer didn't start. */
export async function installUpdate(): Promise<void> {
  if (state.status !== "ready") throw new Error("No update is ready.");
  if (process.env.AGENTS_GUI_FAKE_UPDATE) return; // test runs stop here
  // Only the .deb needs the password. Copies restarted by 0.5.1 or older can't ask for it (see reopenAfter).
  if ("runCommandWithSudoIfNeeded" in autoUpdater && locked()) throw new Error("Agent Zoo can't ask for your password since its last update. Quit it, open it again, then click Update.");
  await new Promise((r) => setImmediate(r)); // let the page draw first: asking for the password holds everything up
  let failed: Error | undefined;
  const onError = (e: Error) => { failed = e; };
  autoUpdater.on("error", onError);
  try { autoUpdater.quitAndInstall(false, true); } finally { autoUpdater.removeListener("error", onError); }
  if (failed) { log(failed); throw new Error(installProblem(failed.message)); }
}
