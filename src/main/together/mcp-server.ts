// The tools Agent Zoo gives to its agents, over MCP (streamable HTTP, JSON replies only).
// It listens on this computer only, and every session has its own secret token, so a call always
// comes from a known session: an agent can't pass itself off as another one.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

type Json = Record<string, any>;

export interface ZooTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments (type "object"). */
  input: Json;
  /** Also for agents in ordinary terminals that joined (src/main/together/remote.ts). */
  guests?: boolean;
  /** Returns what the agent reads. Throw an Error with a plain sentence to refuse. */
  run(args: Json, ctx: ToolContext): Promise<string> | string;
}
export interface ToolContext {
  /** The calling session, as given to `grant`. */
  caller: string;
  /** Aborted when the agent hangs up (it was stopped, or its own time limit passed). */
  signal: AbortSignal;
}

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 2 << 20;

export class McpServer {
  private server: Server;
  private tools = new Map<string, ZooTool>();
  private callers = new Map<string, string>(); // token → caller
  private port = 0;
  instructions = "";

  constructor() {
    this.server = createServer((req, res) => { this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
    // Waiting for a colleague's answer can take minutes.
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 15_000;
  }

  add(tool: ZooTool) {
    if (this.tools.has(tool.name)) throw new Error(`Two tools are called ${tool.name}.`);
    this.tools.set(tool.name, tool);
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => { this.port = (this.server.address() as { port: number }).port; resolve(); });
      this.server.unref();
    });
  }

  get url() { return `http://127.0.0.1:${this.port}/mcp`; }

  grant(caller: string): string {
    const token = randomBytes(32).toString("base64url");
    this.callers.set(token, caller);
    return token;
  }
  revoke(caller: string) { for (const [t, c] of this.callers) if (c === caller) this.callers.delete(t); }

  close() { this.server.close(); this.server.closeAllConnections(); }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown) => {
      if (res.writableEnded) return;
      res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // Web pages can reach localhost too: refuse anything a browser sends, and any other host name.
    if (req.headers.origin || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? "")) return send(403);
    if (req.url !== "/mcp") return send(404);
    const caller = this.callers.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
    if (!caller) return send(401);
    if (req.method === "DELETE") return send(200);
    if (req.method !== "POST") return send(405); // no event stream: every reply comes back on its request
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) { size += (c as Buffer).length; if (size > MAX_BODY) return send(413); chunks.push(c as Buffer); }
    let msg: Json | Json[];
    try { msg = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Not JSON" } }); }
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableEnded) gone.abort(); });
    const list = Array.isArray(msg) ? msg : [msg];
    const replies = (await Promise.all(list.map((m) => this.answer(m, { caller, signal: gone.signal })))).filter((r) => r !== undefined);
    if (!replies.length) return send(202);
    send(200, Array.isArray(msg) ? replies : replies[0]);
  }

  private async answer(msg: Json, ctx: ToolContext): Promise<Json | undefined> {
    if (msg?.id === undefined || typeof msg.method !== "string") return undefined; // a notification
    const ok = (result: Json) => ({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize": {
        const want = String(msg.params?.protocolVersion ?? "");
        return ok({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[1], capabilities: { tools: {} }, serverInfo: { name: "agent-zoo", title: "Agent Zoo", version: "0.3.0" }, instructions: this.instructions });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, inputSchema: t.input })) });
      case "tools/call": {
        const tool = this.tools.get(String(msg.params?.name));
        if (!tool) return fail(-32602, `There is no tool called ${msg.params?.name}.`);
        try { return ok({ content: [{ type: "text", text: await tool.run(msg.params?.arguments ?? {}, ctx) }] }); }
        catch (err) { return ok({ content: [{ type: "text", text: (err as Error).message }], isError: true }); }
      }
      default: return fail(-32601, "Not supported");
    }
  }
}
