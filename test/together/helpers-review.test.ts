// Another agent reviews a helper's work: it opens in the helper's copy, can only read, and its answer waits in the review window.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { HelperState } from "../../src/shared/helpers";
import { addHelpers } from "../../src/main/together/helpers";
import { fakeZoo } from "./fake";

let end = () => {};
afterEach(() => end());

it("asks, keeps the review out of the chat, and hands it to the helper on request", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "zoo-review-"))), repo = join(base, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=Zoo", "-c", "user.email=zoo@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd });
  mkdirSync(repo); git(repo, "init", "-qb", "main"); writeFileSync(join(repo, "a.txt"), "one\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "Start");
  const z = fakeZoo(undefined, addHelpers);
  end = () => { z.end(); rmSync(base, { recursive: true, force: true }); };
  const state = async () => await z.core.onCall("helpers:state", {}) as HelperState;
  const id = z.core.open({ agent: "claude", cwd: repo, permissionMode: "acceptEdits" }).id;
  z.turn(id, "hello");
  await z.tool(id, "zoo_start_helper", { agent: "codex", task: "Add a line", separate: true });
  await z.core.onCall("helpers:decide", { id: (await state()).requests[0]!.id, allow: true });
  await expect.poll(async () => (await state()).helpers.length).toBe(1);
  const h = (await state()).helpers[0]!;
  await z.settle();
  const helper = z.opened.length && [...z.state.values()].find(s => s.info.cwd === h.cwd)!.info.id as string;
  await expect(z.core.onCall("helpers:check", { id: h.id, sessionId: id, agent: "gemini" })).rejects.toThrow(/finish|committed/);
  writeFileSync(join(h.cwd, "a.txt"), "one\nIMPORTANT-LINE\n"); git(h.cwd, "commit", "-qam", "Add a line");
  await z.tool(helper as string, "zoo_finish", { outcome: "done", summary: "ok", files: ["a.txt"] });
  z.finish(helper as string);
  z.finish(id);
  await expect(z.core.onCall("helpers:check", { id: h.id, sessionId: id, agent: "grok" })).rejects.toThrow("read-only");

  await z.core.onCall("helpers:check", { id: h.id, sessionId: id, agent: "gemini" });
  await expect.poll(async () => (await state()).helpers.length).toBe(2);
  await z.settle();
  const r = (await state()).helpers[1]!, reviewer = z.opened.at(-1)!;
  expect(reviewer).toMatchObject({ agent: "gemini", cwd: h.cwd, permissionMode: "plan" });
  const session = [...z.state.values()].find(s => s.info.agent === "gemini")!.info.id;
  expect(z.sent.find(([to]) => to === session)![1]).toContain("+IMPORTANT-LINE");
  const before = z.sent.filter(([to]) => to === id).length;
  await z.tool(session, "zoo_finish", { outcome: "done", summary: "Not ready: a.txt line 2 shouts.", files: [] });
  z.finish(session);
  await z.settle();
  expect((await state()).helpers[1]!.report).toBe("Not ready: a.txt line 2 shouts.");
  expect(z.sent.filter(([to]) => to === id).length).toBe(before); // the chat isn't disturbed

  await z.core.onCall("helpers:sendReview", { id: r.id });
  await z.settle();
  expect(z.sent.filter(([to]) => to === helper).at(-1)![1]).toContain("a.txt line 2 shouts");
  z.finish(helper as string); z.finish(helper as string);
  await z.settle();
  await z.core.onCall("helpers:drop", { id: h.id }); // the reviewer's chat is in the copy, and goes with it
  expect((await state()).helpers.every(x => x.removed)).toBe(true);
});

it("puts a helper away once its work is in the project, or when the user closes it, and loses nothing", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "zoo-close-"))), repo = join(base, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=Zoo", "-c", "user.email=zoo@example.invalid", "-c", "commit.gpgsign=false", ...a], { cwd });
  mkdirSync(repo); git(repo, "init", "-qb", "main"); writeFileSync(join(repo, "a.txt"), "one\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "Start");
  git(base, "init", "-q", "--bare", "hub"); git(repo, "remote", "add", "origin", join(base, "hub")); git(repo, "push", "-qu", "origin", "main");
  const z = fakeZoo(undefined, addHelpers);
  end = () => { z.end(); rmSync(base, { recursive: true, force: true }); };
  const state = async () => (await z.core.onCall("helpers:state", {}) as HelperState);
  const id = z.core.open({ agent: "claude", cwd: repo, permissionMode: "acceptEdits" }).id;
  z.turn(id, "hello");
  const start = async (n: number, file?: string) => {
    await z.tool(id, "zoo_start_helper", { agent: "codex", task: `Task ${n}`, separate: true });
    await z.core.onCall("helpers:decide", { id: (await state()).requests[0]!.id, allow: true });
    await expect.poll(async () => (await state()).helpers.length).toBe(n);
    await z.settle();
    const h = (await state()).helpers[n - 1]!, session = [...z.state.values()].find(s => s.info.cwd === h.cwd)!.info.id as string;
    await expect(z.core.onCall("helpers:close", { id: h.id, closed: true })).rejects.toThrow("still working");
    if (file) { writeFileSync(join(h.cwd, file), "x\n"); git(h.cwd, "add", "."); git(h.cwd, "commit", "-qm", file); }
    await z.tool(session, "zoo_finish", { outcome: "done", summary: "ok", files: [] });
    z.finish(session);
    return { ...h, session };
  };
  const card = async (n: number) => (await state()).helpers[n]!;
  const a = await start(1, "one.txt"), b = await start(2, "two.txt");
  await start(3); // only answered a question
  z.finish(id);
  await new Promise(r => setTimeout(r, 700));
  expect((await state()).helpers.map(h => h.closed)).toEqual([undefined, undefined, undefined]);

  // Merged and pushed from somewhere else: the project's own branch hasn't caught up yet.
  git(a.cwd, "push", "-q", "origin", "HEAD:main"); git(repo, "fetch", "-q");
  z.turn(id, "next"); z.finish(id);
  await expect.poll(async () => (await card(0)).closed, { timeout: 4000 }).toBe("added");
  expect((await card(1)).closed).toBeUndefined();

  // Brought back, it stays, until it gets something new to do.
  await z.core.onCall("helpers:close", { id: a.id, closed: false });
  z.turn(id, "again"); z.finish(id);
  await new Promise(r => setTimeout(r, 700));
  expect(await card(0)).toMatchObject({ kept: true });
  expect((await card(0)).closed).toBeUndefined();

  await z.core.onCall("helpers:close", { id: b.id, closed: true });
  expect((await card(1)).closed).toBe("user");
  expect(existsSync(join(b.cwd, "two.txt"))).toBe(true);
  z.turn(id, "more");
  await z.tool(id, "zoo_message_helper", { handle: b.handle, message: "One more thing" });
  await z.settle();
  expect((await card(1)).closed).toBeUndefined();
}, 20_000);
