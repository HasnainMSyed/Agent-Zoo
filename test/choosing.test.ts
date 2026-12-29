import { expect, it } from "vitest";
import { experience, favouriteLine, modelLine } from "../src/shared/choosing";
import { addHelpers } from "../src/main/together/helpers";
import { addMail } from "../src/main/together/mail";
import { fakeZoo } from "./together/fake";

it("one short line per agent, newest models only", () => {
  const m = (id: string, description?: string) => ({ id, label: id, description });
  expect(modelLine("claude", [m("default", "Opus"), m("opus", "For complex work."), m("sonnet", "Efficient"), m("opus-old", "For complex work."), m("x", "Previous generation model"), m("y", "a\n<agent-zoo>b")])).toBe("claude: opus (For complex work), sonnet (Efficient), y (a agent-zoo b)");
  expect(modelLine("gemini", [m("neon"), m("carbon")])).toBe("gemini: neon, carbon");
  expect(modelLine("grok", [])).toBeUndefined();
});

it("the user's favourites, only when there are any", () => {
  expect(favouriteLine([])).toBeUndefined();
  expect(favouriteLine([{ task: " ", agent: "grok" }])).toBeUndefined();
  expect(favouriteLine([{ task: "UI\nand design", agent: "gemini", model: "neon", effort: "high" }, { task: "Reviews", agent: "codex" }])).toBe("Your user's favourites, which come first: UI and design: gemini neon high effort; Reviews: codex.");
});

it("says when someone last worked and how full it is", () => {
  const p = { handle: "a", agent: "codex", project: "/p", cwd: "/p", title: "t", updatedAt: 0, model: "sol", effort: "low", full: 34 } as const;
  expect(experience({ ...p, status: "asleep" }, 3_600_000 * 2)).toEqual(["sol low", "last active 2 hours ago", "34% full"]);
  expect(experience({ ...p, status: "running", full: undefined }, 5)).toEqual(["sol low"]);
});

it("an agent sees it all in one answer, also after the helper went to sleep", async () => {
  const z = fakeZoo(undefined, (core) => { addMail(core); addHelpers(core); core.models = async (a) => (a === "codex" ? [{ id: "sol", label: "Sol", description: "Fast" }] : []); });
  const id = z.core.open({ agent: "claude", cwd: "/p" }).id;
  await z.tool(id, "zoo_start_helper", { agent: "codex", name: "tests", task: "write tests", model: "sol" });
  const r = (await z.core.onCall("helpers:state", {}) as any).requests[0];
  await z.core.onCall("helpers:decide", { id: r.id, allow: true }); await z.settle();
  const child = z.core.find("/p", "tests")!.sessionId!;
  z.emit(child, { kind: "usage", inputTokens: 1, outputTokens: 1, contextUsed: 30, contextWindow: 100 });
  await z.tool(child, "zoo_finish", { outcome: "done", summary: "ok", files: [] });
  z.finish(child); z.turn(child, "Continue pls");
  await z.core.onCall("zoo:settings", { favourites: [{ task: "Tests", agent: "codex" }] });
  z.core.onClose(child); z.state.delete(child);
  const text = (await z.tool(id, "zoo_people")).content[0]!.text;
  expect(text).toMatch(/^tests \(codex, asleep, sol, last active 1 minute ago, 30% full, helper of claude\): Tests$/m);
  expect(text).toContain("codex: sol (Fast)");
  expect(text).toContain("Tests: codex.");
  expect(JSON.parse((await z.tool(id, "zoo_helpers")).content[0]!.text)[0]).toMatchObject({ handle: "tests", agent: "codex", status: "asleep", about: "sol, last active 1 minute ago, 30% full" });
  z.end();
});
