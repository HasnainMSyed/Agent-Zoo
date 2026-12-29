// The tools Agent Zoo gives to its agents, over MCP (streamable HTTP, JSON replies only).
// It listens on this computer only, and every session has its own secret token, so a call always
// comes from a known session: an agent can't pass itself off as another one.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

type Json = Record<string, any>;
/** What a tool returns when text alone won't do. */
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface ZooTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments (type "object"). */
  input: Json;
  /** Also for agents in ordinary terminals that joined (src/main/together/remote.ts). */
  guests?: boolean | "only";
  /** Returns what the agent reads. Throw an Error with a plain sentence to refuse. */
  run(args: Json, ctx: ToolContext): Promise<string | ToolContent[]> | string | ToolContent[];
}
export interface ToolContext {
  /** The calling session, as given to `grant`. */
  caller: string;
  /** Aborted when the agent hangs up (it was stopped, or its own time limit passed). */
  signal: AbortSignal;
}

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const MAX_BODY = 2 << 20;

export class McpServer {
  private server: Server;
  private tools = new Map<string, ZooTool>();
  private callers = new Map<string, string>(); // token → caller
  private port = 0;
  instructions = "";
  /** The secret in the address of agents that run in ordinary terminals; undefined keeps them out. */
  guestKey: string | undefined;
  guestInstructions = "";
  private guestServer: Server | undefined;
  /** Called for every tool call, with who made it. */
  onCall: (caller: string) => void = () => {};

  constructor() {
    this.server = this.make();
  }

  private make() {
    const s = createServer((req, res) => { this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
    s.requestTimeout = 0; // waiting for a colleague's answer takes a while
    s.headersTimeout = 15_000;
    return s;
  }

  /** Terminal agents keep the address in their settings, so it needs a port that stays the same. */
  openGuests(port: number): Promise<void> {
    this.closeGuests();
    const s = (this.guestServer = this.make());
    return new Promise((resolve, reject) => { s.once("error", reject); s.listen(port, "127.0.0.1", () => resolve()); s.unref(); });
  }
  closeGuests() { this.guestServer?.close(); this.guestServer?.closeAllConnections(); this.guestServer = undefined; }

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

  close() { this.closeGuests(); this.server.close(); this.server.closeAllConnections(); }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown) => {
      if (res.writableEnded) return;
      res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // Web pages can reach localhost too: refuse anything a browser sends, and any other host name.
    if (req.headers.origin || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? "")) return send(403);
    const key = /^\/join\/([\w-]+)$/.exec(req.url ?? "")?.[1];
    const guest = key !== undefined && this.guestKey !== undefined && same(key, this.guestKey);
    if (!guest && req.url !== "/mcp") return send(404);
    // A terminal agent is told its number when it connects, and sends it along from then on.
    const known = String(req.headers["mcp-session-id"] ?? "");
    const caller = guest ? (/^guest-[\w-]{22}$/.test(known) ? known : `guest-${randomBytes(16).toString("base64url")}`)
      : this.callers.get(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
    if (!caller) return send(401);
    if (guest) res.setHeader("mcp-session-id", caller);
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
    const replies = (await Promise.all(list.map((m) => this.answer(m, { caller, signal: gone.signal }, guest)))).filter((r) => r !== undefined);
    if (!replies.length) return send(202);
    send(200, Array.isArray(msg) ? replies : replies[0]);
  }

  private async answer(msg: Json, ctx: ToolContext, guest = false): Promise<Json | undefined> {
    if (msg?.id === undefined || typeof msg.method !== "string") return undefined; // a notification
    const ok = (result: Json) => ({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    const allowed = (t: ZooTool) => (guest ? Boolean(t.guests) : t.guests !== "only");
    switch (msg.method) {
      case "initialize": {
        const want = String(msg.params?.protocolVersion ?? "");
        return ok({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[1], capabilities: { tools: {} }, serverInfo: { name: "agent-zoo", title: "Agent Zoo", version: "0.3.0" }, instructions: guest ? this.guestInstructions : this.instructions });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: [...this.tools.values()].filter(allowed).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input })) });
      case "tools/call": {
        const tool = this.tools.get(String(msg.params?.name));
        if (!tool || !allowed(tool)) return fail(-32602, `There is no tool called ${msg.params?.name}.`);
        this.onCall(ctx.caller);
        try { const r = await tool.run(msg.params?.arguments ?? {}, ctx); return ok({ content: typeof r === "string" ? [{ type: "text", text: r }] : r }); }
        catch (err) { return ok({ content: [{ type: "text", text: (err as Error).message }], isError: true }); }
      }
      default: return fail(-32601, "Not supported");
    }
  }
}
