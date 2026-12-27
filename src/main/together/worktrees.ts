// Separate copies of a project's code (git worktrees) for helpers. Nothing here may lose work:
// no --force, no reset, no half-finished merge, and a copy is only removed once nothing in it
// exists nowhere else. Errors are written for the person using the app.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { agentEnv } from "../env";

export type CopyAction = "show" | "merge" | "remove";

const BRANCH = /^zoo\/[a-z0-9][a-z0-9-]{0,80}$/;
const LIMIT = 6000;
// Would point git at some other repository than the folder we name.
const REDIRECTS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"];

interface Result { code: number; out: string; err: string }

function run(cwd: string, args: string[]): Promise<Result> {
  const env = agentEnv({ LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" });
  for (const k of REDIRECTS) delete env[k];
  return new Promise((done, fail) => {
    execFile("git", args, { windowsHide: true, cwd, env, timeout: 60_000, maxBuffer: 32 << 20, encoding: "utf8" }, (error, stdout, stderr) => {
      if (!error) return done({ code: 0, out: stdout, err: stderr });
      if (typeof error.code === "number") return done({ code: error.code, out: stdout, err: stderr });
      fail(new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "Git isn't installed, or the folder is gone." : `Git didn't finish: ${error.message}`));
    });
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run(cwd, args);
  if (r.code !== 0) throw new Error(`Git couldn't do that: ${(r.err || r.out).trim().slice(0, 800)}`);
  return r.out;
}

function folder(path: unknown): string {
  if (typeof path !== "string" || !path || path.includes("\0") || !isAbsolute(path)) throw new Error("That isn't a full folder path.");
  try {
    const real = realpathSync(path);
    if (statSync(real).isDirectory()) return real;
  } catch { /* said below */ }
  throw new Error(`The folder ${path} doesn't exist.`);
}

/** The top folder of the repository `path` is in. */
async function top(path: unknown): Promise<string> {
  const dir = folder(path);
  const r = await run(dir, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) throw new Error(`${dir} isn't inside a git repository, so there is no separate copy, merge or diff for it.`);
  return realpathSync(r.out.replace(/\r?\n$/, ""));
}

async function status(cwd: string, ...extra: string[]): Promise<string[]> {
  const out = await git(cwd, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none", ...extra);
  return out.split("\n").filter(Boolean);
}

const list = (lines: string[], max = 20) => lines.slice(0, max).join("\n") + (lines.length > max ? `\n… and ${lines.length - max} more` : "");
const clip = (text: string) => (text.length > LIMIT ? `${text.slice(0, LIMIT)}\n… (cut short)` : text);

/** Whether there is uncommitted work (ignored files don't count). Throws outside a repository. */
export async function isDirty(cwd: string): Promise<boolean> {
  return (await status(await top(cwd))).length > 0;
}

/**
 * A new worktree on its own branch, starting from the last commit, under `dir` (the app's data
 * folder). `cwd` in the answer is the same subfolder inside the copy. `dirty` means the original
 * has uncommitted work, which the copy does not contain.
 */
export async function createCopy(dir: string, cwd: string): Promise<{ cwd: string; branch: string; dirty: boolean }> {
  if (typeof dir !== "string" || !isAbsolute(dir) || dir.includes("\0")) throw new Error("The app data folder must be a full path.");
  const from = folder(cwd);
  const root = await top(from);
  if ((await run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).code !== 0) throw new Error("This repository has no commits yet, so it can't be copied. Commit something first.");
  const inside = relative(root, from);
  mkdirSync(join(resolve(dir), "copies"), { recursive: true, mode: 0o700 });
  const copies = realpathSync(join(resolve(dir), "copies"));
  if (copies === root || copies.startsWith(root + sep)) throw new Error("Copies can't be kept inside the project they are copies of.");
  const dirty = await isDirty(root);
  const slug = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "project";
  const name = `${slug}-${randomUUID().slice(0, 8)}`;
  const branch = `zoo/${name}`;
  const path = join(copies, name);
  await git(root, "worktree", "add", "-b", branch, path, "HEAD");
  const sub = join(path, inside);
  mkdirSync(sub, { recursive: true }); // a folder with nothing committed in it isn't in the copy
  return { cwd: sub, branch, dirty };
}

/** Checks that `cwd` and `branch` really are one of this project's copies. */
async function findCopy(project: string, cwd: string, branch: string) {
  if (typeof branch !== "string" || !BRANCH.test(branch)) throw new Error("That isn't a branch of a separate copy.");
  const root = await top(project);
  const copy = await top(cwd);
  const trees = (await git(root, "worktree", "list", "--porcelain", "-z")).split("\0\0").map((block) => block.split("\0"));
  const at = trees.findIndex((fields) => {
    const path = fields[0]?.replace(/^worktree /, "");
    if (!path || !fields.includes(`branch refs/heads/${branch}`)) return false;
    try { return realpathSync(path) === copy; } catch { return false; }
  });
  // The first entry is the repository's main checkout, never a copy.
  if (at < 1 || copy === root) throw new Error(`${copy} isn't this project's copy on ${branch}. Nothing was changed.`);
  return { root, copy };
}

async function show(root: string, copy: string, branch: string): Promise<string> {
  const commits = (await git(root, "log", "--oneline", "--no-decorate", `HEAD..refs/heads/${branch}`, "--")).split("\n").filter(Boolean);
  const stat = commits.length ? await git(root, "diff", "--stat", "--no-ext-diff", "--no-textconv", `HEAD...refs/heads/${branch}`, "--") : "";
  const changes = await status(copy);
  return clip([
    `Separate copy on ${branch}\nFolder: ${copy}`,
    commits.length ? `Commits not merged yet:\n${list(commits)}\n\n${stat.trimEnd()}` : "No commits waiting to be merged.",
    changes.length ? `Uncommitted in the copy (not part of a merge):\n${list(changes)}` : "Nothing uncommitted in the copy.",
  ].join("\n\n"));
}

async function merge(root: string, copy: string, branch: string): Promise<string> {
  const changes = await status(copy);
  if (changes.length) throw new Error(`The copy has uncommitted work, which a merge would leave behind. Commit it first:\n${list(changes)}`);
  const current = await run(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.code !== 0) throw new Error("The project isn't on a branch (detached HEAD). Check out a branch before merging.");
  const into = current.out.trim();
  const mine = await status(root, "--untracked-files=no");
  if (mine.length) throw new Error(`The project has uncommitted work. Commit or put it aside, then merge again:\n${list(mine)}`);

  const head = (await git(root, "rev-parse", "HEAD")).trim();
  const theirs = (await git(root, "rev-parse", "--verify", `refs/heads/${branch}^{commit}`)).trim();
  const contains = async (a: string, b: string) => (await run(root, ["merge-base", "--is-ancestor", a, b])).code === 0;
  if (await contains(theirs, head)) return `Nothing to merge: ${into} already has everything on ${branch}.`;

  let target = theirs;
  if (!(await contains(head, theirs))) {
    // Both moved on. The merge is worked out without touching any file, so a conflict changes nothing.
    const tried = await run(root, ["merge-tree", "--write-tree", "--name-only", head, theirs]);
    if (tried.code === 1) {
      const files = tried.out.split("\n\n")[0]!.split("\n").slice(1).filter(Boolean);
      throw new Error(`Merging ${branch} into ${into} would conflict, so nothing was changed. Conflicting files:\n${list(files)}`);
    }
    if (tried.code !== 0) throw new Error(`Git couldn't try the merge (it needs git 2.38 or newer): ${tried.err.trim().slice(0, 500)}`);
    target = (await git(root, "commit-tree", tried.out.split("\n")[0]!, "-p", head, "-p", theirs, "-m", `Merge ${branch}`)).trim();
  }
  // Fast-forward only: it happens completely or not at all, and never overwrites local files.
  const done = await run(root, ["-c", "merge.autoStash=false", "merge", "--ff-only", "--no-overwrite-ignore", target]);
  if (done.code !== 0) throw new Error(`Nothing was merged: ${(done.err || done.out).trim().slice(0, 800)}`);
  return `Merged ${branch} into ${into}.`;
}

async function remove(root: string, copy: string, branch: string): Promise<string> {
  const kept = "The copy was kept";
  const changes = await status(copy, "--ignored");
  if (changes.length) throw new Error(`${kept}: it has files that exist nowhere else (uncommitted or ignored; "!!" means ignored):\n${list(changes)}`);
  // Files marked "assume unchanged" or "skip worktree" can differ without status saying so.
  const hidden = (await git(copy, "ls-files", "-v")).split("\n").filter((l) => /^(S|[a-z]) /.test(l));
  if (hidden.length) throw new Error(`${kept}: git is told not to watch some of its files, so their changes can't be checked:\n${list(hidden)}`);
  if ((await run(root, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, "HEAD"])).code !== 0) throw new Error(`${kept}: ${branch} has commits that aren't merged into the project.`);
  await git(root, "worktree", "remove", copy);
  const deleted = await run(root, ["branch", "-d", branch]);
  return deleted.code === 0 ? `Removed the copy and its branch ${branch}.` : `Removed the copy. Git kept the branch ${branch}.`;
}

/** What the user can do with a copy. Merging goes into whatever branch the project has checked out. */
export async function copyAction(project: string, cwd: string, branch: string, action: CopyAction): Promise<string> {
  if (!["show", "merge", "remove"].includes(action)) throw new Error("Choose show, merge or remove.");
  const { root, copy } = await findCopy(project, cwd, branch);
  return { show, merge, remove }[action](root, copy, branch);
}

/** A short account of the uncommitted changes (else the last commit), for a second opinion. */
export async function diffSummary(cwd: string): Promise<string> {
  const root = await top(cwd);
  const born = (await run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).code === 0;
  const safe = ["--no-ext-diff", "--no-textconv", "--stat"];
  const changes = await status(root);
  const parts = [`Repository: ${root}`];

  const branch = (await run(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  if (branch) parts.push(`Branch: ${branch}`);
  // In a separate copy, committed work counts too.
  if (born && BRANCH.test(branch)) {
    const main = (await git(root, "worktree", "list", "--porcelain")).split("\n\n")[0]!.match(/^HEAD ([0-9a-f]+)$/m)?.[1];
    const commits = main ? (await git(root, "log", "--oneline", "--no-decorate", `${main}..HEAD`, "--")).split("\n").filter(Boolean) : [];
    if (commits.length) parts.push(`Commits not in the main checkout:\n${list(commits)}\n${(await git(root, "diff", ...safe, `${main}...HEAD`, "--")).trimEnd()}`);
  }

  if (changes.length) {
    const stat = (await git(root, "diff", ...safe, ...(born ? ["HEAD"] : ["--cached"]), "--")).trimEnd();
    parts.push(`Uncommitted changes ("??" is a new file):\n${list(changes, 60)}`);
    if (stat) parts.push(stat);
  } else if (born) {
    parts.push(`No uncommitted changes. Last commit:\n${(await git(root, "show", ...safe, "--format=%h %s", "HEAD", "--")).trimEnd()}`);
  } else parts.push("No files yet.");
  return clip(parts.join("\n\n"));
}
