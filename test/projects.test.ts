// The project list in the left panel: what's kept, in what order, and where a switch goes back to.

import { describe, expect, it } from "vitest";
import { PROJECT_COLORS, PROJECT_ICONS } from "../src/renderer/src/project-icons";
import { AUTO_KEPT, NO_PROJECTS, autoLook, cleanProjects, colorHex, keepChosen, lastMark, lookOf, moveChosen, panelRows, parentHints, rememberSession, returnTo, setLook, settleChosen, settleLooks, shortcutIndex, toggleChosen, type ProjectUse } from "../src/renderer/src/projects";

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
    expect(cleanProjects({ chosen: ["a", 3], byHand: "yes" })).toEqual({ ...NO_PROJECTS, chosen: ["a"] });
  });

  it("accepts what was stored before there were icons", () => {
    const old = { chosen: ["a"], byHand: true, last: { a: "claude:1" } };
    expect(cleanProjects(old)).toEqual({ ...old, looks: {}, view: "grid", folded: false });
  });

  it("keeps the view, folding and the looks that make sense", () => {
    const state = cleanProjects({ view: "list", folded: true, looks: {
      a: { icon: "book", color: "teal" }, b: { icon: "🎉", color: "#12AbEf" }, c: { icon: "R", color: "nonsense" },
      d: { icon: "not an icon", color: "url(x)" }, e: 5, f: null,
    } });
    expect(state.view).toBe("list");
    expect(state.folded).toBe(true);
    expect(state.looks).toEqual({ a: { icon: "book", color: "teal" }, b: { icon: "🎉", color: "#12AbEf" }, c: { icon: "R" } });
  });
});

describe("icons and colours", () => {
  const paths = Array.from({ length: 15 }, (_, i) => `/home/a/work/app-${i}`);
  const kept = (keys: string[]) => settleLooks({ ...NO_PROJECTS, chosen: keys });

  it("has about 40 icons and 10 colours", () => {
    expect(Object.keys(PROJECT_ICONS).length).toBeGreaterThanOrEqual(40);
    expect(Object.keys(PROJECT_ICONS)).not.toContain("owl");
    expect(Object.keys(PROJECT_COLORS)).toHaveLength(10);
  });

  it("gives a path the same look every time", () => {
    expect(autoLook("/home/a/work/game")).toEqual(autoLook("/home/a/work/game"));
    expect(new Set(paths.map((p) => autoLook(p).icon)).size).toBeGreaterThan(8);
    expect(new Set(paths.map((p) => autoLook(p).color)).size).toBeGreaterThan(4);
  });

  it("doesn't repeat a colour among the kept ones until all are used, nor an icon", () => {
    const state = kept(paths);
    const looks = paths.map((p) => lookOf(state, p));
    expect(new Set(looks.slice(0, 10).map((l) => l.color)).size).toBe(10);
    expect(new Set(looks.map((l) => l.icon)).size).toBe(15);
  });

  it("writes a look down once, so others coming and going don't change it", () => {
    const state = kept(paths.slice(0, 3));
    expect(settleLooks(state)).toBe(state);
    const before = lookOf(state, paths[2]!);
    const less = settleLooks(toggleChosen(state, paths[0]!));
    const more = settleLooks(toggleChosen(less, "/new"));
    expect(lookOf(more, paths[2]!)).toEqual(before);
    expect(lookOf(more, paths[0]!)).toEqual(state.looks[paths[0]!]);
  });

  it("takes your own icon and colour, and can go back", () => {
    const state = kept(["/a", "/b"]);
    const mine = setLook(setLook(state, "/a", { icon: "rocket" }), "/a", { color: "#000000" });
    expect(lookOf(mine, "/a")).toEqual({ icon: "rocket", color: "#000000" });
    expect(settleLooks(mine)).toBe(mine);
    expect(lookOf(setLook(mine, "/a", { icon: "two words" }), "/a").icon).toBe("rocket");
    expect(lookOf(settleLooks(setLook(mine, "/a", null)), "/a")).toEqual(state.looks["/a"]);
  });

  it("takes one letter or emoji, the last one typed", () => {
    expect(lastMark("ab")).toBe("b");
    expect(lastMark("R👩‍🚀 ")).toBe("👩‍🚀");
    expect(lastMark("  ")).toBe("");
  });

  it("turns a colour's name into its colour", () => {
    expect(colorHex("teal")).toBe(PROJECT_COLORS.teal!.hex);
    expect(colorHex("#123456")).toBe("#123456");
  });
});

describe("changing the order", () => {
  const state = { ...NO_PROJECTS, chosen: ["a", "b", "c", "d"] };

  it("puts one where another is, either way", () => {
    expect(moveChosen(state, "a", "c").chosen).toEqual(["b", "c", "a", "d"]);
    expect(moveChosen(state, "d", "b").chosen).toEqual(["a", "d", "b", "c"]);
  });

  it("leaves it alone otherwise, and doesn't stop new projects coming in", () => {
    expect(moveChosen(state, "a", "a")).toBe(state);
    expect(moveChosen(state, "a", "gone")).toBe(state);
    expect(moveChosen(state, "a", "b").byHand).toBe(false);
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
