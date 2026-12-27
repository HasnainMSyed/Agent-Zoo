import { expect, it } from "vitest";
import { tmpdir } from "node:os";
import { endPtys, ptysRunning, TerminalSession } from "../src/main/terminal";

it("waits until every terminal has ended", async () => {
  for (let i = 0; i < 3; i++) new TerminalSession("/bin/sh", [], tmpdir(), { data: () => {}, exit: () => {} });
  expect(ptysRunning()).toBe(true);
  await endPtys();
  expect(ptysRunning()).toBe(false);
});
