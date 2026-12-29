// Installs the finished packages on this computer and starts each one off-screen (used by the
// Release workflow): the page must load, Codex must be found and started, and a terminal must open.
// Then "Remove Agent Zoo" must take away the program and its files, and nothing else.
// Usage: node tools/smoke.mjs <folder with the packages>. It installs software; meant for clean test machines.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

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
/** Runs a script in the app's page and returns the finished process and the script's answer. */
function inPage(label, bin, before, script, more = {}) {
  const shot = join(out, `${label}.png`), json = join(out, `${label}.json`);
  rmSync(json, { force: true });
  const [cmd, ...args] = [...before, bin];
  console.log(`Starting ${label}: ${bin}`);
  const p = spawnSync(cmd, args, { timeout: 180_000, encoding: "utf8", env: { ...process.env, AGENTS_GUI_SCREENSHOT: shot, AGENTS_GUI_SCREENSHOT_DELAY: "4000", AGENTS_GUI_SCREENSHOT_JS: script, AGENTS_GUI_SCREENSHOT_OUT: json, ...more } });
  const r = existsSync(json) ? JSON.parse(readFileSync(json, "utf8")) : undefined;
  console.log(JSON.stringify(r, null, 1));
  return { p, r, shot };
}
function start(label, bin, before = []) {
  const { p, r, shot } = inPage(label, bin, before, check);
  const ok = p.status === 0 && r?.page > 0 && r.codex?.installed && r.shell > 0 && r.terminalView > 0 && r.errors.length === 0 && existsSync(shot) && statSync(shot).size > 5000;
  console.log(ok ? `OK: ${label}` : `FAILED: ${label} (exit ${p.status}, signal ${p.signal})\n${p.error ?? ""}\n${String(p.stdout).slice(-3000)}\n${String(p.stderr).slice(-3000)}`);
  if (!ok) failed = true;
}

const removal = `(async () => {
  const info = await window.agents.removalInfo();
  return { ...info, answer: await window.agents.removeApp().then(() => "removed", (e) => String(e.message ?? e)) };
})()`;
const until = (done, seconds) => { for (let i = 0; i < seconds * 2 && !done(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); return done(); };

/** `program` is what must be gone afterwards; `data` is the app's own folder, `cache` its updater's. */
function remove(label, bin, program, data, cache, before = []) {
  const theirs = join(homedir(), ".claude", "agent-zoo-smoke.txt"), copy = join(data, "together", "copies", "work");
  for (const f of [theirs, join(cache, "pending", "update.bin"), join(copy, "unsaved.txt")]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, "x"); }
  execFileSync("git", ["init", "-q", copy]);
  const real = { AGENTS_GUI_REAL_PROFILE: "1" };
  const no = inPage(`${label}-refuses`, bin, before, removal, real).r;
  const refused = /uncommitted work/.test(no?.answer ?? "") && existsSync(program) && existsSync(join(copy, "unsaved.txt")) && existsSync(cache);
  rmSync(copy, { recursive: true });
  const yes = inPage(`${label}-remove`, bin, before, removal, real).r;
  const gone = until(() => ![program, data, cache].some(existsSync), 60);
  // Nothing may come back a moment later either.
  const stays = gone && !until(() => [program, data, cache].some(existsSync), 5);
  const ok = refused && yes?.answer === "removed" && gone && stays && existsSync(theirs);
  console.log(ok ? `OK: ${label} removed` : `FAILED: ${label} removal ${JSON.stringify({ refused, answer: yes?.answer, gone, stays, left: [program, data, cache].filter(existsSync), theirsKept: existsSync(theirs) })}`);
  if (!ok) failed = true;
}
const home = homedir();

if (process.platform === "linux") {
  const data = join(home, ".config", "agent-zoo"), cache = join(home, ".cache", "agent-zoo-updater"), x = ["xvfb-run", "-a"];
  const appImage = file(".AppImage");
  chmodSync(appImage, 0o755);
  start("appimage", appImage, ["xvfb-run", "-a"]);
  remove("appimage", appImage, appImage, data, cache, x);
  run("sudo", "apt-get", "install", "-y", file(".deb"));
  start("deb", "agent-zoo", ["xvfb-run", "-a"]);
  remove("deb", "agent-zoo", "/opt/Agent Zoo", data, cache, x);
} else if (process.platform === "win32") {
  run(file(".exe"), "/S");
  // Several times: quitting with open terminals once crashed here, but only now and then.
  for (let i = 1; i <= 6; i++) start(`windows-${i}`, join(process.env.LOCALAPPDATA, "Programs", "agent-zoo", "AgentZoo.exe"));
  const program = join(process.env.LOCALAPPDATA, "Programs", "agent-zoo", "AgentZoo.exe");
  remove("windows", program, program, join(process.env.APPDATA, "agent-zoo"), join(process.env.LOCALAPPDATA, "agent-zoo-updater"));
} else {
  const mount = join(out, "mount"), app = join(homedir(), "Applications", "Agent Zoo.app");
  run("hdiutil", "attach", file(".dmg"), "-nobrowse", "-mountpoint", mount);
  mkdirSync(join(homedir(), "Applications"), { recursive: true });
  run("ditto", join(mount, "Agent Zoo.app"), app);
  run("hdiutil", "detach", mount);
  // A broken signature is what makes macOS call a download "damaged".
  run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app);
  start("macos", join(app, "Contents", "MacOS", "Agent Zoo"));
  remove("macos", join(app, "Contents", "MacOS", "Agent Zoo"), app, join(home, "Library", "Application Support", "agent-zoo"), join(home, "Library", "Caches", "agent-zoo-updater"));
}
process.exit(failed ? 1 : 0);
