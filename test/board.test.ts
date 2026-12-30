import { expect, it } from "vitest";
import { inOrder, shownAt } from "../src/shared/board";
import { helperStart, ranks, rank, agents } from "../src/shared/helpers";
import { AGENT_MODES } from "../src/shared/commands";

it("shows what holds an agent up first, then whatever has waited longest, and never turns the page by itself", () => {
  const ids = inOrder([{ id: "letter", level: 3, at: 1 }, { id: "new-helper", level: 1, at: 9 }, { id: "older-helper", level: 1, at: 5 }, { id: "stuck", level: 0, at: 20 }]).map((x) => x.id);
  expect(ids).toEqual(["stuck", "older-helper", "new-helper", "letter"]);
  expect(ids[shownAt(ids)]).toBe("stuck");
  expect(ids[shownAt(ids, "letter")]).toBe("letter"); // the others arrived while it was being read
  expect(ids[shownAt(ids, "answered")]).toBe("stuck");
});

it("starts a helper the way the user set it, but never with more than the chat that asked", () => {
  expect(helperStart("claude", 4, "auto")).toBe("auto");
  expect(helperStart("claude", 2, "auto")).toBe("acceptEdits");
  expect(helperStart("claude", 4, "default")).toBe("auto"); // nobody chose anything: as the chat itself works
  expect(helperStart("claude", 4, "plan")).toBe("plan");
  expect(helperStart("codex", 5, "full")).toBe("full");
  expect(helperStart("codex", 4, "full")).toBe("auto");
  expect(helperStart("gemini", 2, "default")).toBe("default");
  expect(helperStart("grok", 0, "default")).toBeUndefined();
  for (const a of agents) for (let ceiling = 0; ceiling <= 5; ceiling++) for (const p of [undefined, "nonsense", "toString", ...Object.keys(ranks[a])]) {
    const m = helperStart(a, ceiling, p);
    if (m) { expect(rank(a, m)).toBeLessThanOrEqual(ceiling); expect(AGENT_MODES[a].map((x) => x.id)).toContain(m); }
  }
});
