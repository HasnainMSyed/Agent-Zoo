import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { budgetLines, budgetNote, holdReason, useOrder, waitUntil, type Usage } from "../../src/shared/budget";
import { CREW_PAUSED, crewOf, type CrewState } from "../../src/shared/crews";
import type { Letter } from "../../src/shared/mail";
import { envelope, parseEnvelope, parseEnvelopes, type Person } from "../../src/shared/together";
import { addHelpers } from "../../src/main/together/helpers";
import { addMail } from "../../src/main/together/mail";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, (c) => { addMail(c); addHelpers(c); }); open.push(z); return z; };
afterEach(() => { vi.useRealTimers(); open.splice(0).forEach((z) => z.end()); });
type Zoo = ReturnType<typeof zoo>;
const letters = (z: Zoo) => z.core.onCall("mail:list", {}) as Promise<Letter[]>;
const crews = (z: Zoo) => z.core.onCall("crews:state", {}) as Promise<CrewState>;
const words = (r: { content: { text: string }[] }) => r.content[0]!.text;
/** Two crews in one folder: gemini with claude-2 and codex-2, and a claude with grok-2. */
function folder(z: Zoo) {
  const gemini = z.core.open({ agent: "gemini", cwd: "/p" }).id;
  const script = z.core.open({ agent: "claude", cwd: "/p", parent: gemini }).id;
  const video = z.core.open({ agent: "codex", cwd: "/p", parent: gemini }).id;
  const claude = z.core.open({ agent: "claude", cwd: "/p" }).id;
  const grok = z.core.open({ agent: "grok", cwd: "/p", parent: claude }).id;
  return { gemini, script, video, claude, grok };
}

describe("crews", () => {
  it("@all reaches the sender's crew and nobody else", async () => {
    const z = zoo(), f = folder(z);
    await z.tool(f.gemini, "zoo_send_mail", { to: "@all", body: "action" });
    expect(z.sent.map(([id]) => id).sort()).toEqual([f.script, f.video].sort());
    await z.tool(f.grok, "zoo_send_mail", { to: "@all", body: "hi" });
    expect(z.sent.slice(2).map(([id]) => id)).toEqual([f.claude]);
  });

  it("refuses letters and questions to another crew, and says who can be written to", async () => {
    const z = zoo(), f = folder(z);
    const name = z.core.me(f.claude)!.handle;
    for (const [tool, body] of [["zoo_send_mail", "body"], ["zoo_ask", "question"]] as const) {
      const r = await z.tool(f.video, tool, { to: name, [body]: "hello" });
      expect(r.isError).toBe(true);
      expect(words(r)).toMatch(/works in another crew.*You can write to: gemini, claude-2|works in another crew.*gemini/s);
    }
    expect(await letters(z)).toEqual([]);
    const list = words(await z.tool(f.video, "zoo_people"));
    expect(list).toContain("gemini's crew");
    expect(list).not.toMatch(/grok-2 \(/);
    expect(list).toContain("2 more agents are open here in other crews");
  });

  it("the user can write to anyone, and to one crew only", async () => {
    const z = zoo(), f = folder(z);
    await z.core.onCall("mail:send", { project: "/p", to: "@all", crew: "gemini", body: "well done" });
    expect(z.sent.map(([id]) => id).sort()).toEqual([f.gemini, f.script, f.video].sort());
    expect((await letters(z)).every((l) => l.crew === "gemini")).toBe(true);
  });

  it("helpers of helpers belong to the same crew", async () => {
    const z = zoo(), f = folder(z);
    const deep = z.core.open({ agent: "grok", cwd: "/p", parent: f.script }).id;
    await z.tool(deep, "zoo_send_mail", { to: "gemini", body: "found it" });
    expect(z.sent.at(-1)![0]).toBe(f.gemini);
  });

  it("the user joins and splits crews, helpers come along, and it lasts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zoo-crews-"));
    try {
      const z = zoo(dir), f = folder(z), lead = z.core.me(f.claude)!.handle;
      for (const id of Object.values(f)) z.turn(id, "hello");
      z.sent.length = 0;
      await z.core.onCall("crews:move", { project: "/p", handle: lead, crew: "claude-2" }); // naming any member is enough
      await z.tool(f.grok, "zoo_send_mail", { to: "gemini", body: "hi" });
      expect(z.sent).toHaveLength(1);
      await z.core.onCall("crews:move", { project: "/p", handle: "codex-2" });
      expect((await z.tool(f.video, "zoo_send_mail", { to: "gemini", body: "hi" })).isError).toBe(true);
      z.core.shutdown();
      const again = zoo(dir);
      expect(again.core.crews.of(again.core.find("/p", "grok-2")!)).toBe("gemini");
      expect(again.core.crews.of(again.core.find("/p", "codex-2")!)).toBe("codex-2");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("an answer still arrives after the user split the two", async () => {
    const z = zoo(), f = folder(z);
    await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "how far?" });
    await z.core.onCall("crews:move", { project: "/p", handle: "codex-2" });
    const [l] = await letters(z);
    expect((await z.tool(f.video, "zoo_reply", { id: l!.id, body: "done" })).isError).toBeFalsy();
    expect((await z.tool(f.video, "zoo_send_mail", { to: "gemini", body: "more" })).isError).toBe(true);
  });

  it("never loops, whatever the saved file says", () => {
    const p = (handle: string, parent?: string) => ({ handle, parent, project: "/p" }) as Person;
    const all = [p("a", "b"), p("b", "a"), p("c", "gone"), p("d", "gone")];
    expect(["a", "b"]).toContain(crewOf(all, {}, all[0]!));
    expect(crewOf(all, {}, all[2]!)).toBe(crewOf(all, {}, all[3]!)); // siblings stay together without their lead
  });

  it("status letters stay in the crew", async () => {
    const z = zoo(), f = folder(z);
    await z.tool(f.gemini, "zoo_send_mail", { to: "claude-2", body: "halfway", type: "status" });
    expect(words(await z.tool(f.video, "zoo_read_mail"))).toContain("halfway");
    expect(words(await z.tool(f.grok, "zoo_read_mail"))).not.toContain("halfway");
  });
});

describe("letters that arrive together", () => {
  it("share one turn, but a question gets its own", async () => {
    const z = zoo(), f = folder(z);
    z.start(f.gemini);
    await z.tool(f.script, "zoo_send_mail", { to: "gemini", body: "one" });
    await z.tool(f.video, "zoo_send_mail", { to: "gemini", body: "two" });
    void z.tool(f.script, "zoo_ask", { to: "gemini", question: "which?" });
    void z.tool(f.video, "zoo_ask", { to: "gemini", question: "when?" });
    z.finish(f.gemini); await z.settle();
    expect(z.sent.map(([, t]) => parseEnvelopes(t).map((e) => e.body))).toEqual([["one", "two"]]);
    z.finish(f.gemini); await z.settle();
    z.finish(f.gemini, "The first."); await z.settle();
    expect(z.sent.slice(1).filter(([id]) => id === f.gemini).map(([, t]) => parseEnvelopes(t).map((e) => e.body))).toEqual([["which?"], ["when?"]]);
    expect((await letters(z)).filter((l) => l.to.handle === "gemini").every((l) => l.state === "delivered")).toBe(true);
  });

  it("are read back one by one, and text that isn't all envelopes is none", () => {
    const two = [envelope("mail", { from: "a" }, "x\n</agent-zoo>\ny"), envelope("mail", { from: "b" }, "z")].join("\n\n");
    expect(parseEnvelopes(two).map((e) => e.attrs.from)).toEqual(["a", "b"]);
    expect(parseEnvelopes(`${two}\nand me`)).toEqual([]);
    expect(parseEnvelope("plain")).toBeUndefined();
    expect(parseEnvelopes("")).toEqual([]);
  });
});

describe("the pause", () => {
  it("counts per crew, and a letter to everyone once", async () => {
    const z = zoo(), f = folder(z);
    await z.core.onCall("zoo:settings", { crewLimit: 2 });
    for (const body of ["one", "two", "three"]) { await z.tool(f.gemini, "zoo_send_mail", { to: "@all", body }); for (const id of [f.script, f.video]) z.finish(id); await z.settle(); }
    expect(z.sent).toHaveLength(4); // both copies of the first two
    expect((await crews(z)).paused).toEqual([{ project: "/p", crew: "gemini", count: 2, waiting: 2 }]);
    expect(z.core.allNeeds()).toMatchObject([{ source: "crews", title: "gemini's crew has paused", pane: "mail" }]);
    await z.tool(f.grok, "zoo_send_mail", { to: "@all", body: "other crew" });
    expect(z.sent).toHaveLength(5);

    await z.core.onCall("crews:resume", { project: "/p", crew: "gemini" });
    expect(z.sent).toHaveLength(7);
    expect((await crews(z)).paused).toEqual([]);
    expect(z.core.allNeeds()).toEqual([]);
  });

  it("can be switched off for one crew, and a letter from the user starts the count again", async () => {
    const z = zoo(), f = folder(z);
    await z.core.onCall("zoo:settings", { crewLimit: 1 });
    const send = async (body: string) => { await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body }); await z.settle(); z.finish(f.video); await z.settle(); };
    await send("one"); await send("two");
    expect(z.core.queued(f.video)[0]!.held).toBe(CREW_PAUSED);
    await z.core.onCall("mail:send", { project: "/p", to: "claude-2", body: "go on" });
    z.core.pump();
    expect(z.sent.map(([, t]) => parseEnvelope(t)!.body)).toEqual(["one", "go on", "two"]);
    await z.core.onCall("crews:resume", { project: "/p", crew: "gemini", always: true });
    z.finish(f.video); await z.settle();
    for (const b of ["a", "b", "c"]) await send(b);
    expect(z.sent).toHaveLength(6);
  });

  it("keeps a limit the user chose, and raises the old default", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zoo-limit-"));
    const { writeFileSync, readdirSync } = await import("node:fs");
    try {
      const a = zoo(dir); await a.core.onCall("zoo:settings", { helperLimit: 5 }); a.core.shutdown();
      const file = join(dir, readdirSync(dir).find((f) => f.startsWith("settings"))!);
      for (const [old, now] of [[12, 30], [50, 50]] as const) {
        writeFileSync(file, JSON.stringify({ enabled: true, exchangeLimit: old }));
        const b = zoo(dir);
        expect(b.core.settings.value.crewLimit).toBe(now);
        b.core.shutdown();
        writeFileSync(file, "{}");
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("plan limits", () => {
  const now = Date.now(), at = (hours: number) => Math.round((now + hours * 3_600_000) / 1000);
  const use = (...windows: [string, number, number?][]): Usage => ({ codex: { agent: "codex", updatedAt: now, windows: windows.map(([label, usedPct, h]) => ({ label, usedPct, resetsAt: h === undefined ? undefined : at(h) })) } });

  it("waits only for a nearly spent limit that resets soon", () => {
    expect(holdReason(use(["5-hour", 96, 0.3]), "codex", now)).toMatch(/^Waits for Codex's 5-hour limit, which resets at /);
    expect(holdReason(use(["5-hour", 80, 0.3]), "codex", now)).toBeUndefined();
    expect(holdReason(use(["5-hour", 100, -0.1]), "codex", now)).toBeUndefined(); // it has reset since
    expect(holdReason(use(["Weekly", 98, 60]), "codex", now)).toBeUndefined();
    expect(holdReason(use(["Weekly", 98, 2]), "codex", now)).toMatch(/Weekly/);
    expect(holdReason(use(["5-hour", 97, 1], ["Weekly", 99, 60]), "codex", now)).toBeUndefined(); // the reset wouldn't help
    expect(holdReason(use(["5-hour", 97]), "codex", now)).toBeUndefined(); // nobody knows until when
    expect(holdReason(use(["Weekly Opus", 99, 1]), "codex", now)).toBeUndefined();
    expect(waitUntil({ codex: { ...use(["5-hour", 99, 1]).codex!, billing: "api_key" } }, "codex", now)).toBeUndefined();
    expect(holdReason({}, "codex", now)).toBeUndefined();
  });

  it("tells agents in words", () => {
    expect(budgetNote(use(["5-hour", 96, 0.3]), "codex", true, now)).toMatch(/in 18 minutes\)\. New work waits/);
    expect(budgetNote(use(["Weekly", 96, 60]), "codex", true, now)).toMatch(/only resets .+, in 2 days 12 hours\. Pick another agent/);
    expect(budgetNote(use(["Weekly", 20, 60]), "codex", true, now)).toBeUndefined();
    expect(budgetLines(use(["5-hour", 80, 0.3], ["Weekly", 13, 163]), now)).toContainEqual(expect.stringMatching(/^codex: 5-hour 80% used \(resets .*\d:\d\d.*, in 18 minutes\), Weekly 13% used \(resets \w{3}.*\d:\d\d.*, in 6 days 19 hours\)$/));
    expect(budgetLines({}, now)).toContain("grok: not known");
  });

  it("puts whoever would lose the most first, and whoever is running out last", () => {
    const all = (o: Record<string, [string, number, number?][]>) => Object.fromEntries(Object.entries(o).map(([a, w]) => [a, { ...use(...w).codex!, agent: a }])) as Usage;
    const week = all({ claude: [["5-hour", 11, 4.4], ["Weekly", 32, 14.9]], codex: [["5-hour", 0, 5], ["Weekly", 0, 167]], grok: [["Weekly", 63, 73]], gemini: [["5-hour", 0, 4.9], ["Weekly", 28, 91]] });
    expect(useOrder(week, now)).toEqual([
      "claude: use it first and a lot, 68% of its week expires in 14 hours 54 minutes",
      "gemini: more left than its week needs, use it freely", "codex: on pace", "grok: ahead of its week, keep it for what it does best"]);
    // The 5-hour limit comes before the week.
    week.claude!.windows[0]!.usedPct = 90;
    expect(useOrder(week, now).at(-1)).toBe("claude: only 10% of its 5 hours left for 4 hours 24 minutes, so short tasks until then, and after that a lot: 68% of its week expires in 14 hours 54 minutes");
    week.claude!.windows[0]!.usedPct = 97;
    expect(useOrder(week, now).at(-1)).toMatch(/^claude: nearly used up, free again .+, in 4 hours 24 minutes$/);
    // Hardly anything left isn't worth a hurry, and an old reading of a week that's over counts as a new week.
    expect(useOrder(use(["Weekly", 90, 2]), now)).toEqual(["codex: on pace"]);
    expect(useOrder(use(["Weekly", 90, -1]), now)).toEqual(["codex: on pace"]);
    expect(useOrder(use(["5-hour", 20, 1]), now)).toEqual(["codex: on pace"]);
    expect(useOrder({ codex: { ...use(["Weekly", 5, 9]).codex!, billing: "api_key" } }, now)).toEqual([]);
  });

  it("holds agents' work until the reset, but not the user's, urgent letters or reports being finished", async () => {
    const z = zoo(), f = folder(z);
    let usage = use(["5-hour", 97, 1]);
    z.core.usage = () => usage;
    const r = words(await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "big task" }));
    expect(r).toMatch(/Codex has nearly used up its 5-hour limit.*delivered after that/);
    expect(z.sent).toEqual([]);
    expect(z.core.allNeeds()).toEqual([]); // it sorts itself out
    await z.core.onCall("mail:send", { project: "/p", to: "codex-2", body: "from the user" });
    expect(z.sent.map(([, t]) => parseEnvelope(t)!.body)).toEqual(["from the user"]);
    await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "STOP", urgent: true }); await z.settle();
    expect(parseEnvelope(z.sent.at(-1)![1])!.body).toBe("STOP");
    z.finish(f.video); await z.settle();
    expect(z.sent).toHaveLength(2);
    usage = use(["5-hour", 97, -0.01]);
    z.core.pump();
    expect(parseEnvelope(z.sent.at(-1)![1])!.body).toBe("big task");
  });

  it("can be sent anyway, and switched off", async () => {
    const z = zoo(), f = folder(z);
    z.core.usage = () => use(["5-hour", 97, 1]);
    await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "one" });
    await z.core.onCall("helpers:continue", { id: z.core.queued(f.video)[0]!.id });
    expect(z.sent).toHaveLength(1);
    z.finish(f.video);
    await z.core.onCall("zoo:settings", { limitWaits: false });
    await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "two" });
    expect(z.sent).toHaveLength(2);
  });

  it("starts a helper the user asked for, and holds one an agent asked for", async () => {
    const z = zoo(), lead = z.core.open({ agent: "claude", cwd: "/p", permissionMode: "acceptEdits" }).id;
    z.core.usage = () => use(["5-hour", 97, 1]);
    await z.core.onCall("helpers:mention", { sessionId: lead, handle: "codex", text: "mine" }); await z.settle();
    expect(z.sent.map(([, t]) => parseEnvelope(t)!.body.split("\n")[0])).toEqual(["mine"]);
    const r = words(await z.tool(lead, "zoo_start_helper", { agent: "codex", task: "theirs" }));
    expect(r).toMatch(/nearly used up/);
    const state = await z.core.onCall("helpers:state", {}) as { requests: { id: string }[] };
    await z.core.onCall("helpers:decide", { id: state.requests[0]!.id, allow: true }); await z.settle();
    const helper = z.core.find("/p", "codex-3")!.sessionId!;
    expect(z.core.queued(helper)[0]!.held).toMatch(/^Waits for Codex/);
  });

  it("reads old numbers again, but not on every look", async () => {
    const z = zoo(), read: string[] = [];
    z.core.usage = () => ({ codex: { agent: "codex", updatedAt: Date.now(), windows: [] } });
    z.core.readUsage = async (a) => { read.push(a); };
    await z.core.freshUsage(); await z.core.freshUsage();
    expect(read).toEqual(["claude", "grok", "gemini"]);
  });
});

describe("a message that can't wait", () => {
  const cuts = (z: Zoo) => z.commands.filter(([, c]) => c.kind === "interrupt").length;
  const step = (z: Zoo, id: string, tool: string) => z.emit(id, { kind: "tool.started", id: tool, tool: "edit", name: "Edit", title: "a.ts", input: {} } as never);
  const done = (z: Zoo, id: string, tool: string) => z.emit(id, { kind: "tool.finished", id: tool, ok: true, result: { kind: "text", text: "" } } as never);

  it("lets every running step finish first, for urgent letters and for Send now", async () => {
    const z = zoo(), f = folder(z);
    z.start(f.video); step(z, f.video, "t1"); step(z, f.video, "t2");
    await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body: "STOP", urgent: true });
    expect(cuts(z)).toBe(0);
    done(z, f.video, "t1"); await z.settle();
    expect(cuts(z)).toBe(0);
    done(z, f.video, "t2"); await z.settle();
    expect(cuts(z)).toBe(1);
    expect(parseEnvelope(z.sent.at(-1)![1])!.body).toBe("STOP");
  });

  it("doesn't cut in at all when the message was taken back", async () => {
    const z = zoo(), f = folder(z);
    z.start(f.video); step(z, f.video, "t1");
    const item = z.core.enqueue(f.video, "now please", "user");
    z.core.makeWay(f.video, item.id);
    z.core.unqueue(item.id);
    done(z, f.video, "t1"); await z.settle();
    expect(cuts(z)).toBe(0);
  });

  it("cuts in at once between steps", () => {
    const z = zoo(), f = folder(z);
    z.start(f.video); step(z, f.video, "t1"); done(z, f.video, "t1");
    const item = z.core.enqueue(f.video, "now", "user");
    z.core.makeWay(f.video, item.id);
    expect(cuts(z)).toBe(1);
  });
});

describe("urgent letters", () => {
  it("don't wait for the user's OK or a paused crew, but an agent only gets a few", async () => {
    const z = zoo(), f = folder(z);
    await z.core.onCall("zoo:settings", { mailDelivery: "review", crewLimit: 1 });
    const send = async (body: string) => { const r = words(await z.tool(f.gemini, "zoo_send_mail", { to: "codex-2", body, urgent: true })); await z.settle(); z.finish(f.video); await z.settle(); return r; };
    for (const b of ["one", "two", "three"]) expect(await send(b)).not.toMatch(/ordinary letter/);
    expect(z.sent).toHaveLength(3);
    expect(await send("four")).toMatch(/ordinary letter/);
    expect(z.sent).toHaveLength(3);
    expect((await letters(z)).at(-1)).toMatchObject({ body: "four", state: "review" });
  });
});
