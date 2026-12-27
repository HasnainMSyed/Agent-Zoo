import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseEnvelope } from "../../src/shared/together";
import { addConversation, buildHandoff, createTranscriptState, recordTranscriptEvent } from "../../src/main/together/conversation";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, addConversation); open.push(z); return z; };
afterEach(() => open.splice(0).forEach((z) => z.end()));

describe("queue: send now, terminal view, and persistence across restarts", () => {
  it("Send now interrupts the current turn and delivers the chosen queued message first", async () => {
    const z = zoo();
    const s = z.core.open({ agent: "claude", cwd: "/proj" });
    z.start(s.id);
    const first = z.core.enqueue(s.id, "first queued", "user");
    const urgent = z.core.enqueue(s.id, "urgent message", "user");
    expect(z.sent).toEqual([]);

    await z.core.onCall("conv:send-now", { sessionId: s.id, id: urgent.id });
    await z.settle();

    expect(z.commands.some(([id, cmd]) => id === s.id && cmd.kind === "interrupt")).toBe(true);
    expect(z.sent).toEqual([[s.id, "urgent message"]]);
    expect(z.core.queued(s.id).map((q) => q.id)).toEqual([first.id]);
  });

  it("holds messages while a session is in the Terminal view and delivers them on return to Chat", async () => {
    const z = zoo();
    const s = z.core.open({ agent: "codex", cwd: "/proj" });
    z.state.get(s.id)!.view = "terminal";
    z.core.enqueue(s.id, "wait for chat", "user");
    expect(z.sent).toEqual([]);

    z.state.get(s.id)!.view = "gui";
    z.emit(s.id, { kind: "view", view: "gui" });
    await z.settle();
    expect(z.sent).toEqual([[s.id, "wait for chat"]]);
  });

  it("does not allow editing messages from other agents", async () => {
    const z = zoo();
    const s = z.core.open({ agent: "claude", cwd: "/proj" });
    z.start(s.id);
    const mail = z.core.enqueue(s.id, "from colleague", "mail");
    const user = z.core.enqueue(s.id, "from user", "user");

    await z.core.onCall("zoo:queue-edit", { id: mail.id, text: "tampered" });
    await z.core.onCall("zoo:queue-edit", { id: user.id, text: "edited user" });
    expect(z.core.queued(s.id).find((q) => q.id === mail.id)?.text).toBe("from colleague");
    expect(z.core.queued(s.id).find((q) => q.id === user.id)?.text).toBe("edited user");
  });

  it("saves queued USER messages across app close and offers them back on reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zoo-q-"));
    try {
      const a = zoo(dir);
      const s = a.core.open({ agent: "claude", cwd: "/proj" });
      a.turn(s.id, "initial message", "initial reply");
      const key = a.core.me(s.id)!.key!;
      const nativeId = key.slice("claude:".length);

      a.start(s.id);
      a.core.enqueue(s.id, "dont lose this", "user");
      a.core.enqueue(s.id, "also keep this", "user");
      a.core.enqueue(s.id, "agent mail not persisted", "mail");

      // Simulate app closing.
      a.core.close(s.id);
      a.core.shutdown();

      // Reopen on a fresh ZooCore pointing at the same data folder.
      const b = zoo(dir);
      const s2 = b.core.open({ agent: "claude", cwd: "/proj", resumeId: nativeId });
      const offered = await b.core.onCall("conv:saved-queue", { sessionId: s2.id }) as any[];
      expect(offered.map((x) => x.text)).toEqual(["dont lose this", "also keep this"]);

      // Dismiss one, restore the other.
      await b.core.onCall("conv:dismiss-queue", { sessionId: s2.id, ids: [offered[1]!.id] });
      await b.core.onCall("conv:restore-queue", { sessionId: s2.id });
      expect(b.sent).toEqual([[s2.id, "dont lose this"]]);
      expect(await b.core.onCall("conv:saved-queue", { sessionId: s2.id })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("handoff builder and switching agents mid-conversation", () => {
  it("includes requests, answers, files changed, commands with outcome, plan, open questions, and bounds size with an omission note", () => {
    const tr = createTranscriptState();
    for (let i = 1; i <= 12; i++) {
      recordTranscriptEvent(tr, { kind: "user.message", id: `u${i}`, text: `Request ${i}: ${"detail ".repeat(40)}` });
      recordTranscriptEvent(tr, { kind: "tool.started", id: `e${i}`, tool: "edit", name: "Edit", title: `src/file${i}.ts`, input: { file_path: `src/file${i}.ts` } });
      recordTranscriptEvent(tr, { kind: "tool.finished", id: `e${i}`, ok: true, result: { kind: "edit", filePath: `src/file${i}.ts`, hunks: [{ oldStart: 1, newStart: 1, lines: ["+new line", "-old line"] }] } });
      recordTranscriptEvent(tr, { kind: "tool.started", id: `c${i}`, tool: "shell", name: "Bash", title: "npm test", input: { command: `npm test -- file${i}` } });
      recordTranscriptEvent(tr, { kind: "tool.finished", id: `c${i}`, ok: i % 2 === 0, result: { kind: "shell", stdout: i % 2 === 0 ? "all passed" : "", stderr: i % 2 === 0 ? "" : "assertion failed" } });
      recordTranscriptEvent(tr, { kind: "message.done", id: `a${i}`, text: `Answer ${i}: ${"explanation ".repeat(45)}${i === 12 ? "\nShould we also migrate the old config?" : ""}` });
    }
    recordTranscriptEvent(tr, { kind: "plan.updated", items: [{ text: "Write parser", status: "done" }, { text: "Add tests", status: "active" }] });

    const res = buildHandoff(tr, { fromAgent: "claude", fromHandle: "claude", fromTitle: "Refactor", cwd: "/proj", maxChars: 4500 });
    expect(res.body.length).toBeLessThanOrEqual(4500);
    expect(res.omitted).toMatch(/left out|shortened/i);
    expect(res.body).toContain("## Current plan");
    expect(res.body).toContain("Add tests");
    expect(res.body).toContain("## Files changed");
    expect(res.body).toContain("src/file12.ts");
    expect(res.body).toContain("## Commands run");
    expect(res.body).toContain("failed");
    expect(res.body).toContain("## Open questions");
    expect(res.body).toContain("Should we also migrate the old config?");
    // Newest turn is kept in full while older turns are shortened or dropped.
    expect(res.body).toContain("Request 12:");
    expect(res.body).toContain("Answer 12:");
  });

  it("switches to another agent with a handoff envelope, normal permissions, bidirectional links, and stop-first handling", async () => {
    const z = zoo();
    const orig = z.core.open({ agent: "claude", cwd: "/proj", permissionMode: "bypassPermissions", title: "Fix login" });
    z.turn(orig.id, "Fix the auth bug", "I updated auth.ts.");
    z.start(orig.id);

    // Refuses while running unless stopFirst is set.
    await expect(z.core.onCall("conv:switch", { sessionId: orig.id, agent: "codex" })).rejects.toThrow(/Wait for the current turn/i);

    const switched = await z.core.onCall("conv:switch", { sessionId: orig.id, agent: "codex", stopFirst: true }) as { sessionId: string; link: any };
    expect(z.core.isOpen(orig.id)).toBe(true); // original stays untouched
    expect(z.core.isOpen(switched.sessionId)).toBe(true);

    // New session must NOT carry over bypassPermissions.
    const openedCodex = z.opened.find((o) => o.agent === "codex")!;
    expect(openedCodex.permissionMode).toBeUndefined();
    expect(openedCodex.cwd).toBe("/proj");

    // Handoff envelope was sent to the new session.
    const sentToNew = z.sent.find(([id]) => id === switched.sessionId)!;
    const env = parseEnvelope(sentToNew[1])!;
    expect(env.kind).toBe("handoff");
    expect(env.attrs.fromAgent).toBe("claude");
    expect(env.body).toContain("Fix the auth bug");
    expect(env.body).toContain("I updated auth.ts.");

    // Bidirectional links connect both sessions.
    const origLinks = await z.core.onCall("conv:links", { sessionId: orig.id }) as any[];
    const newLinks = await z.core.onCall("conv:links", { sessionId: switched.sessionId }) as any[];
    expect(origLinks).toHaveLength(1);
    expect(newLinks).toHaveLength(1);
    expect(origLinks[0].to.sessionId).toBe(switched.sessionId);
    expect(newLinks[0].from.sessionId).toBe(orig.id);

    // Opening the linked session returns the open id or wakes it if asleep.
    const origKey = z.core.me(orig.id)!.key!;
    z.core.close(orig.id);
    const woken = await z.core.onCall("conv:open-linked", { key: origKey, sessionId: orig.id }) as { sessionId: string };
    expect(z.core.isOpen(woken.sessionId)).toBe(true);
  });
});

describe("side chat", () => {
  it("forks Claude/Codex/Gemini in plan or read-only mode, uses handoff + warning for Grok, and closes or keeps properly", async () => {
    const z = zoo();
    const claude = z.core.open({ agent: "claude", cwd: "/proj" });
    z.turn(claude.id, "Main question", "Main answer");
    const codex = z.core.open({ agent: "codex", cwd: "/proj" });
    z.turn(codex.id, "Codex question", "Codex answer");
    const gemini = z.core.open({ agent: "gemini", cwd: "/proj" });
    z.turn(gemini.id, "Gemini question", "Gemini answer");
    const grok = z.core.open({ agent: "grok", cwd: "/proj" });
    z.turn(grok.id, "Grok question", "Grok answer");

    const sClaude = await z.core.onCall("conv:side-open", { sessionId: claude.id }) as any;
    expect(sClaude).toMatchObject({ agent: "claude", mode: "plan", method: "fork" });
    expect(z.opened.at(-1)).toMatchObject({ agent: "claude", fork: true, permissionMode: "plan", sideChat: true });

    const sCodex = await z.core.onCall("conv:side-open", { sessionId: codex.id }) as any;
    expect(sCodex).toMatchObject({ agent: "codex", mode: "read-only", method: "fork" });
    expect(z.opened.at(-1)).toMatchObject({ agent: "codex", fork: true, permissionMode: "read-only", sideChat: true });

    const sGemini = await z.core.onCall("conv:side-open", { sessionId: gemini.id }) as any;
    expect(sGemini).toMatchObject({ agent: "gemini", mode: "plan", method: "fork" });
    expect(z.opened.at(-1)).toMatchObject({ agent: "gemini", fork: true, permissionMode: "plan", sideChat: true });

    // Grok uses handoff instead of fork and warns about no read-only mode.
    const sGrok = await z.core.onCall("conv:side-open", { sessionId: grok.id }) as any;
    expect(sGrok).toMatchObject({ agent: "grok", mode: "unrestricted", method: "handoff" });
    expect(sGrok.warning).toMatch(/read-only/i);
    expect(z.opened.at(-1)!.fork).toBeUndefined();

    // Asking a side question on Grok sends the handoff + side question in a single turn.
    await z.core.onCall("conv:side-send", { mainSessionId: grok.id, text: "Explain line 10?" });
    const grokSent = z.sent.find(([id]) => id === sGrok.sideSessionId)!;
    const grokEnv = parseEnvelope(grokSent[1])!;
    expect(grokEnv.kind).toBe("handoff");
    expect(grokEnv.body).toContain("Grok question");
    expect(grokEnv.body).toContain("Explain line 10?");

    // Closing side chat closes its session.
    await z.core.onCall("conv:side-close", { mainSessionId: claude.id });
    expect(z.core.isOpen(sClaude.sideSessionId)).toBe(false);

    // Keeping side chat leaves it open as a normal session even if main session closes.
    const kept = await z.core.onCall("conv:side-keep", { mainSessionId: codex.id }) as { sessionId: string };
    expect(kept.sessionId).toBe(sCodex.sideSessionId);
    expect(z.state.get(kept.sessionId)!.info.sideChat).toBe(false);
    z.core.close(codex.id);
    expect(z.core.isOpen(kept.sessionId)).toBe(true);
  });
});
