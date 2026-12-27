// Installs the finished packages on this computer and starts each one off-screen (used by the
// Release workflow): the page must load, Codex must be found and started, and a terminal must open.
// Usage: node tools/smoke.mjs <folder with the packages>. It installs software; meant for clean test machines.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const dist = resolve(process.argv[2] ?? "dist");
const out = resolve("smoke");
mkdirSync(out, { recursive: true });
const file = (end) => {
  const name = readdirSync(dist).find((f) => f.endsWith(end));
  if (!name) throw new Error(`No ${end} in ${dist}`);
  return join(dist, name);
};
const run = (cmd, ...args) => { console.log("$", cmd, ...args); execFileSync(cmd, args, { stdio: "inherit" }); };

// Runs inside the app's page.
const check = `(async () => {
  const a = window.agents, info = await a.info(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const r = { version: info.version, page: document.body.innerText.length, codex: (await a.accounts()).codex };
  const term = {}, events = [];
  a.onTermData((id, d) => { term[id] = (term[id] ?? "") + d; });
  a.onEvent((id, e) => events.push(e));
  const s = await a.createSession("codex", info.home);
  const shell = await a.shellOpen(s.id);
  for (let i = 0; i < 40 && !term[shell]; i++) await wait(500);
  r.shell = (term[shell] ?? "").length;
  await wait(4000);
  r.errors = events.filter((e) => e.kind === "error" || e.kind === "exited");
  await a.setView(s.id, "terminal", 100, 30);
  for (let i = 0; i < 40 && !term[s.id]; i++) await wait(500);
  r.terminalView = (term[s.id] ?? "").length;
  return r;
})()`;

let failed = false;
function start(label, bin, before = []) {
  const shot = join(out, `${label}.png`), json = join(out, `${label}.json`);
  rmSync(json, { force: true });
  const [cmd, ...args] = [...before, bin];
  console.log(`Starting ${label}: ${bin}`);
  const p = spawnSync(cmd, args, { timeout: 180_000, encoding: "utf8", env: { ...process.env, AGENTS_GUI_SCREENSHOT: shot, AGENTS_GUI_SCREENSHOT_DELAY: "4000", AGENTS_GUI_SCREENSHOT_JS: check, AGENTS_GUI_SCREENSHOT_OUT: json } });
  const r = existsSync(json) ? JSON.parse(readFileSync(json, "utf8")) : undefined;
  console.log(JSON.stringify(r, null, 1));
  const ok = p.status === 0 && r?.page > 0 && r.codex?.installed && r.shell > 0 && r.terminalView > 0 && r.errors.length === 0 && existsSync(shot) && statSync(shot).size > 5000;
  console.log(ok ? `OK: ${label}` : `FAILED: ${label} (exit ${p.status}, signal ${p.signal})\n${p.error ?? ""}\n${String(p.stdout).slice(-3000)}\n${String(p.stderr).slice(-3000)}`);
  if (!ok) failed = true;
}

if (process.platform === "linux") {
  const appImage = file(".AppImage");
  chmodSync(appImage, 0o755);
  start("appimage", appImage, ["xvfb-run", "-a"]);
  run("sudo", "apt-get", "install", "-y", file(".deb"));
  start("deb", "agent-zoo", ["xvfb-run", "-a"]);
} else if (process.platform === "win32") {
  run(file(".exe"), "/S");
  // Several times: quitting with open terminals once crashed here, but only now and then.
  for (let i = 1; i <= 6; i++) start(`windows-${i}`, join(process.env.LOCALAPPDATA, "Programs", "agent-zoo", "AgentZoo.exe"));
} else {
  const mount = join(out, "mount"), app = join(homedir(), "Applications", "Agent Zoo.app");
  run("hdiutil", "attach", file(".dmg"), "-nobrowse", "-mountpoint", mount);
  mkdirSync(join(homedir(), "Applications"), { recursive: true });
  run("ditto", join(mount, "Agent Zoo.app"), app);
  run("hdiutil", "detach", mount);
  // A broken signature is what makes macOS call a download "damaged".
  run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app);
  start("macos", join(app, "Contents", "MacOS", "Agent Zoo"));
}
process.exit(failed ? 1 : 0);
