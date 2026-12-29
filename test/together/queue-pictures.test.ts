import { expect, it } from "vitest";
import { fakeZoo } from "./fake";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

it("a queued message keeps its pictures, and the page is only told how many", async () => {
  const z = fakeZoo(undefined, () => {});
  const id = z.core.open({ agent: "claude", cwd: "/tmp" }).id;
  z.emit(id, { kind: "turn.started" });
  const item = await z.core.onCall("zoo:enqueue", { sessionId: id, text: "look", images: [PNG] }) as object;
  expect(item).toMatchObject({ text: "look", pictures: 1 });
  expect(JSON.stringify(await z.core.onCall("zoo:queue", {}))).not.toContain("base64");
  z.emit(id, { kind: "turn.done", ok: true });
  await z.settle(); await new Promise((r) => setTimeout(r, 80));
  expect(z.commands.at(-1)![1]).toEqual({ kind: "send", text: "look", images: [PNG] });
  await expect((async () => z.core.onCall("zoo:enqueue", { sessionId: id, text: "x", images: ["file:///etc/passwd"] }))()).rejects.toThrow();
  z.end();
});
