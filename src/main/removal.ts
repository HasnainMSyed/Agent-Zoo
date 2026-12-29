// "Remove Agent Zoo": takes the app and everything it saved off this computer. The agents' own
// programs, sign-ins and conversations are theirs and stay. The program goes first (that can be
// refused, and then nothing is touched); the folders go once the app has quit.

import { app, shell } from "electron";
import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { agentEnv } from "./env";
import { dataPaths, installKind, safeToDelete, type InstallKind } from "./removal-paths";
import { isDirty } from "./together/worktrees";

const kind = () => installKind(process.platform, app.isPackaged, process.execPath, process.env);
const paths = () => dataPaths(process.platform, app.getPath("userData"), homedir(), process.env);

/** What the button would remove, for the page. */
export function removalInfo(): { kind: InstallKind; data: string[] } {
  return { kind: kind(), data: paths().filter((p) => existsSync(p)) };
}

/** Helpers' separate copies of the code live in the app's folder; unsaved work in one must not vanish. */
async function unsavedCopies(): Promise<string[]> {
  const root = join(app.getPath("userData"), "together", "copies");
  let names: string[];
  try { names = readdirSync(root); } catch { return []; }
  const bad: string[] = [];
  for (const n of names) if (await isDirty(join(root, n)).catch(() => true)) bad.push(join(root, n));
  return bad;
}

const run = (cmd: string, args: string[]) => new Promise<void>((done, fail) => {
  execFile(cmd, args, { env: agentEnv(), maxBuffer: 8 << 20 }, (err, _out, stderr) => {
    if (!err) return done();
    const code = (err as { code?: unknown }).code;
    if (code === 126 || code === 127) return fail(new Error("Nothing was removed: the password was cancelled or not accepted."));
    if (code === "ENOENT") return fail(new Error("Nothing was removed. Run this in a terminal instead: sudo apt purge agent-zoo"));
    fail(new Error(`Nothing was removed. ${String(stderr).trim().split("\n").pop() || err.message}`));
  });
});

async function removeProgram(how: InstallKind) {
  if (how === "deb") {
    const purge = ["apt-get", "purge", "-y", "agent-zoo"];
    // Test machines have nobody to type a password.
    if (process.env.AGENTS_GUI_SCREENSHOT) await run("sudo", ["-n", ...purge]);
    else await run("pkexec", purge);
  } else if (how === "appimage") rmSync(process.env.APPIMAGE!);
  else if (how === "mac") {
    const bundle = resolve(dirname(process.execPath), "..", "..");
    if (!bundle.endsWith(".app")) throw new Error("Nothing was removed. Drag Agent Zoo from Applications to the Trash instead.");
    await shell.trashItem(bundle).catch(() => { throw new Error("Nothing was removed. Drag Agent Zoo from Applications to the Trash instead."); });
  }
  // Windows: a running program can't be removed, so its uninstaller runs after quitting (below).
}

// $1 is the app's process; the rest are the paths to delete once it's gone.
const UNIX = 'n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.2; n=$((n+1)); done; sleep 1; shift; rm -rf -- "$@"';

/** A small script that outlives the app, waits for it to quit and deletes what's left. */
function cleanUpAfterQuit(how: InstallKind, list: string[]) {
  const opts = { detached: true, stdio: "ignore" as const, windowsHide: true, cwd: homedir() };
  if (how !== "windows") { spawn("/bin/sh", ["-c", UNIX, "agent-zoo-cleanup", String(process.pid), ...list], opts).unref(); return; }
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const uninstaller = join(dirname(process.execPath), "Uninstall Agent Zoo.exe");
  const script = `Wait-Process -Id ${process.pid} -Timeout 30 -ErrorAction SilentlyContinue; Start-Sleep 1
Start-Process -FilePath ${q(uninstaller)} -ArgumentList '/S' -Wait
foreach ($p in @(${list.map(q).join(",")})) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue }`;
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], opts).unref();
}

export async function removeApp(): Promise<void> {
  const how = kind();
  if (how === "dev") throw new Error("This is a development copy, so there's nothing installed to remove. Delete its folder instead.");
  const list = paths();
  if (!list.every(safeToDelete)) throw new Error("Nothing was removed: the app's folder isn't where it should be.");
  const unsaved = await unsavedCopies();
  if (unsaved.length) throw new Error(`Nothing was removed. A helper's separate copy of your code still has uncommitted work: ${unsaved.join(", ")}. Merge or commit it first.`);
  await removeProgram(how);
  cleanUpAfterQuit(how, list);
  setTimeout(() => app.quit(), 1500);
}
