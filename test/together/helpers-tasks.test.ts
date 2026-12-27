import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addTasks } from "../../src/main/together/tasks";
import type { Task } from "../../src/shared/tasks";
import { fakeZoo } from "./fake";

const open: ReturnType<typeof fakeZoo>[] = [];
const zoo = (dir?: string) => { const z = fakeZoo(dir, addTasks); open.push(z); return z; };
afterEach(() => open.splice(0).forEach((z) => z.end()));

function team(dir?: string) {
  const z = zoo(dir);
  const a = z.core.open({ agent: "claude", cwd: "/p" }).id, b = z.core.open({ agent: "codex", cwd: "/p" }).id;
  const tool = async (id: string, args: Record<string, unknown>) => {
    const r = await z.tool(id, "zoo_tasks", args);
    return { text: r.content[0]!.text, error: Boolean(r.isError) };
  };
  const call = <T = Task>(name: string, input: Record<string, unknown> = {}) => z.core.onCall(name, { project: "/p", ...input }) as Promise<T>;
  return { z, a, b, tool, call, list: () => call<Task[]>("tasks:list") };
}

describe("the task board", () => {
  it("lets only one of two agents claim a task", async () => {
    const t = team();
    await t.tool(t.a, { action: "add", title: "  Write\nthe docs " });
    const [one, two] = await Promise.all([t.tool(t.a, { action: "claim", id: "t1" }), t.tool(t.b, { action: "claim", id: "t1" })]);
    expect([one.error, two.error]).toEqual([false, true]);
    expect(two.text).toContain("already belongs to claude");
    expect(await t.list()).toMatchObject([{ title: "Write the docs", status: "doing", assignee: "claude" }]);
    expect((await t.tool(t.a, { action: "claim", id: "t1" })).error).toBe(false);
    for (const change of [{ assignee: "codex" }, { status: "done" }, { title: "mine" }]) expect((await t.tool(t.b, { action: "update", id: "t1", ...change })).error).toBe(true);
    expect((await t.tool(t.a, { action: "update", id: "t1", status: "done" })).error).toBe(false);
    expect((await t.tool(t.b, { action: "claim", id: "t1" })).text).toContain("already done");
  });

  it("holds a task until what it needs is done, and refuses circles", async () => {
    const t = team();
    await t.call("tasks:add", { title: "one" });
    await t.call("tasks:add", { title: "two", dependencies: ["t1", "t1"] });
    await t.call("tasks:add", { title: "three", dependencies: ["t2"] });
    expect((await t.tool(t.a, { action: "claim", id: "t2" })).text).toContain("waiting for t1");
    expect((await t.tool(t.a, { action: "update", id: "t2", status: "done" })).error).toBe(true);
    for (const dependencies of [["t1"], ["t3"], ["t2"]]) await expect(t.call("tasks:update", { id: "t1", dependencies })).rejects.toThrow("circle");
    await t.call("tasks:update", { id: "t1", status: "done" });
    expect((await t.tool(t.a, { action: "update", id: "t2", status: "doing" })).error).toBe(false);
    expect((await t.list())[1]).toMatchObject({ assignee: "claude", dependencies: ["t1"] });
    await t.call("tasks:delete", { id: "t2" });
    expect((await t.list()).map((x) => [x.id, x.dependencies])).toEqual([["t1", []], ["t3", []]]);
    expect(await t.call("tasks:add", { title: "four" })).toMatchObject({ id: "t4" }); // ids aren't reused
  });

  it("refuses wrong input without changing anything", async () => {
    const t = team();
    await t.call("tasks:add", { title: "one" });
    const bad: Record<string, unknown>[] = [
      {}, { action: "delete", id: "t1" }, { action: "add" }, { action: "add", title: 5 }, { action: "add", title: " " },
      { action: "add", title: "x".repeat(201) }, { action: "add", title: "x", assignee: "nobody-here" },
      { action: "add", title: "x", dependencies: "t1" }, { action: "add", title: "x", dependencies: ["t9"] },
      { action: "claim" }, { action: "claim", id: 1 }, { action: "update", id: "t1" },
      { action: "update", id: "t1", title: "new", status: "finished" }, { action: "update", id: "t1", assignee: 3 },
    ];
    for (const args of bad) expect((await t.tool(t.a, args)).error, JSON.stringify(args)).toBe(true);
    await expect(t.call("tasks:list", { project: 4 })).rejects.toThrow("project");
    await expect(t.call("tasks:list", { project: "relative" })).rejects.toThrow("project");
    expect(await t.list()).toMatchObject([{ id: "t1", title: "one", status: "todo" }]);
  });

  it("keeps projects apart", async () => {
    const t = team();
    const other = t.z.core.open({ agent: "grok", cwd: "/q" }).id;
    await t.tool(t.a, { action: "add", title: "secret" });
    expect((await t.tool(other, { action: "list" })).text).toBe("The task board is empty.");
    expect((await t.tool(other, { action: "claim", id: "t1" })).error).toBe(true);
    await expect(t.call("tasks:add", { title: "x", assignee: "grok" })).rejects.toThrow("Nobody here");
  });

  it("lets the user edit and assign, and tells the page", async () => {
    const t = team();
    await t.call("tasks:add", { title: "one", assignee: "codex" });
    expect((await t.tool(t.a, { action: "claim", id: "t1" })).error).toBe(true);
    expect(await t.call("tasks:update", { id: "t1", title: "better", assignee: "@claude" })).toMatchObject({ title: "better", assignee: "claude" });
    expect((await t.call("tasks:update", { id: "t1", assignee: null })).assignee).toBeUndefined();
    expect(t.z.told.filter((x) => x[0] === "tasks:changed").at(-1)![1]).toMatchObject({ project: "/p", tasks: [{ title: "better" }] });
  });

  it("survives a restart and follows a rename", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zoo-"));
    const before = team(dir);
    await before.call("tasks:add", { title: "one", assignee: "codex" });
    before.z.turn(before.b, "hello");
    expect((await before.list())[0]!.assigneeKey).toBe(before.z.core.me(before.b)!.key);
    before.z.core.rename(before.b, "builder");
    expect((await before.list())[0]).toMatchObject({ assignee: "builder" });
    before.z.core.shutdown();
    const after = zoo(dir);
    expect(await after.core.onCall("tasks:list", { project: "/p" })).toMatchObject([{ title: "one", assignee: "builder" }]);
    rmSync(dir, { recursive: true, force: true });
  });
});
