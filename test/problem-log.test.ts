import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { problemLog } from "../src/main/problem-log";

it("notes problems one per line and starts a new file when it gets big", () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-log-")), file = join(dir, "logs", "problems.log");
  try {
    const note = problemLog(file);
    note("window stopped\nresponding"); note("window works again");
    expect(readFileSync(file, "utf8").trim().split("\n").map((l) => l.slice(25))).toEqual(["window stopped responding", "window works again"]);
    writeFileSync(file, "x".repeat(200_001)); note("again");
    expect(existsSync(`${file}.old`)).toBe(true);
    expect(readFileSync(file, "utf8")).toMatch(/ again\n$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
