import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnvelope } from "../../src/shared/together";
import type { Letter } from "../../src/shared/mail";
import { addMail } from "../../src/main/together/mail";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, addMail); open.push(z); return z; };
afterEach(() => { vi.useRealTimers(); open.splice(0).forEach((z) => z.end()); });
const letters = (z: ReturnType<typeof zoo>) => z.core.onCall("mail:list", {}) as Promise<Letter[]>;
/** Puts someone in claude's crew, as the user does in the Mailroom. */
const join = (z: ReturnType<typeof fakeZoo>, handle: string) => void z.core.onCall("crews:move", { project: "/p", handle, crew: "claude" });
const pair = (z: ReturnType<typeof zoo>) => { const a = z.core.open({ agent: "claude", cwd: "/p" }).id, b = z.core.open({ agent: "codex", cwd: "/p" }).id; join(z, "codex"); return { a, b }; };
const words = (r: { content: { text: string }[] }) => r.content[0]!.text;

describe("mail between agents", () => {
  it("arrives as an envelope when the receiver's turn ends", async () => {
    const z = zoo(), { a, b } = pair(z);
    z.start(b);
    expect(words(await z.tool(a, "zoo_send_mail", { to: "codex", subject: "Tests", body: "They pass." }))).toMatch(/arrives when its current turn ends/);
    expect(z.sent).toEqual([]);
    z.finish(b); await z.settle();
    expect(parseEnvelope(z.sent[0]![1])).toMatchObject({ kind: "mail", attrs: { from: "claude", type: "note", subject: "Tests" }, body: "They pass." });
    expect((await letters(z))[0]).toMatchObject({ state: "delivered" });
    expect(z.told.some(([n]) => n === "mail:flight")).toBe(true);
  });

  it("stays inside the project", async () => {
    const z = zoo(), { a } = pair(z);
    z.core.open({ agent: "grok", cwd: "/other" });
    const r = await z.tool(a, "zoo_send_mail", { to: "grok", body: "hi" });
    expect(r.isError).toBe(true);
    expect(words(r)).toMatch(/no grok in this project.*codex/i);
  });

  it("brings an answer straight back to a waiting asker, and can't be answered by someone else", async () => {
    const z = zoo(), { a, b } = pair(z);
    const third = z.core.open({ agent: "grok", cwd: "/p" }).id;
    z.start(a);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "Which port?" });
    await z.settle();
    const id = parseEnvelope(z.sent[0]![1])!.attrs.id!;
    expect((await z.tool(third, "zoo_reply", { id, body: "1" })).isError).toBe(true);
    await z.tool(b, "zoo_reply", { id, body: "5173" });
    expect(words(await asked)).toBe("Answer from codex:\n5173");
    z.finish(b, "I told them."); z.finish(a); await z.settle();
    expect(z.sent).toHaveLength(1); // not delivered a second time
  });

  it("sends an answer given in the chat back as a letter that wakes the asker", async () => {
    vi.useFakeTimers();
    const z = zoo(), { a, b } = pair(z);
    z.start(a);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "Which port?" });
    await vi.advanceTimersByTimeAsync(41_000);
    expect(words(await asked)).toMatch(/No answer yet/);
    z.finish(a);
    z.finish(b, "It's 5173."); await vi.advanceTimersByTimeAsync(200);
    expect(z.sent[1]![0]).toBe(a);
    expect(parseEnvelope(z.sent[1]![1])).toMatchObject({ attrs: { from: "codex" }, body: "It's 5173." });
    expect((await letters(z)).at(-1)).toMatchObject({ fromChat: true, re: (await letters(z))[0]!.id });
  });

  it("never leaves an asker waiting when the other one is stopped", async () => {
    const z = zoo(), { a, b } = pair(z);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "?" });
    await z.settle();
    z.finish(b, undefined, false);
    expect(words(await asked)).toMatch(/No answer: codex was stopped/);
  });

  it("urgent mail stops the current turn and goes first", async () => {
    const z = zoo(), { a, b } = pair(z);
    z.start(b);
    await z.tool(a, "zoo_send_mail", { to: "codex", body: "later" });
    await z.tool(a, "zoo_send_mail", { to: "codex", body: "STOP", urgent: true });
    await z.settle();
    expect(z.commands.some(([id, c]) => id === b && c.kind === "interrupt")).toBe(true);
    expect(parseEnvelope(z.sent[0]![1])!.body).toBe("STOP");
  });

  it("writes to groups, and status letters disturb nobody", async () => {
    const z = zoo(), { a, b } = pair(z);
    const c = z.core.open({ agent: "codex", cwd: "/p" }).id; join(z, "codex-2");
    z.start(c);
    await z.tool(a, "zoo_send_mail", { to: "@idle", body: "one" });
    expect(z.sent.map((s) => s[0])).toEqual([b]);
    await z.tool(a, "zoo_send_mail", { to: "@codex", body: "two" });
    const copies = (await letters(z)).filter((l) => l.group === "@codex");
    expect(copies.map((l) => l.to.handle).sort()).toEqual(["codex", "codex-2"]);
    expect(new Set(copies.map((l) => l.thread)).size).toBe(1);
    await z.tool(a, "zoo_send_mail", { to: "codex", body: "fyi", type: "status" });
    expect((await letters(z)).at(-1)!.state).toBe("posted");
  });

  it("shows each letter first when asked to, and tells an asker who was refused", async () => {
    const z = zoo(), { a, b } = pair(z);
    await z.core.onCall("zoo:settings", { mailDelivery: "review" });
    await z.tool(a, "zoo_send_mail", { to: "codex", body: "hi" });
    expect(z.sent).toEqual([]);
    const [l] = await letters(z);
    expect(l!.state).toBe("review");
    await z.core.onCall("mail:review", { id: l!.id, ok: true });
    expect(z.sent).toHaveLength(1);
    z.finish(b);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "secret?" });
    await z.settle();
    await z.core.onCall("mail:review", { id: (await letters(z)).at(-1)!.id, ok: false, reason: "not now" });
    expect(words(await asked)).toMatch(/didn't let this letter through: not now/);
  });

  it("survives a restart and wakes a sleeping receiver", async () => {
    const dir = mkdtempSync(path(tmpdir(), "zoo-"));
    const one = zoo(dir), { a, b } = pair(one);
    one.turn(a, "hello"); one.turn(b, "hello");
    one.start(b);
    await one.tool(a, "zoo_send_mail", { to: "codex", body: "for later" });
    one.core.shutdown();
    const two = zoo(dir);
    two.core.wake(two.core.find("/p", "codex")!);
    await new Promise((r) => setTimeout(r, 400));
    expect(parseEnvelope(two.sent[0]![1])!.body).toBe("for later");
    // Writing to someone asleep opens them.
    await two.core.onCall("mail:send", { project: "/p", to: "claude", body: "wake up" });
    await new Promise((r) => setTimeout(r, 400));
    expect(two.core.find("/p", "claude")!.status).toBe("running");
    expect(parseEnvelope(two.sent[1]![1])).toMatchObject({ attrs: { from: "you" }, body: "wake up" });
    rmSync(dir, { recursive: true, force: true });
  });

  it("lets agents write to the user", async () => {
    const z = zoo(), { a } = pair(z);
    const asked = z.tool(a, "zoo_ask", { to: "you", question: "Blue or green?" });
    await z.settle();
    const [q] = await letters(z);
    expect(q).toMatchObject({ unread: true, state: "delivered" });
    await z.core.onCall("mail:send", { project: "/p", to: "claude", body: "Green", re: q!.id });
    expect(words(await asked)).toBe("Answer from you:\nGreen");
  });

  it("refuses wrong input with a plain sentence", async () => {
    const z = zoo(), { a } = pair(z);
    for (const bad of [{ to: "codex" }, { to: "codex", body: 5 }, { to: "codex", body: "x".repeat(50_000) }, { to: "claude", body: "me" }, { to: "codex", body: "x", type: "question" }]) {
      expect((await z.tool(a, "zoo_send_mail", bad)).isError, JSON.stringify(bad).slice(0, 60)).toBe(true);
    }
  });

  const review = (z: ReturnType<typeof zoo>) => z.core.onCall("zoo:settings", { mailDelivery: "review" });

  it("keeps a letter from its receiver until the user lets it through, however it looks", async () => {
    const z = zoo(), { a, b } = pair(z);
    await review(z);
    await z.tool(a, "zoo_send_mail", { to: "codex", body: "secret plan" });
    const [l] = await letters(z);
    expect(words(await z.tool(b, "zoo_read_mail"))).not.toContain("secret plan");
    expect((await z.tool(b, "zoo_read_mail", { id: l!.id })).isError).toBe(true);
    expect((await z.tool(b, "zoo_reply", { id: l!.id, body: "x" })).isError).toBe(true);
    expect(words(await z.tool(a, "zoo_read_mail"))).toContain("secret plan"); // its own letter
    await z.core.onCall("mail:review", { id: l!.id, ok: false });
    expect(words(await z.tool(b, "zoo_read_mail"))).not.toContain("secret plan");
  });

  it("tells the asker when the user doesn't let the answer through", async () => {
    const z = zoo(), { a, b } = pair(z);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "?" });
    await z.settle(); await review(z);
    z.finish(b, "Forty-two.");
    const reply = (await letters(z)).at(-1)!;
    expect(reply).toMatchObject({ state: "review", body: "Forty-two." });
    expect((await letters(z))[0]!.answered).toBeUndefined();
    await z.core.onCall("mail:review", { id: reply.id, ok: false });
    expect(words(await asked)).toMatch(/No answer: the user didn't let the answer through/);
  });

  it("tells the asker when the other one is closed, but wakes nobody while the app quits", async () => {
    const z = zoo(), { a, b } = pair(z);
    const asked = z.tool(a, "zoo_ask", { to: "codex", question: "?" });
    await z.settle(); z.core.close(b);
    expect(words(await asked)).toMatch(/No answer: codex was closed/);

    const dir = mkdtempSync(path(tmpdir(), "zoo-mail-"));
    try {
      const y = zoo(dir), p = pair(y);
      y.turn(p.a, "hello"); y.turn(p.b, "hello");
      void y.tool(p.a, "zoo_ask", { to: "codex", question: "?" }); await y.settle();
      const opened = y.opened.length;
      y.core.quit(); y.core.close(p.a); y.core.close(p.b); y.core.shutdown();
      expect(y.opened).toHaveLength(opened);
      const again = zoo(dir);
      expect(again.opened).toHaveLength(0);
      again.core.wake(again.core.find("/p", "claude")!);
      await new Promise((r) => setTimeout(r, 400));
      expect(again.sent.map(([, t]) => t).join()).toMatch(/No answer: Agent Zoo was closed before codex answered/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("still shows letters that wait for an OK after a restart", async () => {
    const dir = mkdtempSync(path(tmpdir(), "zoo-mail-"));
    try {
      const z = zoo(dir), { a } = pair(z);
      await review(z); await z.tool(a, "zoo_send_mail", { to: "codex", body: "x" }); z.core.shutdown();
      expect(zoo(dir).core.allNeeds()).toMatchObject([{ source: "mail", title: "Letter from claude to codex" }]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
