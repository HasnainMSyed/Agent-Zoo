import { describe, expect, it } from "vitest";
import { CHUNK, earlierMine, openAt, trimTo } from "../src/renderer/src/chat-window";
import type { Item } from "../src/renderer/src/state";

const notes = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ type: "notice", id: `n${i}`, text: "x" }));
const waiting: Item = { type: "permission", id: "p", tool: "shell", name: "Bash", title: "Run", input: {}, options: [] };

describe("drawing only the latest part of a long chat", () => {
  it("draws all of a short chat and the end of a long one", () => {
    expect(openAt(notes(5))).toBe(0);
    expect(openAt(notes(1000))).toBe(1000 - CHUNK);
  });
  it("lets old items go at the bottom, but not while you read further up", () => {
    const items = notes(500);
    expect(trimTo(items, 100, true)).toBe(500 - CHUNK);
    expect(trimTo(items, 100, false)).toBe(100);
    expect(trimTo(items, 500 - CHUNK * 2, true)).toBe(500 - CHUNK * 2);
  });
  it("keeps a question that still waits for an answer", () => {
    const items = [...notes(50), waiting, ...notes(500)];
    expect(openAt(items)).toBe(50);
    expect(trimTo(items, 50, true)).toBe(50);
    expect(openAt([...notes(50), { ...waiting, decision: "allow" }, ...notes(500)] as Item[])).toBe(551 - CHUNK);
  });
  it("finds the message you sent before the ones drawn", () => {
    const items = notes(300); items[40] = { type: "user", id: "u", text: "hi" };
    expect(earlierMine(items, 200)).toBe(40);
    expect(earlierMine(items, 40)).toBe(0);
  });
});
