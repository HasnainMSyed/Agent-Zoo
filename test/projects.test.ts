// The project list in the left panel: what's kept, in what order, and where a switch goes back to.

import { describe, expect, it } from "vitest";
import { AUTO_KEPT, NO_PROJECTS, cleanProjects, keepChosen, panelRows, parentHints, rememberSession, returnTo, settleChosen, shortcutIndex, toggleChosen, type ProjectUse } from "../src/renderer/src/projects";

const use = (key: string, latest: number, pinned = false): ProjectUse => ({ key, latest, pinned });
const many = (n: number) => Array.from({ length: n }, (_, i) => use(`p${i + 1}`, 1000 - i));

describe("what's kept by itself", () => {
  it("keeps everything while there are only a few", () => {
    expect(settleChosen(NO_PROJECTS, many(3)).chosen).toEqual(["p1", "p2", "p3"]);
  });

  it("keeps the most recently used, with pinned folders and the one on show", () => {
    const projects = [...many(20), use("old-pin", 1, true), use("old-shown", 2)];
    const chosen = settleChosen(NO_PROJECTS, projects, "old-shown").chosen;
    expect(chosen).toHaveLength(AUTO_KEPT);
    expect(chosen).toEqual(["p1", "p2", "p3", "p4", "old-shown", "old-pin"]);
  });

  it("never leaves out a pinned folder, however many there are", () => {
    const pins = Array.from({ length: 8 }, (_, i) => use(`pin${i}`, i, true));
    expect(settleChosen(NO_PROJECTS, [...pins, ...many(2)]).chosen).toHaveLength(8);
  });

  it("adds new projects at the end until it's full, without moving the others", () => {
    const first = settleChosen(NO_PROJECTS, [use("a", 1)]);
    const next = settleChosen(first, [use("b", 9), use("a", 1)]);
    expect(next.chosen).toEqual(["a", "b"]);
    const full = settleChosen(NO_PROJECTS, many(AUTO_KEPT));
    expect(settleChosen(full, [use("new", 5000), ...many(AUTO_KEPT)])).toBe(full);
  });

  it("returns the same state when there's nothing to add", () => {
    const state = settleChosen(NO_PROJECTS, many(2));
    expect(settleChosen(state, many(2))).toBe(state);
    expect(settleChosen(NO_PROJECTS, [])).toBe(NO_PROJECTS);
  });

  it("leaves your own choice alone", () => {
    const mine = toggleChosen(settleChosen(NO_PROJECTS, many(3)), "p2");
    expect(mine.chosen).toEqual(["p1", "p3"]);
    expect(settleChosen(mine, many(5))).toBe(mine);
    expect(toggleChosen(mine, "p2").chosen).toEqual(["p1", "p3", "p2"]);
  });

  it("adds a folder you pin or drop, once", () => {
    const state = toggleChosen(NO_PROJECTS, "a");
    expect(keepChosen(state, ["a", "b"]).chosen).toEqual(["a", "b"]);
    expect(keepChosen(state, ["a"])).toBe(state);
  });

  it("copes with whatever was stored", () => {
    expect(cleanProjects(null)).toEqual(NO_PROJECTS);
    expect(cleanProjects({ chosen: ["a", 3], byHand: "yes" })).toEqual({ chosen: ["a"], byHand: false, last: {} });
  });
});

describe("the panel's rows", () => {
  const all = ["a", "b", "c", "d"];

  it("lists the kept ones in the order they were kept", () => {
    expect(panelRows(["c", "a", "gone"], all, "a", new Map())).toEqual([{ key: "c", visiting: false }, { key: "a", visiting: false }]);
  });

  it("adds the one on show, and any waiting for an answer, after them", () => {
    const rows = panelRows(["b"], all, "d", new Map([["c", "waiting"], ["a", "working"]]));
    expect(rows).toEqual([{ key: "b", visiting: false }, { key: "c", visiting: true }, { key: "d", visiting: true }]);
  });
});

describe("going back to a project", () => {
  const open = [{ id: "s1", ref: "claude:1", helper: true }, { id: "s2", ref: "codex:2" }];
  const asleep = [{ ref: "claude:old", updatedAt: 1 }, { ref: "grok:new", updatedAt: 9 }];

  it("opens the session last used there, open or asleep", () => {
    expect(returnTo("claude:1", open, asleep)).toEqual({ open: "s1" });
    expect(returnTo("s2", open, asleep)).toEqual({ open: "s2" });
    expect(returnTo("claude:old", open, asleep)).toEqual({ resume: "claude:old" });
  });

  it("otherwise picks an open session, not a helper first, then the latest asleep", () => {
    expect(returnTo(undefined, open, asleep)).toEqual({ open: "s2" });
    expect(returnTo("removed", [], asleep)).toEqual({ resume: "grok:new" });
    expect(returnTo(undefined, [], [])).toBeNull();
  });

  it("never starts one that's running somewhere else", () => {
    const away = [{ ref: "a:1", updatedAt: 5, elsewhere: true }, { ref: "a:2", updatedAt: 1 }];
    expect(returnTo("a:1", open, away)).toBeNull();
    expect(returnTo(undefined, [], away)).toEqual({ resume: "a:2" });
  });

  it("remembers the last one per project", () => {
    const state = rememberSession(NO_PROJECTS, "/work/a", "claude:1");
    expect(state.last).toEqual({ "/work/a": "claude:1" });
    expect(rememberSession(state, "/work/a", "claude:1")).toBe(state);
  });
});

describe("folders with the same name", () => {
  const at = (path: string) => ({ key: path, name: path.split(/[\\/]/).pop()!, path });

  it("are told apart by the nearest folders that differ", () => {
    const hints = parentHints([at("/home/a/work/game"), at("/home/a/play/game"), at("/home/a/tool")]);
    expect([...hints.values()]).toEqual(["work", "play"]);
  });

  it("goes further up when the parents match too, on Windows paths as well", () => {
    const hints = parentHints([at("C:\\one\\src\\app"), at("C:\\two\\src\\app")]);
    expect([...hints.values()]).toEqual(["one/src", "two/src"]);
  });
});

describe("the shortcut", () => {
  const key = (code: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat", boolean>> = {}) =>
    ({ code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

  it("is Ctrl+1…9, or Cmd on a Mac", () => {
    expect(shortcutIndex(key("Digit1", { ctrlKey: true }), false)).toBe(0);
    expect(shortcutIndex(key("Digit9", { metaKey: true }), true)).toBe(8);
    expect(shortcutIndex(key("Digit2", { ctrlKey: true }), true)).toBeNull();
  });

  it("leaves other keys alone", () => {
    for (const e of [key("Digit1"), key("Digit0", { ctrlKey: true }), key("KeyK", { ctrlKey: true }), key("Digit1", { ctrlKey: true, altKey: true }), key("Digit1", { ctrlKey: true, shiftKey: true }), key("Digit1", { ctrlKey: true, repeat: true })])
      expect(shortcutIndex(e, false)).toBeNull();
  });
});
