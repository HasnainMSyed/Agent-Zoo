// Switching between Chat and Terminal waits for a working agent instead of cutting it off.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { terminalBusy } from "../src/main/live-sessions";
import { SessionManager } from "../src/main/session-manager";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "zoo-view-")); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

function setup(running: boolean, view: "gui" | "terminal" = "gui") {
  const events: any[] = [];
  const m = new SessionManager({ event: (_id, e) => events.push(e), termData: () => {}, limits: () => {} });
  const entry: any = { info: { id: "s", agent: "codex", cwd: dir, title: "t" }, view, gen: 0, running, exited: false, hadTurn: true, usedTerminal: false };
  (m as any).sessions.set("s", entry);
  const switched = vi.spyOn(m, "setView").mockImplementation((_id, v) => { (m as any).stopWaiting(entry); entry.view = v; });
  return { m, entry, events, switched };
}

it("switches at once when nothing is going on", () => {
  const { m, switched } = setup(false);
  m.switchView("s", "terminal");
  expect(switched).toHaveBeenCalledTimes(1);
});

it("waits for the turn, and for a queued message right after it", () => {
  const { m, entry, events, switched } = setup(true);
  m.switchView("s", "terminal", 90, 20, "/plugin\r");
  expect(events).toEqual([{ kind: "view.pending", view: "terminal" }]);
  vi.advanceTimersByTime(10_000);
  entry.running = false; vi.advanceTimersByTime(500);
  entry.running = true; vi.advanceTimersByTime(5000);
  expect(switched).not.toHaveBeenCalled();
  entry.running = false; vi.advanceTimersByTime(1000);
  expect(switched).toHaveBeenCalledWith("s", "terminal", 90, 20, "/plugin\r");
  vi.advanceTimersByTime(5000);
  expect(switched).toHaveBeenCalledTimes(1);
});

it("can be called off, or hurried", () => {
  const { m, entry, events, switched } = setup(true);
  m.switchView("s", "terminal");
  m.switchView("s", "gui");
  expect(events.at(-1)).toEqual({ kind: "view.pending", view: null });
  entry.running = false; vi.advanceTimersByTime(5000);
  expect(switched).not.toHaveBeenCalled();
  entry.running = true;
  m.switchView("s", "terminal", 1, 2, "x");
  m.switchView("s", "terminal", 1, 2, undefined, true);
  expect(switched).toHaveBeenCalledWith("s", "terminal", 1, 2, "x");
});

it("reads Claude's own status, and otherwise whether something was just drawn", () => {
  vi.useRealTimers();
  const sessions = join(dir, "sessions");
  mkdirSync(sessions);
  const status = (s: string) => writeFileSync(join(sessions, "7.json"), JSON.stringify({ pid: 7, status: s }));
  status("busy"); expect(terminalBusy("claude", 7, 0, sessions)).toBe(true);
  status("waiting"); expect(terminalBusy("claude", 7, 0, sessions)).toBe(true);
  status("idle"); expect(terminalBusy("claude", 7, Date.now(), sessions)).toBe(false);
  expect(terminalBusy("codex", 7, Date.now(), sessions)).toBe(true);
  expect(terminalBusy("codex", 7, Date.now() - 5000, sessions)).toBe(false);
});
