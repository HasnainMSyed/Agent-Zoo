import { afterEach, describe, expect, it } from "vitest";
import { agents, helperMode, helperName, rank, ranks, usageWarning, type HelperState } from "../../src/shared/helpers";
import { parseEnvelope } from "../../src/shared/together";
import { addHelpers } from "../../src/main/together/helpers";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
function zoo(dir?: string) {
  const z = fakeZoo(dir, addHelpers);
  open.unshift(z);
  return z;
}
afterEach(() => open.splice(0).forEach(z => z.end()));
const state = async (z: ReturnType<typeof zoo>) => await z.core.onCall("helpers:state", {}) as HelperState;
function setup() {
  const z = zoo(), id = z.core.open({ agent: "claude", cwd: "/p" }).id;
  const mention = (sessionId = id, handle = "codex") => z.core.onCall("helpers:mention", { sessionId, handle, text: "test" });
  const finish = (child: string) => z.tool(child, "zoo_finish", { outcome: "done", summary: "ok", files: ["a.ts"] });
  return { z, id, mention, finish };
}

it("helpers go by the name they were given", async () => {
  expect(["Voice typing", "  Éditeur: UI!! ", "3d-view", "a".repeat(40)].map(helperName)).toEqual(["voice-typing", "editeur-ui", "d-view", "a".repeat(24)]);
  for (const bad of ["", "  ", "日本語", "all", "You", "Codex", "gemini-6", 5, undefined]) expect(helperName(bad)).toBeUndefined();
  const { z, id } = setup();
  const start = async (name?: string) => {
    await z.tool(id, "zoo_start_helper", { agent: "codex", task: "test", name });
    const r = (await state(z)).requests.find(x => x.phase === "approval")!;
    await z.core.onCall("helpers:decide", { id: r.id, allow: true }); await z.settle();
    return (await state(z)).helpers.at(-1)!.handle;
  };
  expect(await start("Voice typing")).toBe("voice-typing");
  expect(z.core.find("/p", "@voice-typing")).toMatchObject({ agent: "codex", title: "Voice typing", parent: "claude" });
  expect(await start("voice-typing")).toBe("voice-typing-2");
  expect(await start("codex")).toBe("codex-2");
  expect(await start()).toBe("codex-3");
  const sent = await z.tool(id, "zoo_message_helper", { handle: "@voice-typing", message: "go on" });
  expect(sent.isError).toBeFalsy();
});

describe("permission ceilings", () => {
  for (const agent of agents) for (const mode of [...Object.keys(ranks[agent]), "unknown", "constructor"]) {
    it(`${agent} ${mode} never delegates more authority`, () => {
      const max = rank(agent, mode);
      for (const target of agents) {
        const next = helperMode(target, max);
        if (next) expect(rank(target, next)).toBeLessThanOrEqual(max);
        else expect(target === "grok" && max === 0).toBe(true);
      }
    });
  }
  it("treats Gemini default as write access and Codex auto as command access", () => {
    expect(helperMode("gemini", rank("claude", "default"))).toBe("plan");
    expect(helperMode("codex", rank("gemini", "default"))).toBe("read-only");
    expect(helperMode("claude", rank("codex", "auto"))).toBe("acceptEdits");
    expect(helperMode("grok", rank("claude", "plan"))).toBeUndefined();
  });
});

it("validates requests, waits for the user, changes agent, then delivers one report", async () => {
  const { z, id, finish } = setup();
  z.start(id);
  for (const patch of [{ agent: "__proto__" }, { task: 1 }, { model: "--help" }, { effort: "\n" }, { separate: "yes" }])
    expect((await z.tool(id, "zoo_start_helper", { agent: "claude", task: "test", ...patch })).isError).toBe(true);
  const result = await z.tool(id, "zoo_start_helper", { agent: "claude", task: "check it", effort: "high" });
  expect(result.content[0]!.text).toMatch(/waiting for the user/i);
  expect(z.opened).toHaveLength(1);
  const r = (await state(z)).requests[0]!;
  await z.core.onCall("helpers:decide", { id: r.id, allow: true, agent: "codex", model: "fast" });
  expect(z.opened[1]).toMatchObject({ agent: "codex", model: "fast", effort: undefined, permissionMode: "read-only" });
  await expect(z.core.onCall("helpers:decide", { id: r.id, allow: true })).rejects.toThrow();
  const child = z.core.find("/p", "codex-2")!.sessionId!;
  expect((await finish(id)).isError).toBe(true);
  expect((await finish(child)).isError).toBeFalsy();
  z.finish(child);
  expect(z.core.queued(id).map(q => parseEnvelope(q.text)?.kind)).toEqual(["helper-report"]);
  expect(z.core.queued(id)[0]?.text).toContain("a.ts");
});

it("says so when a helper could only read", async () => {
  const { z, id } = setup();
  z.state.get(id)!.permissionMode = "default";
  const ask = async (agent: string) => (await z.tool(id, "zoo_start_helper", { agent, task: "edit it" })).content[0]!.text;
  expect(await ask("gemini")).toContain("may only read");
  z.state.get(id)!.permissionMode = "acceptEdits";
  expect(await ask("gemini")).not.toContain("may only read");
});

it("lets the user choose model and effort from what the agent offers, and nothing else", async () => {
  const { z, id } = setup();
  z.core.models = async (a) => a === "codex" ? [{ id: "astra", label: "Astra", efforts: ["low", "high"] }, { id: "sol", label: "Sol", efforts: ["low"] }] : [];
  const wrong = await z.tool(id, "zoo_start_helper", { agent: "codex", task: "test", model: "best" });
  expect(wrong.isError).toBe(true);
  expect(wrong.content[0]!.text).toContain("astra, sol");
  await z.tool(id, "zoo_start_helper", { agent: "codex", task: "test", model: "astra-high" });
  const r = (await state(z)).requests[0]!;
  expect(r).toMatchObject({ model: "astra", effort: "high" });
  await expect(z.core.onCall("helpers:decide", { id: r.id, allow: true, model: "sol", effort: "high" })).rejects.toThrow(/low/);
  await z.core.onCall("helpers:decide", { id: r.id, allow: true, model: "sol", effort: "" });
  expect(z.opened[1]).toMatchObject({ agent: "codex", model: "sol", effort: undefined });
});

it("keeps requests after a restart and sends a decline to the original caller", async () => {
  const { z, id } = setup();
  await z.tool(id, "zoo_start_helper", { agent: "gemini", task: "test" });
  z.core.shutdown();
  const b = zoo(z.dir);
  const r = (await state(b)).requests[0]!;
  await b.core.onCall("helpers:decide", { id: r.id, allow: false, reason: "later" });
  expect(b.opened[0]?.resumeId).toBe(z.state.get(id)?.nativeId);
  expect(b.sent[0]?.[1]).toContain("later");
});

it("reminds once, then reports the last answer honestly", async () => {
  const { z, id, mention } = setup();
  z.start(id);
  await mention();
  const sub = z.core.find("/p", "codex-2")!.sessionId!;
  z.finish(sub, "answer");
  await z.settle();
  expect(z.sent.filter(([i]) => i === sub)).toHaveLength(2);
  z.finish(sub);
  expect(z.core.queued(id).at(-1)?.text).toContain("ended without a report");
  expect(z.core.queued(id).at(-1)?.text).toContain("answer");
});

it("limits starts, recovers a slot on exit and stops descendants and pending messages", async () => {
  const { z, id, mention } = setup();
  await z.core.onCall("zoo:settings", { helperLimit: 1 });
  z.start(id);
  await mention(); await mention();
  expect(z.opened).toHaveLength(2);
  z.emit(z.core.find("/p", "codex-2")!.sessionId!, { kind: "exited", code: 1 });
  await z.settle();
  expect(z.opened).toHaveLength(3);
  expect(z.core.queued(id).some(q => q.text.includes("failed"))).toBe(true);
  const child = z.core.find("/p", "codex-2")!.sessionId!;
  await z.core.onCall("zoo:settings", { helperLimit: 3 });
  await mention(child);
  const grand = z.core.find("/p", "codex-3")!.sessionId!;
  z.core.enqueue(grand, "waiting", "mail");
  z.core.enqueue(grand, "keep me", "user");
  z.core.onUser(id, { kind: "interrupt" });
  expect(z.core.queued().every(q => q.source === "user")).toBe(true);
  expect(z.state.get(child)?.running).toBe(false);
  expect(z.commands).toContainEqual([grand, { kind: "interrupt" }]);
  expect(z.sent.at(-1)).toEqual([grand, "keep me"]);
});

it("reopens only the caller's own helper with the original mode", async () => {
  const { z, id, mention, finish } = setup();
  await mention();
  const sub = z.core.find("/p", "codex-2")!.sessionId!;
  await finish(sub); z.finish(sub); z.finish(id);
  z.core.shutdown();
  const b = zoo(z.dir);
  const args = { handle: "@codex-2", message: "continue", permissionMode: "full" };
  const outsider = b.core.open({ agent: "claude", cwd: "/q" }).id;
  expect((await b.tool(outsider, "zoo_message_helper", args)).isError).toBe(true);
  const caller = b.core.wake(b.core.find("/p", "claude")!);
  expect((await b.tool(caller, "zoo_message_helper", args)).isError).toBeFalsy();
  expect(b.opened.at(-1)).toMatchObject({ resumeId: z.state.get(sub)?.nativeId, permissionMode: "read-only", parent: caller });
});

it("holds agent traffic until the user continues", async () => {
  const { z, id } = setup();
  await z.core.onCall("zoo:settings", { crewLimit: 1 });
  z.core.enqueue(id, "first", "mail"); z.finish(id);
  const item = z.core.enqueue(id, "second", "helper");
  expect(item.held).toContain("without you");
  await z.core.onCall("helpers:continue", { id: item.id });
  expect(z.sent.at(-1)).toEqual([id, "second"]);
});

it("warns only for a current nearly spent window", () => {
  const usage = { agent: "codex" as const, windows: [{ label: "weekly", usedPct: 94, resetsAt: Date.now() / 1000 + 3600 }], updatedAt: Date.now() };
  expect(usageWarning({ codex: usage }, "codex")).toContain("94%");
  usage.windows[0]!.resetsAt = 1;
  expect(usageWarning({ codex: usage }, "codex")).toBeUndefined();
});

it("holds the fourth failed start and lets the user continue", async () => {
  const { z, mention, id } = setup();
  z.start(id);
  for (let i = 1; i <= 3; i++) {
    await mention();
    z.emit(z.core.find("/p", `codex-${i + 1}`)!.sessionId!, { kind: "exited", code: 1 });
  }
  await mention();
  const fourth = z.core.find("/p", "codex-5")!.sessionId!;
  const item = z.core.queued(fourth)[0]!;
  expect(item.held).toMatch(/three times/);
  await z.core.onCall("helpers:continue", { id: item.id });
  expect(z.state.get(fourth)?.running).toBe(true);
});

it("pauses deeply nested work and leaves other projects alone", async () => {
  const { z, mention, id } = setup();
  let caller = id;
  for (let i = 1; i <= 4; i++) {
    await mention(caller);
    caller = z.core.find("/p", `codex-${i + 1}`)!.sessionId!;
  }
  const item = z.core.queued(caller)[0]!;
  expect(item.held).toMatch(/deep/);
  await z.core.onCall("helpers:continue", { id: item.id });
  expect(z.state.get(caller)?.running).toBe(true);
});

it("keeps a queued report through shutdown, delivering only once", async () => {
  const { z, id, mention, finish } = setup();
  z.start(id); await mention();
  const sub = z.core.find("/p", "codex-2")!.sessionId!;
  await finish(sub); z.finish(sub);
  z.core.shutdown();
  const b = zoo(z.dir);
  const parent = b.core.wake(b.core.find("/p", "claude")!);
  await b.settle(); b.finish(parent); await b.settle();
  expect(b.sent.map(([, msg]) => parseEnvelope(msg)?.kind)).toEqual(["helper-report"]);
  b.core.close(parent);
  b.core.wake(b.core.find("/p", "claude")!);
  await b.settle();
  expect(b.sent).toHaveLength(1);
});

it("reviews the supplied context without write access in a folder without Git", async () => {
  const { z, id } = setup();
  await z.core.onCall("helpers:review", { sessionId: id, agent: "codex", question: "why", answer: "because" });
  expect(z.opened[1]?.permissionMode).toBe("read-only");
  expect(z.sent[0]?.[1]).toContain("why");
  expect(z.sent[0]?.[1]).toContain("because");
  expect(z.sent[0]?.[1]).toContain("No Git summary");
});

it("handles changes to settings, renamed helpers, and explicit mode changes", async () => {
  const { z, id, mention, finish } = setup();
  await z.core.onCall("zoo:settings", { helperLimit: 1 });
  await mention(); await mention();
  await z.core.onCall("zoo:settings", { helperLimit: 2 });
  expect(z.opened).toHaveLength(3);
  const sub = z.core.find("/p", "codex-2")!.sessionId!;
  z.core.userMode(sub, "auto");
  z.core.rename(sub, "reviewer");
  await finish(sub); z.finish(sub); z.core.close(sub);
  await mention(id, "reviewer");
  expect(z.opened.at(-1)?.permissionMode).toBe("auto");
});

it("replaces each source's needs without clearing anyone else's", async () => {
  const { z } = setup();
  z.core.needs("a", [{ id: "a", title: "a" }]);
  z.core.needs("b", [{ id: "b", title: "b" }]);
  z.core.needs("a", []);
  expect(await z.core.onCall("zoo:needs", {})).toMatchObject([{ id: "b", title: "b" }]);
});

it("a stopped helper the user told to go on can still report, once", async () => {
  const { z, id, mention, finish } = setup();
  z.start(id);
  await mention();
  const child = z.core.find("/p", "codex-2")!.sessionId!;
  z.core.onUser(child, { kind: "interrupt" }); z.finish(child, undefined, false);
  expect((await state(z)).helpers[0]!.outcome).toBe("stopped");
  z.turn(child, "Continue, sorry!");
  expect((await finish(child)).isError).toBeFalsy();
  expect((await state(z)).helpers[0]!.outcome).toBe("done");
  expect((await finish(child)).isError).toBe(true);
  expect(z.core.queued(id).map(q => parseEnvelope(q.text)?.attrs.outcome)).toEqual(["stopped", "done"]);
});

it("a helper whose turn only made way for a message isn't reported as stopped", async () => {
  const { z, id, mention, finish } = setup();
  z.start(id);
  await mention();
  const child = z.core.find("/p", "codex-2")!.sessionId!;
  const item = z.core.enqueue(child, "One more thing", "user");
  z.core.makeWay(child, item.id); await z.settle();
  expect(z.sent.at(-1)).toEqual([child, "One more thing"]);
  expect((await state(z)).helpers[0]!.outcome).toBeUndefined();
  expect(z.core.queued(id)).toEqual([]);
  expect((await finish(child)).isError).toBeFalsy(); z.finish(child);
  expect(z.core.queued(id).map(q => parseEnvelope(q.text)?.attrs.outcome)).toEqual(["done"]);
});

it("gives a helper what the user picked on the card, even in a chat that may only read, and nothing made up", async () => {
  const z = fakeZoo(undefined, addHelpers);
  const id = z.core.open({ agent: "claude", cwd: "/p", permissionMode: "plan" }).id;
  z.turn(id, "hello");
  const ask = async (agent: string) => { await z.tool(id, "zoo_start_helper", { agent, name: "x", task: "Do it" }); return (await z.core.onCall("helpers:state", {}) as HelperState).requests.at(-1)!; };
  const a = await ask("claude");
  await expect(z.core.onCall("helpers:decide", { id: a.id, allow: true, mode: "everything" })).rejects.toThrow("what it may do");
  await z.core.onCall("helpers:decide", { id: a.id, allow: true, mode: "auto" });
  await expect.poll(() => z.opened.at(-1)?.permissionMode).toBe("auto");
  const b = await ask("claude");
  await z.core.onCall("helpers:decide", { id: b.id, allow: true });
  await expect.poll(() => z.opened.length).toBe(3);
  expect(z.opened.at(-1)?.permissionMode).toBe("plan");
  // Typed by the user: their setting counts, up to what this chat may do.
  z.state.get(id)!.permissionMode = "auto";
  await z.core.onCall("helpers:mention", { sessionId: id, handle: "gemini", text: "hi", preferred: "full" });
  await expect.poll(() => z.opened.length).toBe(4);
  expect(z.opened.at(-1)?.permissionMode).toBe("auto");
  await z.settle();

  // Reports that arrive while the chat is busy come as one message.
  const subs = [...z.state.values()].map(s => s.info.id).filter(x => x !== id), before = z.sent.filter(([to]) => to === id).length;
  z.start(id);
  for (const s of subs) { await z.tool(s, "zoo_finish", { outcome: "done", summary: `Report ${s}`, files: [] }); z.finish(s); }
  z.finish(id); await z.settle();
  const got = z.sent.filter(([to]) => to === id).slice(before);
  expect(got).toHaveLength(1);
  for (const s of subs) expect(got[0]![1]).toContain(`Report ${s}`);
  z.end();
});

it("lets the lead answer a helper's question, never a permission, and takes the question back once it's answered", async () => {
  const z = fakeZoo(undefined, addHelpers);
  const id = z.core.open({ agent: "claude", cwd: "/p", permissionMode: "auto" }).id;
  z.turn(id, "hello");
  await z.tool(id, "zoo_start_helper", { agent: "gemini", name: "colours", task: "Pick colours" });
  await z.core.onCall("helpers:decide", { id: (await z.core.onCall("helpers:state", {}) as HelperState).requests[0]!.id, allow: true });
  await z.settle(); z.finish(id); await z.settle();
  const sub = [...z.state.keys()].find(x => x !== id)!;
  const ask = (n: string, question: boolean) => z.emit(sub, { kind: "permission.request", id: n, tool: "other", name: "Gemini", title: `Which blue? ${n}`, input: {}, question,
    options: question ? [{ id: "choice:a", label: "Light" }, { id: "choice:b", label: "Dark" }] : [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }] });
  const answer = (a: string) => z.tool(id, "zoo_answer_helper", { handle: "colours", answer: a });
  const last = () => z.commands.filter(([to, c]) => to === sub && c.kind === "permission").at(-1)?.[1];

  ask("p1", false); await z.settle();
  expect(z.sent.filter(([to]) => to === id).at(-1)![1]).not.toContain("p1");
  expect((await answer("allow")).isError).toBe(true);
  expect(last()).toBeUndefined();
  z.emit(sub, { kind: "permission.resolved", id: "p1", decision: "allow" });

  ask("q1", true); await z.settle();
  expect(z.sent.filter(([to]) => to === id).at(-1)![1]).toMatch(/kind="helper-question"[\s\S]*Which blue\? q1[\s\S]*1\. Light\n2\. Dark/);
  expect((await answer("Pink")).content[0]!.text).toContain("Light; Dark");
  expect((await answer("dark")).isError).toBeFalsy();
  expect(last()).toMatchObject({ id: "q1", decision: "choice:b" });
  z.emit(sub, { kind: "permission.resolved", id: "q1", decision: "choice:b" });
  expect((await answer("1")).isError).toBe(true);

  // The user was quicker while the lead was busy: it never hears of it. (It's still in the turn the first question started.)
  ask("q2", true);
  expect(z.core.queued(id).some(q => q.text.includes("q2"))).toBe(true);
  z.emit(sub, { kind: "permission.resolved", id: "q2", decision: "choice:a" });
  expect(z.core.queued(id).some(q => q.text.includes("q2"))).toBe(false);
  z.end();
});
