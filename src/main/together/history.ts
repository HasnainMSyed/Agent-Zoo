// Reads a project's Git history for the History pane and the review window. Only ever reads.
import type { ChangedFile, Commit, GitLog, GitRef } from "@shared/git";
import { git, parseHunks, parseNumstat, run, status, top } from "./worktrees";

const ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SAFE = ["--no-renames", "--no-ext-diff", "--no-textconv"];

function refs(text: string): GitRef[] {
  return text.split(", ").filter(Boolean).flatMap((r): GitRef[] => {
    if (r.startsWith("HEAD -> refs/heads/")) return [{ name: r.slice(19), kind: "head" }];
    if (r === "HEAD") return [{ name: "HEAD", kind: "head" }];
    if (r.startsWith("refs/heads/")) return [{ name: r.slice(11), kind: "branch" }];
    if (r.startsWith("refs/remotes/")) return r.endsWith("/HEAD") ? [] : [{ name: r.slice(13), kind: "remote" }];
    if (r.startsWith("tag: refs/tags/")) return [{ name: r.slice(15), kind: "tag" }];
    return [];
  });
}

/** The newest commits of every branch, or with `branch` only what it and the project did since they parted (and where that was). */
export async function gitLog(cwd: string, limit = 200, branch?: string): Promise<GitLog> {
  const root = await top(cwd);
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 200, 1), 5000);
  const head = (await run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).out.trim();
  const current = (await run(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  const dirty = (await status(root)).length;
  if (!head) return { commits: [], more: false, branch: current, head, dirty };
  let range = ["HEAD", "--branches", "--remotes", "--tags"];
  if (branch) {
    const ref = `refs/heads/${branch}`, base = (await run(root, ["merge-base", "HEAD", ref])).out.trim();
    range = ["HEAD", ref, ...(base ? ["--not", `${base}^@`] : [])];
  }
  const out = await git(root, "log", "-z", "--topo-order", `--max-count=${n + 1}`, "--decorate=full", "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s", ...range, "--");
  const commits = out.split("\0").filter(Boolean).map((l): Commit => {
    const [id, parents, author, at, deco, ...subject] = l.split("\x1f");
    return { id: id!, parents: parents!.split(" ").filter(Boolean), author: author!, at: Number(at) * 1000, refs: refs(deco!), subject: subject.join(" ") };
  });
  return { commits: commits.slice(0, n), more: commits.length > n, branch: current, head, dirty };
}

/** What to compare a commit with: its first parent, or nothing for the very first one. */
async function against(root: string, commit: string): Promise<string[]> {
  if (typeof commit !== "string" || !ID.test(commit)) throw new Error("That isn't a commit.");
  const parent = (await run(root, ["rev-parse", "--verify", "--quiet", `${commit}^1`])).out.trim();
  return parent ? [parent, commit] : ["--root", commit];
}

export async function commitFiles(cwd: string, commit: string): Promise<ChangedFile[]> {
  const root = await top(cwd);
  return parseNumstat(await git(root, "diff-tree", "-r", "--no-commit-id", "--numstat", "-z", ...SAFE, ...await against(root, commit), "--"));
}

export async function commitDiff(cwd: string, commit: string, path: string) {
  if (typeof path !== "string" || !path || path.includes("\0")) throw new Error("That isn't a file name.");
  const root = await top(cwd);
  return parseHunks(await git(root, "diff-tree", "-r", "-p", "--no-commit-id", "--no-color", ...SAFE, ...await against(root, commit), "--", `:(top,literal)${path}`));
}
