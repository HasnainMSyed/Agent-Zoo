import { describe, expect, it } from "vitest";
import { fileDiff, GeminiMapper, tidyArtifactTitle } from "../src/main/adapters/gemini-mapper";
import { parseGeminiUsage } from "../src/main/adapters/gemini";
import { geminiEvents } from "../src/main/adapters/replay";

// Shapes below follow a recording of Antigravity 1.6.4 (`agy acp`), shortened.
const slug = (id: string, level: string) => ({ modelId: `${id}-${level}`, name: `${id} (${level})` });
const OPENED = {
  sessionId: "s1",
  models: { currentModelId: "gemini-4-neon-high", availableModels: [...["high", "xhigh", "medium", "low"].map((l) => slug("gemini-4-neon", l)), ...["medium", "high", "low"].map((l) => slug("gemini-4-carbon", l)), { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" }] },
  modes: { currentModeId: "default", availableModes: ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id })) },
  configOptions: [
    { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }, { value: "gemini-4-carbon", name: "Gemini Carbon" }, { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" }] },
    { id: "thought_level", currentValue: "high", options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })) },
  ],
  _meta: { antigravity: { tier: { name: "Google AI Pro" } } },
};
const update = (u: object) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } });
const text = (t: string) => [{ type: "content", content: { type: "text", text: t } }];
const opened = () => { const m = new GeminiMapper("/repo"); m.ready("s1", OPENED); return m; };

describe("GeminiMapper", () => {
  it("shows each model once, with its thinking levels, plus mode and plan", () => {
    const evs = new GeminiMapper("/repo").ready("s1", OPENED);
    expect(evs[0]).toEqual({ kind: "session.started", agent: "gemini", sessionId: "s1", model: "gemini-4-neon", cwd: "/repo" });
    expect(evs).toContainEqual({ kind: "models", current: "gemini-4-neon", effort: "high", models: [
      { id: "gemini-4-neon", label: "Gemini Neon", description: undefined, efforts: ["low", "medium", "high", "xhigh"] },
      { id: "gemini-4-carbon", label: "Gemini Carbon", description: undefined, efforts: ["low", "medium", "high"] },
      { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)", description: undefined, efforts: [] },
    ] });
    expect(evs).toContainEqual({ kind: "mode", mode: "default" });
    expect(evs).toContainEqual({ kind: "limits", limits: { agent: "gemini", plan: "Google AI Pro", billing: "subscription" } });
  });

  it("only offers choices that exist for the current model and aren't already set", () => {
    const m = opened();
    expect([m.offers("model", "gemini-4-neon"), m.offers("model", "gemini-2.5-pro"), m.offers("model", "gemini-4-carbon")]).toEqual([false, false, true]);
    expect(m.offers("thought_level", "xhigh")).toBe(true);
    m.chose("model", "gemini-4-carbon", {});
    expect(m.offers("thought_level", "xhigh")).toBe(false);
    expect([m.offers("mode", "plan"), m.offers("mode", "yolo")]).toEqual([true, false]);
  });

  it("reads commands and files the way Antigravity reports them", () => {
    const m = opened();
    expect(m.feed(update({ sessionUpdate: "tool_call", toolCallId: "c", name: "run_command", kind: "execute", status: "in_progress", title: "python3 a.py", rawInput: { CommandLine: "python3 a.py", toolSummary: "Run a.py" } }))[0])
      .toMatchObject({ kind: "tool.started", tool: "shell", title: "Run a.py", input: { command: "python3 a.py" } });
    expect(m.feed(update({ sessionUpdate: "tool_call_update", toolCallId: "c", status: "completed", kind: "execute", rawOutput: { exit_code: 0 }, content: text("Command exited with code 0.\n\nCommand output:\nhello\r\n") })))
      .toEqual([{ kind: "tool.finished", id: "c", ok: true, result: { kind: "shell", stdout: "hello", stderr: "" } }]);
    m.feed(update({ sessionUpdate: "tool_call", toolCallId: "r", name: "read_file", kind: "read", status: "in_progress", rawInput: { Path: "/repo/a.py" } }));
    expect(m.feed(update({ sessionUpdate: "tool_call_update", toolCallId: "r", status: "completed", content: text("Showing lines 5-6 of 90\nx\ny") })))
      .toEqual([{ kind: "tool.finished", id: "r", ok: true, result: { kind: "read", filePath: "/repo/a.py", content: "x\ny", startLine: 5, numLines: 2, totalLines: 90 } }]);
  });

  it("finishes tools that arrive already done, as in a replayed conversation", () => {
    const evs = opened().feed(update({ sessionUpdate: "tool_call", toolCallId: "e", name: "edit_file", kind: "edit", status: "completed", rawInput: { Path: "/repo/a.py" }, content: [{ type: "diff", path: "/repo/a.py", oldText: "a\nb\n", newText: "a\nB\n" }] }));
    expect(evs.map((e) => e.kind)).toEqual(["tool.started", "tool.finished"]);
    expect(evs[1]).toMatchObject({ ok: true, result: { kind: "edit", filePath: "/repo/a.py", hunks: [{ oldStart: 1, newStart: 1, lines: [" a", "-b", "+B"] }] } });
  });

  it("takes the context size from usage updates, not from the turn's running total", () => {
    const m = opened();
    m.model = "gemini-4-neon";
    m.beginTurn();
    m.feed(update({ sessionUpdate: "usage_update", used: 21245, size: 1048576 }));
    const evs = m.endTurn("end_turn", { inputTokens: 27558, outputTokens: 391, cachedReadTokens: 56442 });
    expect(evs).toEqual([
      { kind: "usage", costUsd: expect.closeTo((27558 * 3 + 56442 * 0.15 + 391 * 15) / 1e6, 6), inputTokens: 27558, outputTokens: 391, contextWindow: 1048576, contextUsed: 21245 },
      { kind: "turn.done", ok: true, error: undefined },
    ]);
    expect(m.endTurn("end_turn", { inputTokens: 1 })).toEqual([]);
  });

  it("answers permission requests under their own (text) ids", () => {
    const m = opened();
    const [req] = m.feed({ jsonrpc: "2.0", id: "1", method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "c", kind: "execute", rawInput: { CommandLine: "ls" } }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] } });
    expect(req).toMatchObject({ kind: "permission.request", id: "gemini-1", title: "ls", options: [{ id: "allow" }, { id: "deny" }] });
    expect(m.permissionResponse("gemini-1", "allow")).toEqual({ jsonrpc: "2.0", id: "1", result: { outcome: { outcome: "selected", optionId: "allow" } } });
    expect(m.permissionResponse("gemini-1", "allow")).toBeUndefined();
  });

  it("shows a question with every answer it offers", () => {
    const m = opened();
    const [req] = m.feed({ jsonrpc: "2.0", id: "2", method: "session/request_permission", params: { toolCall: { toolCallId: "interaction_1", title: "Which colour?" }, options: [{ optionId: "0", name: "Red", kind: "allow_once" }, { optionId: "1", name: "Blue", kind: "allow_once" }] } });
    expect(req).toMatchObject({ question: true, title: "Which colour?", options: [{ id: "choice:0", label: "Red" }, { id: "choice:1", label: "Blue" }] });
    expect(m.permissionResponse("gemini-2", "choice:1")?.result.outcome).toEqual({ outcome: "selected", optionId: "1" });
  });

  it("replays a recorded conversation", () => {
    const evs = geminiEvents([
      [true, { id: 1, method: "session/new", params: { cwd: "/sandbox", mcpServers: [] } }],
      [false, { id: 1, result: OPENED }],
      [true, { id: 2, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "hello" }] } }],
      [false, update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello!" } })],
      [false, { id: 2, result: { stopReason: "end_turn" } }],
    ]);
    expect(evs.find((e) => e.kind === "session.started")).toMatchObject({ cwd: "/sandbox" });
    expect(evs.slice(-2)).toMatchObject([{ kind: "message.done", text: "Hello!" }, { kind: "turn.done", ok: true }]);
  });

  it("emits artifact metadata for UserFacing write_file and edit_file calls only", () => {
    const m = opened();
    const brainPath = "/home/u/.gemini/antigravity-cli/brain/s1/implementation_plan.md";
    const started = m.feed(update({
      sessionUpdate: "tool_call", toolCallId: "a1", name: "write_file", kind: "edit", status: "in_progress",
      rawInput: { Path: brainPath, Content: "# Plan", ArtifactMetadata: { Summary: "Proposed API changes", UserFacing: true, RequestFeedback: true } },
    }));
    expect(started[0]).toMatchObject({
      kind: "tool.started", id: "a1",
      artifact: { path: brainPath, title: "Implementation plan", summary: "Proposed API changes", requestFeedback: true },
    });
    const finished = m.feed(update({
      sessionUpdate: "tool_call_update", toolCallId: "a1", status: "completed",
      content: [{ type: "diff", path: brainPath, oldText: "", newText: "# Plan\n" }],
    }));
    expect(finished[0]).toMatchObject({
      kind: "tool.finished", id: "a1", ok: true,
      artifact: { path: brainPath, title: "Implementation plan", summary: "Proposed API changes", requestFeedback: true },
    });

    // UserFacing: false stays a regular edit without artifact card metadata.
    const internal = m.feed(update({
      sessionUpdate: "tool_call", toolCallId: "a2", name: "edit_file", kind: "edit", status: "completed",
      rawInput: { Path: "/home/u/.gemini/antigravity-cli/brain/s1/notes.md", ArtifactMetadata: { Summary: "Scratch", UserFacing: false, RequestFeedback: false } },
    }));
    expect((internal[0] as Record<string, unknown>).artifact).toBeUndefined();

    // Non-write/edit tools never become artifacts even if ArtifactMetadata is present.
    const read = m.feed(update({
      sessionUpdate: "tool_call", toolCallId: "a3", name: "read_file", kind: "read", status: "in_progress",
      rawInput: { Path: brainPath, ArtifactMetadata: { Summary: "Read", UserFacing: true, RequestFeedback: false } },
    }));
    expect((read[0] as Record<string, unknown>).artifact).toBeUndefined();
  });

  it("tidies artifact filenames into readable titles", () => {
    expect(tidyArtifactTitle("/tmp/brain/s1/implementation_plan.md")).toBe("Implementation plan");
    expect(tidyArtifactTitle("api-design_v2.html")).toBe("Api design v2");
    expect(tidyArtifactTitle("API_Report.png")).toBe("API Report");
  });
});

describe("fileDiff", () => {
  const file = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  it("keeps only the lines around each change, as separate parts", () => {
    const next = [...file]; next[9] = "ten"; next.splice(30, 0, "new");
    expect(fileDiff(file.join("\n"), next.join("\n"))).toEqual([
      { oldStart: 7, newStart: 7, lines: [" line 7", " line 8", " line 9", "-line 10", "+ten", " line 11", " line 12", " line 13"] },
      { oldStart: 28, newStart: 28, lines: [" line 28", " line 29", " line 30", "+new", " line 31", " line 32", " line 33"] },
    ]);
  });
  it("joins changes that are close together, and handles new, emptied and unchanged files", () => {
    const next = [...file]; next[9] = "a"; next[13] = "b";
    const hunks = fileDiff(file.join("\n"), next.join("\n"));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.lines.filter((l) => l[0] !== "+").map((l) => l.slice(1))).toEqual(file.slice(6, 17));
    expect(hunks[0]!.lines.filter((l) => l[0] !== "-").map((l) => l.slice(1))).toEqual(next.slice(6, 17));
    expect(fileDiff("", "a\nb\n")).toEqual([{ oldStart: 1, newStart: 1, lines: ["+a", "+b"] }]);
    expect(fileDiff("a\n", "")).toEqual([{ oldStart: 1, newStart: 1, lines: ["-a"] }]);
    expect(fileDiff("a\n", "a\n")).toEqual([]);
  });
});

describe("Antigravity's usage command", () => {
  it("reads the Gemini group's windows", () => {
    const json = JSON.stringify({ status: "SUCCESS", command: { data: { groups: [
      { name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 0.1 }] },
      { name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.75, reset_time: "2026-12-30T00:00:00Z" }, { window: "5h", remaining_fraction: 1 }] },
    ] } } });
    expect(parseGeminiUsage(json)).toEqual({ agent: "gemini", billing: "subscription", windows: [
      { label: "Weekly", usedPct: 25, resetsAt: Date.parse("2026-12-30T00:00:00Z") / 1000 }, { label: "5-hour", usedPct: 0, resetsAt: undefined },
    ] });
    expect(parseGeminiUsage("Please sign in")).toBeUndefined();
  });
});
