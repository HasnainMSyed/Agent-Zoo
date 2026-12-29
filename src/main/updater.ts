// Updates: installed copies look for a new release on GitHub at launch and every few hours, and
// download it in the background. The page then offers it; installing waits until no agent is in
// the middle of a turn (the page decides that), restarts the app, and the sessions that were open
// start again. The .deb asks for the computer's password to install; the AppImage doesn't.
// macOS only lets apps signed with a paid certificate replace themselves, so there the page offers
// the new version's download instead ("manual").

import { appendFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { app, type BrowserWindow } from "electron";
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;
const EVERY = 4 * 60 * 60_000;

export interface UpdateState { status: "idle" | "downloading" | "ready" | "manual" | "error"; version?: string; percent?: number; error?: string }

let state: UpdateState = { status: "idle" };
let enabled = false;
const manual = process.platform === "darwin";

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
  autoUpdater.autoDownload = !manual;
  autoUpdater.autoInstallOnAppQuit = false; // only when you choose to update
  askOnce(autoUpdater);
  autoUpdater.logger = { info: log, warn: log, error: log };
  const send = (next: UpdateState) => { state = next; win()?.webContents.send("update:state", state); };
  autoUpdater.on("update-available", (i) => send(manual ? { status: "manual", version: i.version } : { status: "downloading", version: i.version, percent: 0 }));
  autoUpdater.on("download-progress", (p) => send({ ...state, status: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => send({ status: "ready", version: i.version }));
  // Being offline, or no release yet, isn't worth a message: just try again later.
  autoUpdater.on("error", (e) => { if (state.status === "downloading") send({ status: "error", version: state.version, error: e.message }); });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 15_000);
  setInterval(check, EVERY).unref();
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
  await new Promise((r) => setImmediate(r)); // let the page draw first: asking for the password holds everything up
  let failed: Error | undefined;
  const onError = (e: Error) => { failed = e; };
  autoUpdater.on("error", onError);
  try { autoUpdater.quitAndInstall(false, true); } finally { autoUpdater.removeListener("error", onError); }
  if (failed) { log(failed); throw new Error(installProblem(failed.message)); }
}
