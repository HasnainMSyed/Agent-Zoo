// Where the features meet: all of them together, as in the app.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { AutomationSnapshot, WorkflowRun } from "../../src/shared/automation";
import type { SideChatState } from "../../src/shared/conversation";
import { addAutomation } from "../../src/main/together/automation";
import { addConversation } from "../../src/main/together/conversation";
import { addHelpers } from "../../src/main/together/helpers";
import { addMail } from "../../src/main/together/mail";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, (c) => { addMail(c); addHelpers(c); addConversation(c); addAutomation(c); }); open.push(z); return z; };
afterEach(() => open.splice(0).forEach((z) => z.end()));

it("stops a workflow step's helpers along with the workflow", async () => {
  const z = zoo();
  const run = await z.core.onCall("auto:workflow-start", { workflowId: "starter-bug-hunt", cwd: "/p", input: "x" }) as WorkflowRun;
  const step = run.steps[0]!.sessionId!;
  await z.core.onCall("helpers:mention", { sessionId: step, handle: "codex", text: "help" });
  const helper = z.core.find("/p", "codex-2")!.sessionId!;
  expect(z.state.get(helper)!.running).toBe(true);
  await z.core.onCall("auto:workflow-stop", { runId: run.id });
  expect([z.state.get(step)!.running, z.state.get(helper)!.running]).toEqual([false, false]);
});

it("keeps a side chat out of everybody's sight and lets it start no helpers", async () => {
  const z = zoo(), main = z.core.open({ agent: "claude", cwd: "/p" }).id;
  z.turn(main, "hello");
  const side = await z.core.onCall("conv:side-open", { sessionId: main }) as SideChatState;
  expect((await z.tool(side.sideSessionId, "zoo_start_helper", { agent: "codex", task: "x" })).isError).toBe(true);
  z.turn(side.sideSessionId, "a question");
  z.core.remember(side.sideSessionId);
  expect(z.core.people("/p").map((p) => p.handle)).toEqual(["claude"]);
  await z.core.onCall("conv:side-close", { mainSessionId: main });
  expect(z.core.people("/p").map((p) => p.handle)).toEqual(["claude"]);
});

it("shows a proposed schedule with the agent that will really run it", async () => {
  const z = zoo(), id = z.core.open({ agent: "claude", cwd: "/p" }).id;
  const args = { name: "Daily", prompt: "check", kind: "daily", time: "09:00", continueSelf: true };
  expect((await z.tool(id, "zoo_schedule", { ...args, agent: "codex" })).isError).toBe(true);
  expect((await z.tool(id, "zoo_schedule", args)).isError).toBeFalsy();
  const [s] = (await z.core.onCall("auto:state", {}) as AutomationSnapshot).schedules;
  expect(s).toMatchObject({ agent: "claude", approval: "pending", target: { kind: "session", personKey: z.core.me(id)!.key } });
  // And one the user makes: the conversation decides, not the picker.
  const own = await z.core.onCall("auto:schedule-save", { name: "Mine", prompt: "x", agent: "grok", cwd: "/elsewhere", rule: { kind: "daily", hour: 9, minute: 0 }, target: s!.target });
  expect(own).toMatchObject({ agent: "claude", cwd: "/p" });
});

it("offers no message again that was sent after keeping them was switched off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-seams-"));
  try {
    const z = zoo(dir), id = z.core.open({ agent: "claude", cwd: "/p" }).id;
    z.turn(id, "hello"); await z.settle(); z.start(id);
    await z.core.onCall("zoo:enqueue", { sessionId: id, text: "later" });
    await z.core.onCall("zoo:settings", { keepQueuedMessages: false });
    z.finish(id); await z.settle();
    expect(z.sent.at(-1)).toEqual([id, "later"]);
    z.core.shutdown();
    expect(await zoo(dir).core.onCall("conv:saved-queue", {})).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
