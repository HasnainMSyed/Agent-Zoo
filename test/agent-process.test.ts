import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import type { AgentEvent } from "../src/shared/events";
import { apply, newSession } from "../src/renderer/src/state";
import { GeminiSession } from "../src/main/adapters/gemini";
import { AgentProcess } from "../src/main/adapters/process";

// Runs a real child process (test/fake-acp-agent.mjs), because these are the cases where processes misbehave.
const FAKE = join(__dirname, "fake-acp-agent.mjs");
const open: GeminiSession[] = [];
function start(mode = "", resume?: string) {
  const events: AgentEvent[] = [];
  const session = new GeminiSession(process.cwd(), (e) => events.push(e), resume, {}, process.execPath, [FAKE, mode]);
  open.push(session);
  const until = async (kind: AgentEvent["kind"], count = 1) => {
    for (let i = 0; i < 400 && events.filter((e) => e.kind === kind).length < count; i++) await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.kind === kind).length, `${count} × ${kind} in ${JSON.stringify(events)}`).toBeGreaterThanOrEqual(count);
  };
  return { session, events, until, kinds: () => events.map((e) => e.kind) };
}
afterEach(() => { open.splice(0).forEach((s) => s.close()); });

describe("a live agent process", () => {
  it("keeps a message that contains unusual line separators whole", async () => {
    const a = start();
    a.session.send("hi");
    await a.until("turn.done");
    expect(a.events.find((e) => e.kind === "message.done")).toMatchObject({ text: "one\u2028two é" });
  });

  it("asks in the ordinary modes, and answers by itself in full access until that's switched off", async () => {
    const a = start();
    const asked = () => a.events.filter((e) => e.kind === "permission.request").length;
    await a.session.query("set_permission_mode", { mode: "full" });
    a.session.send("ask");
    await a.until("turn.done");
    expect(asked()).toBe(0);
    expect(a.events.find((e) => e.kind === "message.done")).toMatchObject({ text: "answer: selected" });
    await a.session.query("set_permission_mode", { mode: "accept-edits" });
    a.session.send("ask");
    await a.until("permission.request");
    expect(asked()).toBe(1);
  });

  it("reports a crash once, with its reason, and never throws when written to afterwards", async () => {
    const a = start();
    a.session.send("crash");
    await a.until("exited");
    expect(a.events.filter((e) => e.kind === "error")).toEqual([{ kind: "error", message: "boom" }]);
    expect(a.events.find((e) => e.kind === "exited")).toEqual({ kind: "exited", code: 3 });
    a.session.interrupt();
    a.session.send("still there?");
    await a.until("turn.done", 2);
  });

  it("says so when the agent isn't installed", async () => {
    const events: AgentEvent[] = [];
    new GeminiSession(process.cwd(), (e) => events.push(e), undefined, {}, "no-such-agent-zoo-cli", []);
    for (let i = 0; i < 100 && !events.some((e) => e.kind === "exited"); i++) await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([{ kind: "error", message: expect.stringContaining("Couldn't start Gemini") }, { kind: "exited", code: 1 }]);
  });

  it("blames the folder, not the agent, when the folder is gone", async () => {
    const events: AgentEvent[] = [];
    new GeminiSession("/no/such/folder", (e) => events.push(e), undefined, {}, process.execPath, [FAKE]);
    for (let i = 0; i < 100 && !events.some((e) => e.kind === "exited"); i++) await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([{ kind: "error", message: expect.stringContaining("folder can't be found: /no/such/folder") }, { kind: "exited", code: 1 }]);
  });

  it("closes a session that can't open, and points to signing in", async () => {
    const a = start("refuse");
    a.session.send("hi");
    await a.until("exited");
    expect(a.events.filter((e) => e.kind === "error")).toEqual([{ kind: "error", message: "Gemini didn't start a session: Authentication required. You can sign in from Settings → Accounts." }]);
    expect(a.events.find((e) => e.kind === "turn.done")).toMatchObject({ ok: false });
  });

  it("cancels an open approval when the turn is stopped", async () => {
    const a = start();
    a.session.send("ask");
    await a.until("permission.request");
    a.session.interrupt();
    await a.until("turn.done");
    expect(a.events.find((e) => e.kind === "permission.resolved")).toMatchObject({ decision: "deny" });
    expect(a.events.find((e) => e.kind === "message.done")).toMatchObject({ text: "answer: cancelled" });
  });

  it("doesn't send a message that was stopped before the conversation opened", async () => {
    const a = start();
    a.session.send("ignore");
    a.session.interrupt();
    expect(a.events.at(-1)).toEqual({ kind: "turn.done", ok: false, error: "Stopped" });
    await a.until("models");
    await new Promise((r) => setTimeout(r, 100));
    expect(a.kinds()).not.toContain("message.delta");
  });

  it("shows a message sent while an old conversation is still loading after its history", async () => {
    const a = start("", "s1");
    a.session.send("next");
    await a.until("turn.done");
    const shown = a.kinds().filter((k) => k === "history" || k === "user.message");
    expect(shown).toEqual(["history", "user.message"]);
    expect(a.events.find((e) => e.kind === "history")).toMatchObject({ events: [{ kind: "user.message", text: "earlier" }] });
  });

  it("gives work the agent carries on with by itself a turn of its own", async () => {
    const a = start();
    a.session.send("later");
    await a.until("turn.done", 2);
    expect(a.events.filter((e) => e.kind === "message.done").map((e) => (e as { text: string }).text)).toEqual(["one\u2028two é", "and another thing"]);
  }, 10_000);

  it("stops an agent that ignores being asked to quit", async () => {
    const code = await new Promise((resolve) => {
      const p = new AgentProcess("Fake", process.execPath, [FAKE, "stubborn"], process.cwd(), { message: () => {}, exit: resolve });
      setTimeout(() => p.close(100), 300);
    });
    expect(code).toBe(0); // asked for, so not a failure
  }, 10_000);
});

describe("the transcript when a turn is cut short", () => {
  it("leaves nothing running or waiting", () => {
    let s = newSession({ id: "x", agent: "gemini", cwd: "/", title: "t" });
    for (const e of [
      { kind: "turn.started" },
      { kind: "tool.started", id: "t", tool: "shell", name: "run", title: "run", input: {} },
      { kind: "permission.request", id: "p", tool: "shell", name: "Gemini", title: "ls", input: {}, options: [] },
      { kind: "turn.done", ok: false, error: "Stopped" },
    ] as AgentEvent[]) s = apply(s, e);
    expect(s.items.find((i) => i.type === "tool")).toMatchObject({ ok: false });
    expect(s.items.find((i) => i.type === "permission")).toMatchObject({ decision: "deny" });
    expect(s.running).toBe(false);
  });
});
