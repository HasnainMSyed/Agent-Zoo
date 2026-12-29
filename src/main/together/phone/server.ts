// The phone page: watch and answer agents from a phone or another computer on the same network.
// Off by default. A device gets in once with a one-time link (a QR code in Settings) and then keeps
// its own secret, which the user can take back. The connection isn't encrypted, so Settings says
// to use it only on a network you trust.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import type { AgentEvent, PermissionOption } from "@shared/events";
import { parseEnvelope, parseEnvelopes, type Need } from "@shared/together";
import { apply, newSession, type Item, type Session } from "../../../renderer/src/state";
import type { ZooCore } from "../core";
import page from "./page.html?raw";
import { qrCode } from "./qr";
import { picturesNote } from "@shared/images";

const PAIR_MS = 10 * 60_000;
const TRIES = 5;
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const COOKIE = "zoo";
const MAX_ITEMS = 120;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

interface Device { id: string; name: string; hash: string; seen: number }

/** This computer's addresses other devices can reach, home networks first. */
export function addresses(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/^(docker|br-|veth|virbr|vmnet|vboxnet)/.test(name)) continue;
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push(a.address);
  }
  const rank = (ip: string) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

export class PhoneServer {
  private server: Server | undefined;
  private devices;
  private code: { value: string; until: number; tries: number } | undefined;
  private views = new Map<string, Session>();
  private listeners = new Map<ServerResponse, string>(); // open event streams → device id
  private needs: (Need & { source: string })[] = [];
  private stale = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  changed: () => void = () => {};

  private port = 0;

  constructor(private core: ZooCore) {
    this.devices = core.store<{ list: Device[] }>("devices", { list: [] });
    this.needs = core.allNeeds();
    // Kept from the start, so switching the phone on later shows what already happened.
    core.on("opened", (id) => { const s = core.state(id); if (s) this.views.set(id, newSession(s.info)); });
    core.on("closed", (id) => { this.views.delete(id); this.poke("*"); });
    core.on("event", (id, e) => this.onEvent(id, e));
    core.on("needs", (all) => { this.needs = all; this.poke("*"); });
  }

  private onEvent(id: string, e: AgentEvent) {
    const v = this.views.get(id);
    if (!v) return;
    this.views.set(id, apply(v, structuredClone(e))); // apply() changes items in place; the page got the original
    this.poke(id);
  }

  state() { return { addresses: addresses(), port: this.port, devices: this.devices.value.list.map(({ id, name, seen }) => ({ id, name, seen })) }; }

  start(port: number): Promise<void> {
    this.stop();
    this.port = port;
    const s = (this.server = createServer((req, res) => { this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); }));
    s.headersTimeout = 10_000;
    s.maxConnections = 100;
    return new Promise((resolve, reject) => { s.once("error", reject); s.listen(this.port, "0.0.0.0", () => resolve()); s.unref(); });
  }
  stop() { clearTimeout(this.timer); this.timer = undefined; this.code = undefined; this.server?.close(); this.server?.closeAllConnections(); this.server = undefined; this.listeners.clear(); }

  pair(address: string) {
    if (!this.server) throw new Error("Switch phone access on first.");
    if (!addresses().includes(address) && address !== "127.0.0.1") throw new Error("This computer doesn't have that address any more.");
    const value = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
    this.code = { value, until: Date.now() + PAIR_MS, tries: 0 };
    // After the #, so it never shows up in a log of visited addresses on the way.
    const link = `http://${address}:${this.port}/#${value}`;
    return { link, qr: qrCode(link), until: this.code.until };
  }
  forget(id: string) {
    this.devices.value.list = this.devices.value.list.filter((d) => d.id !== id);
    this.devices.save();
    for (const [res, device] of this.listeners) if (device === id) { res.end(); this.listeners.delete(res); }
  }

  /** Tells open pages what changed, at most twice a second. "*": the list of sessions. */
  private poke(id: string) {
    if (!this.listeners.size) return;
    this.stale.add(id);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const text = `data: ${JSON.stringify([...this.stale])}\n\n`;
      this.stale.clear();
      for (const res of this.listeners.keys()) res.write(text);
    }, 500);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && url.pathname === "/") {
      const nonce = randomBytes(16).toString("base64");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(page.replaceAll("__NONCE__", nonce));
      return;
    }
    const post = req.method === "POST";
    // Only our own page may ask for anything: other sites can't send this content type, or fake their origin.
    if (post && (req.headers["content-type"] !== "application/json" || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`))) return send(403, { error: "Not allowed" });
    const body: Record<string, unknown> = post ? await readJson(req) : {};
    if (post && url.pathname === "/api/pair") return this.enter(body, send);

    const device = this.who(req);
    if (!device) return send(401, { error: "This device isn't connected yet. Scan the code in Agent Zoo's settings." });
    if (Date.now() - device.seen > 60_000) { device.seen = Date.now(); this.devices.save(); }
    const id = String((post ? body.id : url.searchParams.get("id")) ?? "");
    const view = this.views.get(id);
    switch (`${req.method} ${url.pathname}`) {
      case "GET /api/state": return send(200, { sessions: this.list(), needs: this.needs.map(({ title, detail, sessionId }) => ({ title, detail, sessionId })) });
      case "GET /api/session": return view ? send(200, { ...this.brief(id, view), items: view.items.slice(-MAX_ITEMS).flatMap(simple) }) : send(404, { error: "That session is closed." });
      case "GET /api/events": {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        res.write(": hello\n\n");
        this.listeners.set(res, device.id);
        const alive = setInterval(() => res.write(": still here\n\n"), 25_000);
        res.on("close", () => { clearInterval(alive); this.listeners.delete(res); });
        return;
      }
      case "POST /api/send": {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!view || !text || text.length > 20_000) return send(400, { error: view ? "Write something first." : "That session is closed." });
        // An envelope typed here would look like it came from another agent.
        if (parseEnvelope(text)) return send(400, { error: "That can't be sent." });
        // Queued first: onUser() lets held letters go, and the user's own message comes before those.
        this.core.enqueue(id, text, "user");
        this.core.onUser(id, { kind: "send", text });
        return send(200, {});
      }
      case "POST /api/stop": {
        if (!view) return send(400, { error: "That session is closed." });
        this.core.stop(id);
        return send(200, {});
      }
      case "POST /api/decide": {
        const ask = view?.items.find((i) => i.type === "permission" && i.id === body.ask);
        const option = ask?.type === "permission" && !ask.decision ? ask.options.find((o) => o.id === body.decision)?.id : undefined;
        if (!option) return send(409, { error: "That was already answered." });
        const cmd = { kind: "permission" as const, id: String(body.ask), decision: option as PermissionOption["id"] };
        this.core.command(id, cmd);
        this.core.onUser(id, cmd);
        return send(200, {});
      }
      default: return send(404, { error: "Not found" });
    }
  }

  private enter(body: Record<string, unknown>, send: (status: number, body: unknown, headers?: Record<string, string>) => void) {
    const c = this.code;
    if (!c || Date.now() > c.until) { this.code = undefined; return send(403, { error: "This code has run out. Make a new one in Agent Zoo's settings." }); }
    if (typeof body.code !== "string" || !same(body.code, c.value)) {
      if (++c.tries >= TRIES) this.code = undefined;
      return send(403, { error: "That code isn't right. Scan it again, or make a new one in Agent Zoo's settings." });
    }
    this.code = undefined; // works once
    const secret = randomBytes(32).toString("base64url");
    const name = String(body.name ?? "").replace(/[^\w .,'()-]/g, "").trim().slice(0, 40) || "A device";
    this.devices.value.list.push({ id: randomBytes(6).toString("hex"), name, hash: hash(secret), seen: Date.now() });
    this.devices.save();
    this.changed();
    send(200, {}, { "set-cookie": `${COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
  }

  private who(req: IncomingMessage): Device | undefined {
    const secret = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? "")?.[1];
    if (!secret) return undefined;
    const h = hash(secret);
    return this.devices.value.list.find((d) => same(d.hash, h));
  }

  private brief(id: string, v: Session) {
    const p = this.core.me(id);
    return { id, agent: v.info.agent, name: p?.handle ?? v.info.agent, title: p?.title ?? v.title ?? v.info.title, folder: v.info.cwd.split(/[\\/]/).filter(Boolean).pop() ?? "", status: p?.status ?? "idle", queued: this.core.queued(id).length };
  }
  private list() { return [...this.views].filter(([id]) => !this.core.isSide(id)).map(([id, v]) => this.brief(id, v)).reverse(); }
}

/** What the phone shows of one item in the chat. */
function simple(i: Item): Record<string, unknown>[] {
  switch (i.type) {
    case "user": { const all = parseEnvelopes(i.text); return all.length ? all.map((e) => ({ type: "letter", from: e.attrs.from ?? "Agent Zoo", text: e.body })) : [{ type: "user", text: [i.images && `[${picturesNote(i.images.length)}]`, i.text].filter(Boolean).join(" ") }]; }
    case "assistant": return i.text ? [{ type: "agent", text: i.text }] : [];
    case "tool": return [{ type: "tool", text: `${i.name}: ${i.title}`.slice(0, 200), ok: i.ok }];
    case "permission": return [{ type: "ask", id: i.id, name: i.name, title: i.title, reason: i.reason, question: i.question, decision: i.decision && (i.options.find((o) => o.id === i.decision)?.label ?? "Answered"),
      detail: i.decision ? undefined : (typeof i.input.command === "string" ? i.input.command : i.diff ? i.diff.flatMap((h) => h.lines).join("\n") : i.question ? undefined : JSON.stringify(i.input, null, 1)), options: i.options }];
    case "error": return [{ type: "error", text: i.message }];
    case "notice": return [{ type: "notice", text: i.text }];
    default: return [];
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > 100_000) return {}; chunks.push(c as Buffer); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
