import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { getPath: () => "/nowhere" } }));
vi.mock("electron-updater", () => ({ default: { autoUpdater: {} } }));
import { askOnce, installProblem } from "../src/main/updater";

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
});
