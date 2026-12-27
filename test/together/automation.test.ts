import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnvelope } from "../../src/shared/together";
import type { AutomationSnapshot, ScheduleItem, WorkflowRun } from "../../src/shared/automation";
import { addAutomation, computeNextRun, expandStepPrompt, formatPreviousOutput } from "../../src/main/together/automation";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, addAutomation); open.push(z); return z; };
afterEach(() => {
  open.splice(0).forEach((z) => z.end());
  vi.useRealTimers();
});

describe("schedule timing (local wall clock, weekdays, DST safety)", () => {
  it("computes once, interval, daily and weekday times accurately", () => {
    const friMorning = new Date(2026, 2, 6, 8, 0, 0, 0).getTime(); // Fri Mar 6 2026 08:00 local
    expect(computeNextRun({ kind: "once", at: friMorning + 60_000 }, friMorning)).toBe(friMorning + 60_000);
    expect(computeNextRun({ kind: "once", at: friMorning - 1000 }, friMorning)).toBeUndefined();
    expect(computeNextRun({ kind: "interval", every: 15, unit: "minutes" }, friMorning)).toBe(friMorning + 15 * 60_000);
    expect(computeNextRun({ kind: "interval", every: 2, unit: "hours" }, friMorning)).toBe(friMorning + 2 * 3_600_000);

    // Daily at 09:30 -> same day 09:30.
    const dailySame = new Date(computeNextRun({ kind: "daily", hour: 9, minute: 30 }, friMorning)!);
    expect([dailySame.getFullYear(), dailySame.getMonth(), dailySame.getDate(), dailySame.getHours(), dailySame.getMinutes()]).toEqual([2026, 2, 6, 9, 30]);

    // Weekdays at 07:30 from Fri 08:00 -> jumps over Sat & Sun to Mon Mar 9 07:30.
    const nextWeekday = new Date(computeNextRun({ kind: "weekdays", hour: 7, minute: 30 }, friMorning)!);
    expect([nextWeekday.getDay(), nextWeekday.getDate(), nextWeekday.getHours(), nextWeekday.getMinutes()]).toEqual([1, 9, 7, 30]);
  });

  it("keeps local wall-clock time across spring-forward and never double-fires on the same calendar day", () => {
    // US spring-forward day is Sun Mar 8 2026; local 09:00 on Mar 8 stays 09:00 regardless of 23h gap.
    const satBefore = new Date(2026, 2, 7, 9, 1, 0, 0).getTime();
    const sunNine = new Date(computeNextRun({ kind: "daily", hour: 9, minute: 0 }, satBefore)!);
    expect([sunNine.getDate(), sunNine.getHours(), sunNine.getMinutes()]).toEqual([8, 9, 0]);

    // Fall-back guard: afterCalendarDay forces the next run onto the following calendar day even if clock fell back.
    const fallBackDay = { year: 2026, month: 10, date: 1 };
    const earlierSameDay = new Date(2026, 10, 1, 1, 15, 0, 0).getTime();
    const next = new Date(computeNextRun({ kind: "daily", hour: 1, minute: 30 }, earlierSameDay, fallBackDay)!);
    expect([next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()]).toEqual([10, 2, 1, 30]);
  });
});

describe("scheduled work execution, no overlap, sleep/wake, missed runs, and zoo_schedule tool", () => {
  it("runs on schedule in normal mode, prevents overlapping runs, and records last result", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 10, 0, 0, 0));
    const z = zoo();

    const sched = await z.core.onCall("auto:schedule-save", {
      name: "Status check",
      agent: "claude",
      cwd: "/proj",
      prompt: "Check git status",
      rule: { kind: "interval", every: 10, unit: "minutes" },
      target: { kind: "new" },
    }) as ScheduleItem;
    expect(sched.enabled).toBe(true);
    expect(sched.nextRunAt).toBe(Date.now() + 10 * 60_000);

    // Advance 10 minutes -> runs once in normal mode (permissionMode undefined).
    vi.advanceTimersByTime(10 * 60_000);
    expect(z.sent).toHaveLength(1);
    const [sid, body] = z.sent[0]!;
    expect(z.opened[0]!.permissionMode).toBeUndefined();
    const env = parseEnvelope(body)!;
    expect(env.kind).toBe("schedule");
    expect(env.body).toBe("Check git status");

    // Advance another 10 minutes while the first run is STILL running -> no overlap!
    vi.advanceTimersByTime(10 * 60_000);
    expect(z.sent).toHaveLength(1);

    // Finish the first run -> lastRun records summary.
    z.finish(sid, "Working tree is clean.");
    const snap = await z.core.onCall("auto:state", {}) as AutomationSnapshot;
    const updated = snap.schedules.find((s) => s.id === sched.id)!;
    expect(updated.runningSessionId).toBeUndefined();
    expect(updated.lastRun?.ok).toBe(true);
    expect(updated.lastRun?.summary).toContain("Working tree is clean.");

    // Next interval fires cleanly now that it's free.
    vi.advanceTimersByTime(10 * 60_000);
    expect(z.sent).toHaveLength(2);
  });

  it("offers missed runs after close/restart or sleep/wake instead of firing a burst", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 10, 0, 0, 0));
    const dir = mkdtempSync(join(tmpdir(), "zoo-sched-"));
    try {
      const a = zoo(dir);
      const sched = await a.core.onCall("auto:schedule-save", {
        name: "Hourly check",
        agent: "codex",
        cwd: "/proj",
        prompt: "Check tests",
        rule: { kind: "interval", every: 1, unit: "hours" },
        target: { kind: "new" },
      }) as ScheduleItem;
      a.core.shutdown();

      // App was closed for 5 hours.
      vi.setSystemTime(new Date(2026, 5, 1, 15, 0, 0, 0));
      const b = zoo(dir);
      expect(b.sent).toHaveLength(0); // never a burst!
      const snap = await b.core.onCall("auto:state", {}) as AutomationSnapshot;
      const reloaded = snap.schedules.find((s) => s.id === sched.id)!;
      expect(reloaded.missedAt).toBe(new Date(2026, 5, 1, 11, 0, 0, 0).getTime());
      expect(reloaded.nextRunAt).toBe(new Date(2026, 5, 1, 16, 0, 0, 0).getTime());

      // User accepts the missed run with Run now.
      await b.core.onCall("auto:schedule-run-now", { id: sched.id });
      expect(b.sent).toHaveLength(1);
      b.finish(b.sent[0]![0], "All green");

      // Simulate computer sleep (clock jumps 4 hours between ticks).
      vi.setSystemTime(new Date(2026, 5, 1, 19, 30, 0, 0));
      vi.advanceTimersByTime(15_000);
      expect(b.sent).toHaveLength(1); // still no burst!
      const afterSleep = (await b.core.onCall("auto:state", {}) as AutomationSnapshot).schedules.find((s) => s.id === sched.id)!;
      expect(afterSleep.missedAt).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("can continue an existing sleeping conversation when scheduled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 10, 0, 0, 0));
    const z = zoo();
    const s = z.core.open({ agent: "gemini", cwd: "/proj", title: "Release tracker" });
    z.turn(s.id, "Start tracking", "Tracking.");
    const key = z.core.me(s.id)!.key!;
    z.core.close(s.id);

    const sched = await z.core.onCall("auto:schedule-save", {
      name: "Follow up",
      agent: "gemini",
      cwd: "/proj",
      prompt: "Any new issues?",
      rule: { kind: "interval", every: 5, unit: "minutes" },
      target: { kind: "session", personKey: key, label: "Release tracker" },
    }) as ScheduleItem;

    await z.core.onCall("auto:schedule-run-now", { id: sched.id });
    expect(z.sent).toHaveLength(2);
    expect(parseEnvelope(z.sent[1]![1])!.body).toBe("Any new issues?");
    expect(z.opened.at(-1)!.resumeId).toBe(key.slice("gemini:".length));
  });

  it("zoo_schedule validates input, requires user approval, and always records who proposed it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 1, 10, 0, 0, 0));
    const z = zoo();
    const caller = z.core.open({ agent: "claude", cwd: "/proj" });

    // Invalid input is rejected cleanly.
    const bad = await z.tool(caller.id, "zoo_schedule", { name: "", prompt: "hi", kind: "daily", time: "99:99" });
    expect(bad.isError).toBe(true);

    // Valid proposal is saved as pending and inactive until user approves.
    const ok = await z.tool(caller.id, "zoo_schedule", {
      name: "Nightly check",
      prompt: "Run lint and report",
      kind: "interval",
      every: 10,
      unit: "minutes",
      reason: "Keep main branch clean",
    });
    expect(ok.isError).toBeFalsy();
    expect(ok.content[0]!.text).toMatch(/approve/i);

    const snap1 = await z.core.onCall("auto:state", {}) as AutomationSnapshot;
    expect(snap1.schedules).toHaveLength(1);
    const prop = snap1.schedules[0]!;
    expect(prop.approval).toBe("pending");
    expect(prop.enabled).toBe(false);
    expect(prop.cwd).toBe("/proj");
    expect(prop.permissionMode).toBeUndefined();
    expect(prop.proposedBy).toMatchObject({ handle: "claude", agent: "claude", reason: "Keep main branch clean" });

    // Does NOT run while pending.
    vi.advanceTimersByTime(30 * 60_000);
    expect(z.sent).toHaveLength(0);

    // User approves -> activates and still keeps proposedBy.
    await z.core.onCall("auto:schedule-approve", { id: prop.id, approve: true });
    vi.advanceTimersByTime(10 * 60_000);
    expect(z.sent).toHaveLength(1);
    const snap2 = await z.core.onCall("auto:state", {}) as AutomationSnapshot;
    expect(snap2.schedules[0]!.proposedBy?.handle).toBe("claude");
  });
});

describe("workflows: starters, quoting, parallel groups, OK gates, retry, stop, and restart recovery", () => {
  it("quotes {{previous}} clearly and avoids $-replacement issues", () => {
    const out = expandStepPrompt("Task: {{input}}\n\nPrev:\n{{previous}}", "Fix $& bug", [
      { stepId: "s1", name: "Review", agent: "codex", status: "done", output: "Line 1 $&\nLine 2 $$" },
    ]);
    expect(out).toContain("Task: Fix $& bug");
    expect(out).toContain("--- Quoted result from previous step (Review, Codex) ---");
    expect(out).toContain("> Line 1 $&\n> Line 2 $$");
    expect(out).toContain("--- End of quoted result ---");
    expect(formatPreviousOutput([])).toContain("No previous");
  });

  it("seeds the three starters and runs parallel groups + sequential merge (Two takes, then pick)", async () => {
    const z = zoo();
    const snap = await z.core.onCall("auto:state", {}) as AutomationSnapshot;
    expect(snap.workflows.map((w) => w.name)).toEqual([
      "Build, then review",
      "Two takes, then pick",
      "Bug hunt",
    ]);

    const twoTakes = snap.workflows.find((w) => w.name === "Two takes, then pick")!;
    const run = await z.core.onCall("auto:workflow-start", { workflowId: twoTakes.id, cwd: "/proj", input: "Add dark mode" }) as WorkflowRun;

    // Both grouped planning steps start at the same time!
    expect(run.steps[0]!.status).toBe("running");
    expect(run.steps[1]!.status).toBe("running");
    expect(run.steps[2]!.status).toBe("pending");
    expect(z.sent).toHaveLength(2);

    // Finish step 1 -> step 3 still waits for step 2.
    z.finish(run.steps[0]!.sessionId!, "Use CSS tokens.");
    let cur = (await z.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
    expect(cur.steps[2]!.status).toBe("pending");

    // Finish step 2 -> step 3 starts with BOTH quoted outputs!
    z.finish(run.steps[1]!.sessionId!, "Use class toggle.");
    cur = (await z.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
    expect(cur.steps[2]!.status).toBe("running");
    const compareMsg = parseEnvelope(z.sent[2]![1])!;
    expect(compareMsg.kind).toBe("workflow");
    expect(compareMsg.body).toContain("> Use CSS tokens.");
    expect(compareMsg.body).toContain("> Use class toggle.");

    z.finish(cur.steps[2]!.sessionId!, "Combine both.");
    cur = (await z.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
    expect(cur.status).toBe("done");
  });

  it("enforces waitForOk, reuses session on Build then review, retries failed steps, and recovers after restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zoo-wf-"));
    try {
      const a = zoo(dir);
      const snap = await a.core.onCall("auto:state", {}) as AutomationSnapshot;
      const buildReview = snap.workflows.find((w) => w.name === "Build, then review")!;

      const run = await a.core.onCall("auto:workflow-start", { workflowId: buildReview.id, cwd: "/proj", input: "Build widget" }) as WorkflowRun;
      const buildSid = run.steps[0]!.sessionId!;
      a.finish(buildSid, "Built widget.ts");

      // Review step runs and fails -> user retries it -> succeeds.
      let cur = (await a.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(cur.steps[1]!.status).toBe("running");
      a.finish(cur.steps[1]!.sessionId!, "", false);
      cur = (await a.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(cur.status).toBe("failed");
      expect(cur.steps[1]!.status).toBe("failed");

      await a.core.onCall("auto:workflow-retry", { runId: run.id, stepId: cur.steps[1]!.stepId });
      cur = (await a.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(cur.steps[1]!.status).toBe("running");
      a.finish(cur.steps[1]!.sessionId!, "Missing null check.");

      // Fix step has waitForOk: true -> pauses in waiting_ok until approved.
      cur = (await a.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(cur.status).toBe("waiting_ok");
      expect(cur.steps[2]!.status).toBe("waiting_ok");

      // Approve Fix step -> starts on the same session as Build (reuseStepId: "build").
      await a.core.onCall("auto:workflow-approve", { runId: run.id, stepId: cur.steps[2]!.stepId });
      cur = (await a.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(cur.steps[2]!.status).toBe("running");
      expect(cur.steps[2]!.sessionId).toBe(buildSid);

      // Simulate restart mid-step!
      a.core.shutdown();
      const b = zoo(dir);
      const reloaded = (await b.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(reloaded.status).toBe("interrupted");
      expect(reloaded.steps[2]!.status).toBe("interrupted");
      expect(reloaded.steps[1]!.output).toBe("Missing null check.");

      // Continue after restart -> runs step 3 with the saved review output.
      await b.core.onCall("auto:workflow-continue", { runId: reloaded.id });
      const resumed = (await b.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!;
      expect(resumed.steps[2]!.status).toBe("running");
      expect(b.sent[0]![1]).toContain("> Missing null check.");
      b.finish(resumed.steps[2]!.sessionId!, "Fixed null check.");
      expect((await b.core.onCall("auto:state", {}) as AutomationSnapshot).runs[0]!.status).toBe("done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails a step instead of waiting forever when its message is removed or its agent crashes, and takes a stopped run's message back", async () => {
    const z = zoo();
    const wf = ((await z.core.onCall("auto:state", {})) as AutomationSnapshot).workflows.find((w) => w.id === "starter-bug-hunt")!;
    const step = async (id: string) => ((await z.core.onCall("auto:state", {})) as AutomationSnapshot).runs.find((r) => r.id === id)!;
    const crash = await z.core.onCall("auto:workflow-start", { workflowId: wf.id, cwd: "/proj", input: "x" }) as WorkflowRun;
    z.emit(crash.steps[0]!.sessionId!, { kind: "exited", code: 1 });
    expect((await step(crash.id)).status).toBe("failed");

    z.core.gate(() => "Held for the test");
    const held = async () => { const r = await z.core.onCall("auto:workflow-start", { workflowId: wf.id, cwd: "/proj", input: "x" }) as WorkflowRun; return { r, sid: r.steps[0]!.sessionId! }; };
    const removed = await held();
    z.core.unqueue(z.core.queued(removed.sid)[0]!.id);
    expect((await step(removed.r.id)).steps[0]).toMatchObject({ status: "failed", error: expect.stringContaining("taken off the queue") });
    const stopped = await held();
    await z.core.onCall("auto:workflow-stop", { runId: stopped.r.id });
    expect(z.core.queued(stopped.sid)).toEqual([]);
    expect((await step(stopped.r.id)).status).toBe("stopped");
  });
});
