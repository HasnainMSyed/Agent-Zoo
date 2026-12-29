// The Terminal view: runs an agent's real terminal interface in a pseudo-terminal,
// so every feature of the agent (menus, slash commands, login) stays available.

import { agentEnv, program } from "./env";
import { spawn as spawnPty, type IPty } from "node-pty";

/** Every pseudo-terminal still running, so quitting can wait for them. */
const running = new Set<IPty>();
export function trackPty(pty: IPty): IPty {
  running.add(pty);
  pty.onExit(() => running.delete(pty));
  return pty;
}
const killed = new WeakSet<IPty>();
/** Ends one, once: a second kill can fail inside the terminal library. */
export function killPty(pty: IPty) {
  if (killed.has(pty)) return;
  killed.add(pty);
  try { pty.kill(); } catch { /* already gone */ }
}
export const ptysRunning = () => running.size > 0;
/** Ends them all and waits until they have (on Windows, one that ends while the app shuts down crashes it). */
export async function endPtys(maxMs = 3000): Promise<void> {
  running.forEach(killPty);
  for (const until = Date.now() + maxMs; running.size && Date.now() < until;) await new Promise((r) => setTimeout(r, 50));
}

export interface TerminalCallbacks {
  data(chunk: string): void;
  exit(code: number): void;
}

export class TerminalSession {
  private pty: IPty;
  private closing = false;

  constructor(command: string, args: string[], cwd: string, cb: TerminalCallbacks, cols = 100, rows = 30) {
    this.pty = trackPty(spawnPty(...program(command, args), {
      name: "xterm-256color", cwd, cols, rows,
      env: agentEnv({ TERM: "xterm-256color", COLORTERM: "truecolor" }),
    }));
    this.pty.onData(cb.data);
    this.pty.onExit(({ exitCode }) => { if (!this.closing) cb.exit(exitCode); });
  }

  get pid() { return this.pty.pid; }

  write(data: string) { this.pty.write(data); }

  resize(cols: number, rows: number) {
    if (cols > 0 && rows > 0) this.pty.resize(Math.floor(cols), Math.floor(rows));
  }

  close() {
    this.closing = true;
    killPty(this.pty);
  }
}
