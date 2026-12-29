import { expect, it } from "vitest";
import { settleNames, withName } from "../src/renderer/src/names";

it("sets, tidies and clears a name", () => {
  const n = withName({}, "s1", "  My \n work ");
  expect(n).toEqual({ s1: "My work" });
  expect(withName(n, "s1", " ")).toEqual({});
});

it("moves a new session's name to its lasting id once", () => {
  const n = { s1: "Mine" };
  expect(settleNames(n, [{ id: "s1", key: null }])).toBe(n);
  const next = settleNames(n, [{ id: "s1", key: "codex:1" }]);
  expect(next).toEqual({ "codex:1": "Mine" });
  expect(settleNames(next, [{ id: "s1", key: "codex:1" }])).toBe(next);
});
