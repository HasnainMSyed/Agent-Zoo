// Claude asks even for allowed tools in plan mode: Agent Zoo's own are answered for the user, anything else isn't.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ClaudeSession } from "../src/main/adapters/claude";
import type { AgentEvent } from "../src/shared/events";

it.skipIf(process.platform === "win32")("answers for its own tools only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-claude-")), bin = join(dir, "claude"), got = join(dir, "got");
  const ask = (id: string, tool: string) => JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input: { a: 1 }, tool_use_id: `t-${id}` } });
  writeFileSync(bin, `#!/bin/sh\necho '${ask("own", "mcp__agent-zoo__zoo_finish")}'\necho '${ask("other", "mcp__agent-zoology__x")}'\nexec cat > '${got}'\n`);
  chmodSync(bin, 0o755);
  const events: AgentEvent[] = [];
  const s = new ClaudeSession(dir, (e) => events.push(e), { sessionId: "x", resume: false, zoo: { configFile: "/none" } as never }, bin);
  try {
    await expect.poll(() => existsSync(got) && readFileSync(got, "utf8")).toContain('"request_id":"own"');
    expect(readFileSync(got, "utf8")).toContain('"behavior":"allow"');
    await expect.poll(() => events.filter((e) => e.kind === "permission.request").map((e) => e.id)).toEqual(["other"]);
  } finally { s.close(); rmSync(dir, { recursive: true, force: true }); }
});
