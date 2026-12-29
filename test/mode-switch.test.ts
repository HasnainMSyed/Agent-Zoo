// A new approval mode has to count for the task that is running, without the user stopping anything.
import { expect, it } from "vitest";
import type { AgentEvent, AgentId, SessionCommand } from "../src/shared/events";
import { SessionManager } from "../src/main/session-manager";
import { whenToSwitch } from "../src/main/mode-switch";

const settle = () => new Promise((r) => setTimeout(r, 5));

function working(agent: AgentId, mode: string) {
  const told: AgentEvent[] = [], did: string[] = [];
  const m = new SessionManager({ event: (_id, e) => told.push(e), termData: () => {}, limits: () => {} });
  let emit: (e: AgentEvent) => void = () => {};
  const entry: any = {
    info: { id: "s", agent, cwd: "/", title: "t" }, view: "gui", gen: 0, running: false, exited: false, asks: new Set(), steps: new Set(),
    permissionMode: mode, codexAccessOverride: agent === "codex" ? mode : undefined,
    agent: {
      interrupt() { did.push("pause"); for (const id of [...entry.asks]) emit({ kind: "permission.resolved", id, decision: "deny" }); emit({ kind: "turn.done", ok: false, error: "Stopped" }); },
      send(text: string) { did.push(`send ${text}`); emit({ kind: "user.message", id: "m", text }); emit({ kind: "turn.started" }); },
      respond(id: string, d: string) { did.push(`${d} ${id}`); emit({ kind: "permission.resolved", id, decision: d as "allow" }); },
      query: async (_s: string, p: { mode: string }) => ({ mode: p.mode }),
    },
  };
  (m as any).sessions.set("s", entry);
  emit = (m as any).emitFor(entry);
  emit({ kind: "turn.started" });
  return {
    told, did, entry, emit, m,
    to: (next: string) => m.query("s", "set_permission_mode", { mode: next }),
    tool: (id: string) => emit({ kind: "tool.started", id, tool: "shell", name: "Bash", title: id, input: {} }),
    done: (id: string) => emit({ kind: "tool.finished", id, ok: true, result: { kind: "text", text: "" } }),
    ask: (id: string, question = false) => emit({ kind: "permission.request", id, tool: "shell", name: "Bash", title: id, input: {}, question, options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }] }),
    kinds: () => told.map((e) => e.kind),
  };
}

it("knows when a running turn has to be carried on", () => {
  expect(whenToSwitch("gemini", "accept-edits", "auto")).toBe("ask");
  expect(whenToSwitch("gemini", "auto", "default")).toBe("soon");
  expect(whenToSwitch("gemini", "full", "default")).toBe("never");
  expect(whenToSwitch("gemini", "default", "full")).toBe("never");
  expect(whenToSwitch("gemini", "plan", "full")).toBe("soon");
  expect(whenToSwitch("codex", "full", "read-only")).toBe("soon");
  expect(whenToSwitch("codex", "auto", "auto")).toBe("never");
  expect(whenToSwitch("claude", "default", "plan")).toBe("never");
});

it("more freedom: carries on at the next approval, as one turn, without showing it", async () => {
  const w = working("gemini", "accept-edits");
  w.tool("a"); await w.to("auto"); w.done("a"); await settle();
  expect(w.did).toEqual([]); // nothing needed yet
  w.tool("b"); w.ask("p"); await settle();
  expect(w.did[0]).toBe("pause");
  expect(w.did[1]).toMatch(/"Auto".*carry on/);
  expect(w.kinds()).not.toContain("turn.done");
  expect(w.kinds()).not.toContain("permission.request");
  expect(w.kinds()).not.toContain("user.message");
  expect(w.told.find((e) => e.kind === "notice")).toMatchObject({ text: 'Now in "Auto". Gemini carries on.' });
  expect(w.told.some((e) => e.kind === "tool.finished" && e.id === "b")).toBe(true); // nothing left spinning
  w.tool("c"); w.ask("p2"); await settle();
  expect(w.did).toHaveLength(2); // only once
  expect(w.kinds()).toContain("permission.request");
});

it("an approval already on screen counts too", async () => {
  const w = working("codex", "read-only");
  w.tool("a"); w.ask("p"); await w.to("auto"); await settle();
  expect(w.did.map((d) => d.split(" ")[0])).toEqual(["pause", "send"]);
});

it("less freedom: waits for the step in progress, not for an approval", async () => {
  const w = working("codex", "full");
  w.tool("a"); await w.to("read-only"); await settle();
  expect(w.did).toEqual([]);
  w.done("a"); await settle();
  expect(w.did.map((d) => d.split(" ")[0])).toEqual(["pause", "send"]);
});

it("full access answers what is waiting and what comes, but never a question", async () => {
  const w = working("codex", "auto");
  w.ask("p"); w.ask("q", true); await w.to("full");
  expect(w.did).toEqual(["allow p"]);
  w.ask("p2"); w.ask("q2", true);
  expect(w.did).toEqual(["allow p", "allow p2"]);
  expect(w.told.filter((e) => e.kind === "permission.request").map((e) => (e as { id: string }).id)).toEqual(["p", "q", "q2"]);
});

it("switching back, a turn that ends by itself, and Stop all leave nothing behind", async () => {
  const back = working("gemini", "default");
  await back.to("auto"); await back.to("default"); back.ask("p"); await settle();
  expect(back.did).toEqual([]);
  const over = working("gemini", "default");
  await over.to("auto"); over.emit({ kind: "turn.done", ok: true }); await settle();
  expect(over.did).toEqual([]);
  expect(over.entry.running).toBe(false);
  const stop = working("gemini", "auto");
  stop.tool("a"); await stop.to("default"); stop.m.command("s", { kind: "interrupt" } as SessionCommand); await settle();
  expect(stop.did).toEqual(["pause"]);
  expect(stop.told.at(-1)).toMatchObject({ kind: "turn.done", error: "Stopped" });
});
