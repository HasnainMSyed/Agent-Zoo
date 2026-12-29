import { expect, it } from "vitest";
import { MAX_IMAGE_CHARS, checkImages, imageUrl } from "../src/shared/images";
import { claudeHistory, userMessage } from "../src/main/adapters/claude-mapper";
import { CodexMapper } from "../src/main/adapters/codex-mapper";
import { GeminiMapper } from "../src/main/adapters/gemini-mapper";
import { fit } from "../src/renderer/src/usePictures";
import { apply, newSession } from "../src/renderer/src/state";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

it("only takes real pictures, few and small enough", () => {
  expect(checkImages(undefined)).toBeUndefined();
  expect(checkImages([])).toBeUndefined();
  expect(checkImages([PNG])).toEqual([PNG]);
  for (const bad of ["x", ["https://example.com/a.png"], ["data:image/svg+xml;base64,PHN2Zz4="], ["data:image/png;base64,a\"b"], [`data:image/png;base64,${"A".repeat(MAX_IMAGE_CHARS + 100)}`], [5]]) expect(() => checkImages(bad)).toThrow();
  expect(() => checkImages(Array(11).fill(PNG))).toThrow(/at most 10/);
  expect(imageUrl("text/html", "aaaa")).toBeUndefined();
});

it("scales big pictures down and leaves small ones", () => {
  expect(fit(4000, 1000)).toEqual({ width: 2000, height: 500 });
  expect(fit(300, 200)).toEqual({ width: 300, height: 200 });
  expect(fit(90_000, 3)).toEqual({ width: 2000, height: 1 });
});

it("Claude: sends pictures before the words, and shows them again from the saved conversation", () => {
  const sent = userMessage("What is this?", [PNG]);
  expect(sent.message.content).toEqual([{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }, { type: "text", text: "What is this?" }]);
  expect(userMessage("hi").message.content).toBe("hi");
  expect(claudeHistory(JSON.stringify({ ...sent, uuid: "u" }))).toContainEqual({ kind: "user.message", id: "u", text: "What is this?", images: [PNG] });
  // A picture alone counts; one an agent read with a tool isn't the user's.
  expect(claudeHistory(JSON.stringify({ ...userMessage("", [PNG]), uuid: "u" }))).toContainEqual({ kind: "user.message", id: "u", text: "", images: [PNG] });
  const tool = { type: "user", uuid: "t", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "" }, { type: "image", source: { media_type: "image/png", data: "iVBORw0KGgo=" } }] } };
  expect(claudeHistory(JSON.stringify(tool)).some((e) => e.kind === "user.message")).toBe(false);
});

it("Codex and Gemini: pictures come back with a reopened conversation", () => {
  const events = new CodexMapper().history([{ status: "completed", items: [{ type: "userMessage", id: "u", content: [{ type: "text", text: "See" }, { type: "image", url: PNG }, { type: "image", url: "https://example.com/x.png" }] }] }]);
  expect(events).toContainEqual({ kind: "user.message", id: "u", text: "See", images: [PNG] });
  const g = new GeminiMapper("/tmp"), chunk = (content: object) => g.feed({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "user_message_chunk", content } } });
  chunk({ type: "text", text: "See" }); chunk({ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" });
  expect(g.flush()).toMatchObject([{ kind: "user.message", text: "See", images: [PNG] }]);
});

it("the chat keeps a message's pictures", () => {
  const s = apply(newSession({ id: "s", agent: "grok", cwd: "/", title: "t" }), { kind: "user.message", id: "u", text: "", images: [PNG] });
  expect(s.items[0]).toEqual({ type: "user", id: "u", text: "", images: [PNG] });
  expect(s.title).toBeUndefined();
});
