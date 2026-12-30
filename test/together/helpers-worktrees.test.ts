// Real git in temporary folders.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { copyAction, copyChanges, copyDiff, copyRecord, createCopy, isSpent, tidyCopy, diffSummary, dropCopy, headOf, isDirty, undoMerge } from "../../src/main/together/worktrees";

let base: string, repo: string, data: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
function commit(dir: string, file: string, text: string) {
  write(dir, file, text);
  git(dir, "add", file);
  git(dir, "commit", "-m", `change ${file}`);
}

beforeAll(() => {
  // The developer's own git settings (hooks, signing) stay out of it.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  for (const who of ["AUTHOR", "COMMITTER"]) { vi.stubEnv(`GIT_${who}_NAME`, "Zoo"); vi.stubEnv(`GIT_${who}_EMAIL`, "zoo@example.invalid"); }
});
afterAll(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "zoo-wt-")));
  repo = join(base, "My Project");
  data = join(base, "data");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  write(repo, ".gitignore", "*.log\n");
  git(repo, "add", ".gitignore");
  commit(repo, "a.txt", "one\n");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("createCopy", () => {
  it("makes a copy on its own branch under the data folder", async () => {
    const one = await createCopy(data, repo);
    const two = await createCopy(data, repo);
    expect(one.dirty).toBe(false);
    expect(one.branch).toMatch(/^zoo\/my-project-[0-9a-f]{8}$/);
    expect(one.branch).not.toBe(two.branch);
    expect(one.cwd.startsWith(join(data, "copies"))).toBe(true);
    expect(read(one.cwd, "a.txt")).toBe("one\n");
  });

  it("says when the original has uncommitted work, which stays where it is", async () => {
    write(repo, "a.txt", "mine\n");
    const c = await createCopy(data, repo);
    expect(c.dirty).toBe(true);
    expect(read(c.cwd, "a.txt")).toBe("one\n");
    expect(read(repo, "a.txt")).toBe("mine\n");
  });

  it("keeps the subfolder", async () => {
    mkdirSync(join(repo, "sub"));
    commit(repo, "sub/b.txt", "b\n");
    const c = await createCopy(data, join(repo, "sub"));
    expect(read(c.cwd, "b.txt")).toBe("b\n");
  });

  it("explains folders it can't copy", async () => {
    const plain = join(base, "plain");
    mkdirSync(plain);
    await expect(createCopy(data, plain)).rejects.toThrow(/isn't inside a git repository/);
    await expect(createCopy(data, "relative")).rejects.toThrow(/full folder path/);
    await expect(createCopy("relative", repo)).rejects.toThrow(/full path/);
    await expect(createCopy(join(repo, "inside"), repo)).rejects.toThrow(/inside the project/);
    git(plain, "init");
    await expect(createCopy(data, plain)).rejects.toThrow(/no commits/);
    await expect(isDirty(join(base, "gone"))).rejects.toThrow(/doesn't exist/);
  });
});

describe("copyAction", () => {
  it("refuses anything that isn't this project's copy", async () => {
    const c = await createCopy(data, repo);
    await expect(copyAction(repo, c.cwd, "main", "remove")).rejects.toThrow(/isn't a branch/);
    await expect(copyAction(repo, c.cwd, "zoo/--x y", "remove")).rejects.toThrow(/isn't a branch/);
    await expect(copyAction(repo, c.cwd, "zoo/other", "remove")).rejects.toThrow(/isn't this project's copy/);
    await expect(copyAction(repo, repo, c.branch, "remove")).rejects.toThrow(/isn't this project's copy/);
    await expect(copyAction(repo, c.cwd, c.branch, "nuke" as "show")).rejects.toThrow(/show, merge or remove/);
    expect(existsSync(c.cwd)).toBe(true);
  });

  it("shows commits and uncommitted files", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "new.txt", "n\n");
    write(c.cwd, "loose.txt", "l\n");
    const text = await copyAction(repo, c.cwd, c.branch, "show");
    expect(text).toContain("change new.txt");
    expect(text).toContain("?? loose.txt");
  });

  it("fast-forwards, then removes the copy and branch", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "two\n");
    write(repo, "untracked.txt", "stays\n");
    expect(await copyAction(repo, c.cwd, c.branch, "merge")).toBe(`Merged ${c.branch} into main.`);
    expect(read(repo, "a.txt")).toBe("two\n");
    expect(read(repo, "untracked.txt")).toBe("stays\n");
    expect(await copyAction(repo, c.cwd, c.branch, "merge")).toMatch(/Nothing to merge/);
    await copyAction(repo, c.cwd, c.branch, "remove");
    expect(existsSync(c.cwd)).toBe(false);
    expect(git(repo, "branch", "--list", c.branch)).toBe("");
  });

  it("merges when both sides moved on", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "theirs.txt", "t\n");
    commit(repo, "ours.txt", "o\n");
    await copyAction(repo, c.cwd, c.branch, "merge");
    expect(read(repo, "theirs.txt")).toBe("t\n");
    expect(read(repo, "ours.txt")).toBe("o\n");
    expect(git(repo, "rev-list", "--parents", "-1", "HEAD").split(" ")).toHaveLength(3);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("changes nothing when the merge would conflict", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "theirs\n");
    commit(repo, "a.txt", "ours\n");
    const head = git(repo, "rev-parse", "HEAD");
    await expect(copyAction(repo, c.cwd, c.branch, "merge")).rejects.toThrow(/conflict.*nothing was changed[\s\S]*a\.txt/);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(existsSync(join(repo, ".git", "MERGE_HEAD"))).toBe(false);
  });

  it("won't merge over uncommitted work on either side", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "new.txt", "n\n");
    write(c.cwd, "loose.txt", "l\n");
    await expect(copyAction(repo, c.cwd, c.branch, "merge")).rejects.toThrow(/copy has uncommitted work/);
    rmSync(join(c.cwd, "loose.txt"));
    write(repo, "a.txt", "mine\n");
    await expect(copyAction(repo, c.cwd, c.branch, "merge")).rejects.toThrow(/project has uncommitted work/);
    expect(read(repo, "a.txt")).toBe("mine\n");
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
  });

  it.each([["an untracked", "new.txt"], ["an ignored", "new.log"]])("won't overwrite %s file in the project", async (_, file) => {
    const c = await createCopy(data, repo);
    write(c.cwd, file, "theirs\n");
    git(c.cwd, "add", "-f", file);
    git(c.cwd, "commit", "-m", "add");
    write(repo, file, "mine\n");
    await expect(copyAction(repo, c.cwd, c.branch, "merge")).rejects.toThrow(/Nothing was merged/);
    expect(read(repo, file)).toBe("mine\n");
  });

  it("keeps a copy that has uncommitted, ignored, hidden or unmerged work", async () => {
    const c = await createCopy(data, repo);
    const remove = () => copyAction(repo, c.cwd, c.branch, "remove");

    write(c.cwd, "loose.txt", "l\n");
    await expect(remove()).rejects.toThrow(/loose\.txt/);
    rmSync(join(c.cwd, "loose.txt"));

    write(c.cwd, "debug.log", "ignored\n");
    await expect(remove()).rejects.toThrow(/!! debug\.log/);
    rmSync(join(c.cwd, "debug.log"));

    git(c.cwd, "update-index", "--assume-unchanged", "a.txt");
    write(c.cwd, "a.txt", "hidden\n");
    await expect(remove()).rejects.toThrow(/not to watch/);
    git(c.cwd, "update-index", "--no-assume-unchanged", "a.txt");
    write(c.cwd, "a.txt", "one\n");

    commit(c.cwd, "new.txt", "n\n");
    await expect(remove()).rejects.toThrow(/aren't merged/);
    expect(read(c.cwd, "new.txt")).toBe("n\n");
  });
});

describe("diffSummary", () => {
  it("lists uncommitted changes, else the last commit", async () => {
    expect(await isDirty(repo)).toBe(false);
    expect(await diffSummary(repo)).toContain("change a.txt");
    write(repo, "a.txt", "two\n");
    write(repo, "extra.txt", "x\n");
    const text = await diffSummary(repo);
    expect(await isDirty(repo)).toBe(true);
    expect(text).toMatch(/a\.txt \|/);
    expect(text).toContain("?? extra.txt");
  });

  it("includes a copy's commits", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "new.txt", "n\n");
    expect(await diffSummary(c.cwd)).toContain("Commits not in the main checkout");
  });

  it("explains a folder without git", async () => {
    await expect(diffSummary(base)).rejects.toThrow(/isn't inside a git repository/);
  });
});

describe("reviewing a copy", () => {
  it("says what changed and shows it line by line", async () => {
    const c = await createCopy(data, repo);
    expect((await copyChanges(repo, c.cwd, c.branch)).state).toBe("none");
    commit(c.cwd, "a.txt", "one\ntwo\n");
    commit(c.cwd, "ü b.txt", "new\n");
    expect(await copyChanges(repo, c.cwd, c.branch)).toEqual({ steps: ["change a.txt", "change ü b.txt"], into: "main", state: "clean", blocking: [],
      files: [{ path: "a.txt", added: 1, removed: 0 }, { path: "ü b.txt", added: 1, removed: 0 }] });
    expect((await copyDiff(repo, c.cwd, c.branch, "a.txt")).hunks).toEqual([{ oldStart: 1, newStart: 1, lines: [" one", "+two"] }]);
    expect((await copyDiff(repo, c.cwd, c.branch, "ü b.txt")).hunks[0]!.lines).toEqual(["+new"]);
  });

  it("names what's in the way", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "theirs\n");
    write(repo, "a.txt", "mine\n");
    expect(await copyChanges(repo, c.cwd, c.branch)).toMatchObject({ state: "project-busy", blocking: ["a.txt"] });
    git(repo, "commit", "-am", "mine");
    expect(await copyChanges(repo, c.cwd, c.branch)).toMatchObject({ state: "conflict", blocking: ["a.txt"] });
    write(c.cwd, "loose.txt", "x");
    expect(await copyChanges(repo, c.cwd, c.branch)).toMatchObject({ state: "unsaved", blocking: ["loose.txt"] });
  });

  it("undoes a merge only while that's safe", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "theirs\n");
    const from = await headOf(repo);
    await copyAction(repo, c.cwd, c.branch, "merge");
    const to = await headOf(repo);
    write(repo, "a.txt", "edited since\n");
    await expect(undoMerge(repo, c.cwd, c.branch, from, to)).rejects.toThrow(/uncommitted/);
    write(repo, "a.txt", "theirs\n");
    write(repo, "untracked.txt", "mine");
    await undoMerge(repo, c.cwd, c.branch, from, to);
    expect(read(repo, "a.txt")).toBe("one\n");
    expect(read(repo, "untracked.txt")).toBe("mine");
    expect((await copyChanges(repo, c.cwd, c.branch)).state).toBe("clean"); // the work is still in the copy
    await copyAction(repo, c.cwd, c.branch, "merge");
    commit(repo, "later.txt", "x");
    await expect(undoMerge(repo, c.cwd, c.branch, from, to)).rejects.toThrow(/moved on/);
  });

  it("deletes an unwanted copy but keeps its commits on the branch", async () => {
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "theirs\n");
    write(c.cwd, "loose.txt", "x");
    await expect(dropCopy(repo, c.cwd, c.branch)).rejects.toThrow(/loose\.txt/);
    rmSync(join(c.cwd, "loose.txt"));
    await dropCopy(repo, c.cwd, c.branch);
    expect(existsSync(c.cwd)).toBe(false);
    expect(git(repo, "show", `${c.branch}:a.txt`)).toBe("theirs");
    expect(read(repo, "a.txt")).toBe("one\n");
  });
});

describe("tidying up", () => {
  it("only takes a copy with nothing to lose, leaves linked libraries alone, and can still say what was done", async () => {
    write(repo, ".gitignore", "node_modules/\n.env\ndist/\n"); git(repo, "commit", "-am", "ignore");
    const c = await createCopy(data, repo);
    commit(c.cwd, "a.txt", "two\n"); commit(c.cwd, "b.txt", "b\n");
    expect(await isSpent(repo, c.cwd, c.branch)).toBe(false); // not in the project yet
    commit(repo, "mine.txt", "m\n");
    git(c.cwd, "merge", "--no-edit", "main"); // the user's own work, brought in
    await copyAction(repo, c.cwd, c.branch, "merge");
    expect(await isSpent(repo, c.cwd, c.branch)).toBe(true);
    const record = await copyRecord(repo, c.cwd, c.branch);
    expect(record.steps).toEqual(["change a.txt", "change b.txt"]);
    expect(record.files.map((f) => f.path)).toEqual(["a.txt", "b.txt"]);

    const libraries = join(base, "libraries"); mkdirSync(libraries); write(libraries, "x.js", "x");
    symlinkSync(libraries, join(c.cwd, "node_modules"));
    mkdirSync(join(c.cwd, "dist")); write(c.cwd, "dist/app.js", "built");
    write(c.cwd, ".env", "KEY=1");
    expect(await isSpent(repo, c.cwd, c.branch)).toBe(false);
    await expect(tidyCopy(repo, c.cwd, c.branch)).rejects.toThrow(/exist nowhere else/);
    expect(existsSync(join(c.cwd, "dist/app.js"))).toBe(true);
    rmSync(join(c.cwd, ".env"));
    write(c.cwd, "notes.md", "loose");
    await expect(tidyCopy(repo, c.cwd, c.branch)).rejects.toThrow(/exist nowhere else/);
    rmSync(join(c.cwd, "notes.md"));
    expect(await isSpent(repo, c.cwd, c.branch)).toBe(true);
    await tidyCopy(repo, c.cwd, c.branch);
    expect(existsSync(c.cwd)).toBe(false);
    expect(read(libraries, "x.js")).toBe("x");
    expect(read(repo, "a.txt")).toBe("two\n");
  });
});
