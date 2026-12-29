// A small stand-in for an ACP agent, for test/agent-process.test.ts. The prompt's text picks how it (mis)behaves.
const mode = process.argv[2] ?? "";
const w = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const say = (text) => w({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
let buf = "", prompt;
if (mode === "stubborn") process.on("SIGTERM", () => {});
process.stdin.on("end", () => { if (mode !== "stubborn") process.exit(0); });
if (mode === "stubborn") setInterval(() => {}, 1000);
process.stdin.on("data", (d) => {
  buf += d;
  for (let n; (n = buf.indexOf("\n")) >= 0;) { const line = buf.slice(0, n); buf = buf.slice(n + 1); if (line.trim()) on(JSON.parse(line)); }
});
function on(m) {
  if (m.method === "initialize") w({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") mode === "refuse" ? w({ id: m.id, error: { code: 1, message: "Authentication required" } }) : w({ id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/set_mode") w({ id: m.id, result: {} });
  else if (m.method === "session/load") {
    w({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "earlier" } } } });
    setTimeout(() => w({ id: m.id, result: {} }), 80);
  }
  else if (m.method === "session/prompt") {
    prompt = m.id;
    const text = m.params.prompt[0].text;
    if (text === "crash") { say("half an ans"); w({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t", kind: "execute", rawInput: { CommandLine: "sleep 9" } } } }); setTimeout(() => { console.error("boom"); process.exit(3); }, 30); }
    else if (text === "ask") w({ id: "p1", method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t", kind: "execute", rawInput: { CommandLine: "ls" } }, options: [{ optionId: "yes", kind: "allow_once" }] } });
    else if (text === "ignore") say("busy");
    else { say("one\u2028two é"); w({ id: m.id, result: { stopReason: "end_turn" } }); if (text === "later") setTimeout(() => say("and another thing"), 50); }
  }
  else if (m.id === "p1") { say(`answer: ${m.result.outcome.outcome}`); w({ id: prompt, result: { stopReason: "cancelled" } }); }
}
