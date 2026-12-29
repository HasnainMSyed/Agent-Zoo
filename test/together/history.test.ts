// The Git history: reading it, and laying it out as lanes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitDiff, commitFiles, gitLog } from "../../src/main/together/history";
import { layout } from "../../src/renderer/src/git-graph";

let dir = "";
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=Zoo", "-c", "user.email=zoo@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" }).trim();
const commit = (file: string, text: string, msg: string) => { writeFileSync(join(dir, file), text); git("add", "."); git("commit", "-qm", msg); };
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "zoo-history-"));
  git("init", "-qb", "main");
  commit("a.txt", "one\n", "Start"); commit("a.txt", "one\ntwo\n", "Second");
  git("switch", "-qc", "zoo/demo-1"); commit("b.txt", "b\n", "Helper's work");
  git("switch", "-q", "main"); commit("c.txt", "c\n", "Meanwhile | with a \"quote\"");
  git("tag", "v1");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("reading the history", () => {
  it("lists every branch with its names", async () => {
    const log = await gitLog(dir);
    expect(log.commits.map(c => c.subject).sort()).toEqual(["Helper's work", "Meanwhile | with a \"quote\"", "Second", "Start"]);
    expect(log.commits.find(c => c.id === log.head)!.refs).toEqual([{ name: "main", kind: "head" }, { name: "v1", kind: "tag" }]);
    expect(log).toMatchObject({ branch: "main", more: false, dirty: 0 });
    expect((await gitLog(dir, 2)).more).toBe(true);
  });
  it("shows a helper's part of it, down to where the two parted", async () => {
    expect((await gitLog(dir, 200, "zoo/demo-1")).commits.map(c => c.subject).sort()).toEqual(["Helper's work", "Meanwhile | with a \"quote\"", "Second"]);
  });
  it("says what a commit changed, the first one too", async () => {
    const { commits } = await gitLog(dir), id = (s: string) => commits.find(c => c.subject === s)!.id;
    expect(await commitFiles(dir, id("Second"))).toEqual([{ path: "a.txt", added: 1, removed: 0 }]);
    expect(await commitFiles(dir, id("Start"))).toEqual([{ path: "a.txt", added: 1, removed: 0 }]);
    expect((await commitDiff(dir, id("Second"), "a.txt")).hunks[0]!.lines).toEqual([" one", "+two"]);
    expect((await commitDiff(dir, id("Start"), "a.txt")).hunks[0]!.lines).toEqual(["+one"]);
    await expect(commitFiles(dir, "--output=x")).rejects.toThrow("isn't a commit");
  });
});

describe("lanes", () => {
  it("keeps one straight line for one branch", () => {
    const { rows, width } = layout([{ id: "c", parents: ["b"] }, { id: "b", parents: ["a"] }, { id: "a", parents: [] }]);
    expect(width).toBe(1); expect(rows.map(r => r.col)).toEqual([0, 0, 0]); expect(rows[2]!.below).toEqual([]);
  });
  it("splits at a merge and joins again where the branches parted", () => {
    const { rows, width } = layout([{ id: "m", parents: ["x", "y"] }, { id: "x", parents: ["base"] }, { id: "y", parents: ["base"] }, { id: "base", parents: [] }]);
    expect(width).toBe(2); expect(rows[0]!.down).toEqual([0, 1]); expect(rows.map(r => r.col)).toEqual([0, 0, 1, 0]);
    expect(rows[2]!.down).toEqual([0]); expect(rows[3]).toMatchObject({ up: [0], below: [] });
  });
  it("keeps the main line on the left where a branch started", () => {
    const { rows } = layout([{ id: "h", parents: ["base"] }, { id: "m", parents: ["base"] }, { id: "base", parents: [] }]);
    expect(rows.map(r => r.col)).toEqual([0, 1, 0]);
    // The main branch comes second to be waited for, on the left: the other line bends over to it.
    const two = layout([{ id: "m", parents: ["x"] }, { id: "h", parents: ["base"] }, { id: "x", parents: ["base"] }, { id: "base", parents: [] }]).rows;
    expect(two.map(r => r.col)).toEqual([0, 1, 0, 0]); expect(two[2]!.past).toEqual([[1, 0]]);
  });
  it("connects every line from one row to the next", () => {
    const { rows } = layout([{ id: "1", parents: ["3"] }, { id: "2", parents: ["4", "3"] }, { id: "3", parents: ["5"] }, { id: "4", parents: ["5"] }, { id: "6", parents: [] }, { id: "5", parents: [] }]);
    for (let i = 1; i < rows.length; i++) expect([...rows[i]!.up, ...rows[i]!.past.map(([from]) => from)].sort()).toEqual([...rows[i - 1]!.below].sort());
  });
});
