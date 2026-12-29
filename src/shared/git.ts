// The Git history the app draws: commits with their parents, so the page can lay out the tree.
import type { DiffHunk } from "./events";
import "./together";

export interface GitRef { name: string; kind: "head" | "branch" | "remote" | "tag" }
export interface Commit { id: string; parents: string[]; subject: string; author: string; at: number; refs: GitRef[] }
export interface ChangedFile { path: string; added: number; removed: number; binary?: boolean }
export interface GitLog {
  commits: Commit[];
  /** There are older commits than these. */
  more: boolean;
  /** The checked-out branch ("" when on none) and its newest commit. */
  branch: string; head: string;
  /** Files changed since the last commit. */
  dirty: number;
}

declare module "./together" {
  interface ZooCalls {
    /** helper: only what that helper's copy and the project did since they parted. */
    "git:log": { in: { sessionId: string; helper?: string; limit?: number }; out: GitLog };
    "git:files": { in: { sessionId: string; commit: string }; out: ChangedFile[] };
    "git:diff": { in: { sessionId: string; commit: string; path: string }; out: { hunks: DiffHunk[]; cut: boolean } };
  }
}
