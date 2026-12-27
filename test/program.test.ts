import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { program } from "../src/main/env";

const root = mkdtempSync(join(tmpdir(), "zoo-program-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = (name: string, files: Record<string, string>) => {
  const d = join(root, name);
  mkdirSync(d);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
  return d;
};
// What npm writes for a command.
const shim = (target: string) => `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\${target}" %*\r\n`;

describe("starting an agent's command", () => {
  const npm = dir("npm", { codex: "#!/bin/sh", "codex.cmd": shim("node_modules\\@openai\\codex\\bin\\codex.js"), "claude.cmd": shim("node_modules\\claude\\claude.exe"), "odd.cmd": "@echo hello" });
  const node = dir("node", { "node.exe": "" });
  const own = dir("own", { "claude.exe": "" });
  const win = (bin: string, ...dirs: string[]) => program(bin, ["a b"], "win32", dirs.join(";"));

  it("leaves it alone outside Windows", () => expect(program("codex", ["x"], "linux", npm)).toEqual(["codex", ["x"]]));
  it("runs an npm script with Node", () => expect(win("codex", npm, node)).toEqual([join(node, "node.exe"), [join(npm, "node_modules/@openai/codex/bin/codex.js"), "a b"]]));
  it("runs the program an npm command points at", () => expect(win("claude", npm, node)).toEqual([join(npm, "node_modules/claude/claude.exe"), ["a b"]]));
  it("takes the first match on the PATH", () => expect(win("claude", own, npm)[0]).toBe(join(own, "claude.exe")));
  it("keeps a command it can't work out", () => {
    expect(win("odd", npm)).toEqual(["odd", ["a b"]]);
    expect(win("missing", npm)).toEqual(["missing", ["a b"]]);
    expect(win("C:\\Windows\\cmd.exe", npm)[0]).toBe("C:\\Windows\\cmd.exe");
  });
});
