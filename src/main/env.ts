// Environment for agent processes. When Agent Zoo itself is launched from inside a Claude Code
// session, it inherits that session's private markers (including a messaging token). Passed on, they
// make child agents think they are subagents, which turns off transcript saving and breaks resume.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const INHERITED = /^(CLAUDECODE|CLAUDE_CODE_[A-Z_]+|CLAUDE_PID)$/;

export function agentEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !INHERITED.test(k)) env[k] = v;
  return { ...env, ...extra };
}

/**
 * What to start for an agent's command. On Windows, npm installs commands as small .cmd files, which
 * can only run through cmd.exe (and its unsafe quoting). They just point at a script or program, so
 * that is started directly. Elsewhere, and for anything not found, the command is used as it is.
 */
export function program(bin: string, args: string[], platform: string = process.platform, path = process.env.PATH ?? ""): [string, string[]] {
  if (platform !== "win32" || /[\\/]|\.exe$/i.test(bin)) return [bin, args];
  const dirs = path.split(";").map((d) => d.replace(/^"|"$/g, "")).filter(Boolean);
  const find = (name: string) => dirs.map((d) => join(d, name)).find((p) => existsSync(p));
  for (const dir of dirs) {
    const exe = join(dir, `${bin}.exe`);
    if (existsSync(exe)) return [exe, args];
    let shim: string;
    try { shim = readFileSync(join(dir, `${bin}.cmd`), "utf8"); } catch { continue; }
    const target = [...shim.matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"%]+\.(?:exe|[cm]?js))"/gi)].map((m) => m[1]!).find((t) => !/^node\.exe$/i.test(t));
    if (!target) continue;
    const full = join(dir, ...target.split(/[\\/]/));
    if (/\.exe$/i.test(full)) return [full, args];
    const own = join(dir, "node.exe");
    return [existsSync(own) ? own : find("node.exe") ?? "node.exe", [full, ...args]];
  }
  return [bin, args];
}

/**
 * Apps started from the desktop menu don't get the PATH a terminal has (agents often install into
 * ~/.local/bin or ~/.grok/bin via .bashrc), so they couldn't find claude, codex or grok. This asks
 * the user's login shell for its PATH once at startup and adds the usual install folders.
 */
export async function loadShellPath(): Promise<void> {
  const { execFile } = await import("node:child_process");
  const { homedir } = await import("node:os");
  const { delimiter } = await import("node:path");
  const mark = "__AGENT_ZOO_PATH__";
  const fromShell = process.platform === "win32" ? "" : await new Promise<string>((done) => {
    const shell = process.env.SHELL || "/bin/bash";
    // -i so .bashrc runs; markers because interactive shells may print greetings.
    execFile(shell, ["-ilc", `printf '${mark}%s${mark}' "$PATH"`], { timeout: 5000, env: agentEnv(), encoding: "utf8" },
      (_err, stdout) => done(new RegExp(`${mark}(.*?)${mark}`).exec(stdout ?? "")?.[1] ?? ""));
  });
  const home = homedir();
  const extra = [".local/bin", ".grok/bin", ".npm-global/bin", ".bun/bin", ".cargo/bin"].map((d) => join(home, d))
    .concat(process.platform === "win32" && process.env.APPDATA ? [join(process.env.APPDATA, "npm")] : []).filter(existsSync);
  const seen = new Set<string>();
  const parts = [...(process.env.PATH ?? "").split(delimiter), ...fromShell.split(delimiter), ...extra]
    .filter((p) => p && !seen.has(p) && seen.add(p));
  process.env.PATH = parts.join(delimiter);
}
