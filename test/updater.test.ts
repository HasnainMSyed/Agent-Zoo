import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { getPath: () => "/nowhere" } }));
vi.mock("electron-updater", () => ({ default: { autoUpdater: {} } }));
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askOnce, installProblem, locked, lookout, reopenAfter } from "../src/main/updater";

it("looks for updates often, soon after a failure or sleep, and when you come back", async () => {
  const min = 60_000;
  let now = 0, online = true, looks = 0;
  const look = lookout(async () => { looks++; if (!online) throw new Error("offline"); }, () => now);
  const after = async (minutes: number, cameBack = false) => { now += minutes * min; const before = looks; await look(cameBack); return looks - before; };
  expect(await after(0)).toBe(1);
  expect(await after(14)).toBe(0);
  expect(await after(1)).toBe(1);
  expect(await after(1, true)).toBe(0); // switching windows a lot doesn't ask GitHub each time
  expect(await after(1, true)).toBe(1);
  online = false;
  expect(await after(600)).toBe(1); // the computer slept
  online = true;
  expect(await after(1)).toBe(0);
  expect(await after(1)).toBe(1);
});

describe("updates that don't start", () => {
  it("says why in plain words", () => {
    expect(installProblem("Command pkexec exited with code 126")).toMatch(/password window was closed/);
    expect(installProblem("Command pkexec exited with code 127")).toMatch(/didn't accept the password/);
    expect(installProblem("Command sudo exited with code 1")).toMatch(/didn't accept the password/);
    expect(installProblem("disk full")).toContain("disk full");
  });

  it("asks for the password once when it's refused, but still repairs after a real failure", () => {
    let code = 126;
    const run = vi.fn((): string => { throw new Error(`Command pkexec exited with code ${code}`); });
    const updater = { runCommandWithSudoIfNeeded: run as (cmd: string[]) => string };
    askOnce(updater);
    const both = () => { for (const cmd of ["dpkg", "apt-get"]) try { updater.runCommandWithSudoIfNeeded([cmd]); } catch { /* expected */ } };
    both(); expect(run).toHaveBeenCalledTimes(1);
    both(); expect(run).toHaveBeenCalledTimes(2); // a new try asks again
    code = 1;
    both(); expect(run).toHaveBeenCalledTimes(4);
  });

  it.runIf(process.platform === "linux")("notices a copy that can't get admin rights", () => {
    expect(locked(() => "Name:\tx\nNoNewPrivs:\t1\n")).toBe(true);
    expect(locked(() => "Name:\tx\nNoNewPrivs:\t0\n")).toBe(false);
    expect(locked(() => { throw new Error("no /proc"); })).toBe(false);
  });

  it.runIf(process.platform === "linux")("starts again only once the old copy has ended, arguments intact", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "zoo-reopen-")), "a file"), old = spawn("sleep", ["30"]);
    reopenAfter(old.pid!, ["/bin/sh", "-c", 'printf %s "$1" > "$2"', "sh", "two words", out]);
    await new Promise((r) => setTimeout(r, 500));
    expect(existsSync(out)).toBe(false);
    old.kill();
    await vi.waitFor(() => expect(readFileSync(out, "utf8")).toBe("two words"), 5000);
  });
});
