// The phone app server: watch, answer, and start agents in known projects from a phone or another
// computer on the same network. Off by default. A device gets in once with a one-time link (a QR
// code in Settings) and keeps its own hashed secret, which the user can revoke at any time.
// Plain HTTP on a LAN isn't encrypted; see docs/PHONE.md for using it away from home with HTTPS.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { basename, resolve } from "node:path";
import { inOrder, type Level } from "@shared/board";
import { WAITS_FOR_RESET } from "@shared/budget";
import { splitNote } from "@shared/tasks";
import { AGENT_MODES } from "@shared/commands";
import { CREW_PAUSED } from "@shared/crews";
import type { AgentEvent, AgentId, PermissionOption, ToolResult } from "@shared/events";
import { WAITING_FOR_SPOT } from "@shared/helpers";
import { picturesNote } from "@shared/images";
import { EFFORTS, matchModel } from "@shared/models";
import { parseEnvelope, parseEnvelopes, type Need } from "@shared/together";
import { apply, newSession, type Item, type Session } from "../../../renderer/src/state";
import type { ZooCore } from "../core";
import appJs from "./app.js?raw";
import { ICON_SVG, iconPng } from "./icon";
import markdownJs from "./markdown.js?raw";
import page from "./page.html?raw";
import { qrCode } from "./qr";
import styleCss from "./style.css?raw";
import swJs from "./sw.js?raw";

const AGENTS: readonly AgentId[] = ["claude", "codex", "grok", "gemini"];
const PAIR_MS = 10 * 60_000;
const TRIES = 5;
const PAIR_WINDOW_MS = 5 * 60_000;
const PAIR_LIMIT = 10;
const MAX_TRACKED_IPS = 200;
const MAX_BODY = 64 * 1024;
const MAX_TEXT = 20_000;
const MAX_ANSWER = 2000;
const MAX_TOOL_DETAIL = 4000;
const MAX_STREAMS_PER_DEVICE = 10;
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const COOKIE = "zoo";
const MAX_ITEMS = 150;
const MODEL_SAFE = /^[a-zA-Z0-9._:/[\]-]{1,100}$/;
const TS_NET_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net(?::\d{1,5})?$/i;

const RESOLVED: Record<string, string> = { allow: "Allowed once", allow_always: "Always allowed", deny: "Denied" };

const BASE_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const MANIFEST = JSON.stringify({
  name: "Agent Zoo",
  short_name: "Agent Zoo",
  description: "Watch and answer your coding agents from your phone.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#faf9f7",
  theme_color: "#c4623d",
  icons: [
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
  ],
});

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isLoopback = (addr?: string) => addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
const projectIdOf = (path: string) => `p_${hash(resolve(path)).slice(0, 12)}`;

interface Device { id: string; name: string; hash: string; seen: number }
interface DesktopSync { projects: string[]; modes: Partial<Record<AgentId, string>> }
interface KnownProject { id: string; path: string; name: string; hint?: string; updatedAt: number }

class BodyError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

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

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** Computes disambiguating parent hints for projects sharing the same folder name. */
function projectHints(projects: { id: string; name: string; path: string }[]): Map<string, string> {
  const hints = new Map<string, string>();
  const above = (p: string) => p.split(/[\\/]/).filter(Boolean).slice(0, -1);
  for (const p of projects) {
    const twins = projects.filter((o) => o.id !== p.id && o.name === p.name);
    if (!twins.length) continue;
    const mine = above(p.path);
    let depth = 1;
    while (depth < mine.length && twins.some((o) => above(o.path).slice(-depth).join("/") === mine.slice(-depth).join("/"))) depth++;
    hints.set(p.id, mine.slice(-depth).join("/") || "/");
  }
  return hints;
}

export class PhoneServer {
  private server: Server | undefined;
  private devices;
  private desktop;
  private code: { value: string; until: number; tries: number } | undefined;
  private views = new Map<string, Session>();
  private updatedAt = new Map<string, number>();
  private seenAt = new Map<string, number>();
  private listeners = new Map<ServerResponse, string>(); // open event streams → device id
  private needs: (Need & { source: string })[] = [];
  private stale = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private pairAttempts = new Map<string, number[]>();
  changed: () => void = () => {};

  private port = 0;

  constructor(private core: ZooCore) {
    this.devices = core.store<{ list: Device[] }>("devices", { list: [] });
    this.desktop = core.store<DesktopSync>("phone-desktop", { projects: [], modes: {} });
    this.needs = core.allNeeds();
    // Kept from the start, so switching the phone on later shows what already happened.
    core.on("opened", (id) => {
      const s = core.state(id);
      if (!s) return;
      this.views.set(id, newSession(s.info));
      this.updatedAt.set(id, Date.now());
      this.poke("*");
    });
    core.on("closed", (id) => {
      this.views.delete(id);
      this.updatedAt.delete(id);
      this.poke("*");
    });
    core.on("event", (id, e) => this.onEvent(id, e));
    core.on("needs", (all) => { this.needs = all; this.poke("*"); });
    core.on("queue", () => this.poke("*"));
  }

  /** Receives desktop-known project folders and default approval modes via Electron IPC (never from HTTP). */
  syncDesktop(data: { projects?: string[]; modes?: Partial<Record<AgentId, string>> }) {
    let dirty = false;
    if (Array.isArray(data.projects)) {
      const next = [...new Set(data.projects
        .filter((p): p is string => typeof p === "string" && p.length > 0 && !p.includes("\0"))
        .map((p) => resolve(p))
        .filter(isDirectory))].slice(0, 100);
      if (JSON.stringify(next) !== JSON.stringify(this.desktop.value.projects)) {
        this.desktop.value.projects = next;
        dirty = true;
      }
    }
    if (data.modes && typeof data.modes === "object") {
      const clean: Partial<Record<AgentId, string>> = {};
      for (const agent of AGENTS) {
        const m = data.modes[agent];
        if (typeof m === "string" && (m === "default" || (agent !== "grok" && AGENT_MODES[agent].some((x) => x.id === m)))) {
          clean[agent] = m;
        }
      }
      if (JSON.stringify(clean) !== JSON.stringify(this.desktop.value.modes)) {
        this.desktop.value.modes = clean;
        dirty = true;
      }
    }
    if (dirty) { this.desktop.save(); this.poke("*"); }
  }

  private onEvent(id: string, e: AgentEvent) {
    const v = this.views.get(id);
    if (!v) return;
    this.views.set(id, apply(v, structuredClone(e))); // apply() changes items in place; the page got the original
    this.updatedAt.set(id, Date.now());
    this.poke(id);
    if (e.kind === "permission.request" || e.kind === "permission.resolved" || e.kind === "turn.started" || e.kind === "turn.done" || e.kind === "user.message" || e.kind === "exited") {
      this.poke("*");
    }
  }

  state() { return { addresses: addresses(), port: this.port, devices: this.devices.value.list.map(({ id, name, seen }) => ({ id, name, seen })) }; }

  start(port: number, host = "0.0.0.0"): Promise<void> {
    this.stop();
    this.port = port;
    const s = (this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json", ...BASE_HEADERS });
        if (!res.writableEnded) res.end(JSON.stringify({ error: "Something went wrong." }));
      });
    }));
    s.headersTimeout = 10_000;
    s.requestTimeout = 30_000;
    s.maxConnections = 100;
    return new Promise((resolveDone, reject) => {
      s.once("error", reject);
      s.listen(this.port, host, () => resolveDone());
      s.unref();
    });
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.code = undefined;
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
    this.listeners.clear();
  }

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

  /** Tells open pages what changed, at most twice a second. "*": the home list / needs. */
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

  private isHttpsProxy(req: IncomingMessage): boolean {
    return isLoopback(req.socket.remoteAddress) && String(req.headers["x-forwarded-proto"] ?? "").toLowerCase() === "https";
  }

  /** Blocks DNS rebinding by allowing only this computer's own host/port (or *.ts.net via local loopback proxy). */
  private allowedHost(req: IncomingMessage): string | undefined {
    const raw = req.headers.host;
    if (typeof raw !== "string" || !raw || /[\s/\\@]/.test(raw)) return undefined;
    const host = raw.toLowerCase();
    const p = this.port;
    const local = new Set([`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`, ...addresses().map((ip) => `${ip}:${p}`)]);
    if (local.has(host)) return raw;
    if (isLoopback(req.socket.remoteAddress)) {
      if (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || TS_NET_HOST.test(host)) return raw;
    }
    return undefined;
  }

  /** Blocks cross-site requests (CSRF and cross-origin API reads). */
  private allowedOrigin(req: IncomingMessage, host: string, isApi: boolean): boolean {
    const post = req.method === "POST";
    const sfs = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
    if (isApi && sfs && sfs !== "same-origin" && sfs !== "none") return false;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      try {
        const u = new URL(origin);
        const okProto = u.protocol === "http:" || (u.protocol === "https:" && this.isHttpsProxy(req));
        if (!okProto || u.host.toLowerCase() !== host.toLowerCase()) return false;
      } catch { return false; }
    }
    if (post) {
      const ct = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (ct !== "application/json") return false;
      if (origin === undefined && req.headers.referer) {
        try {
          if (new URL(req.headers.referer).host.toLowerCase() !== host.toLowerCase()) return false;
        } catch { return false; }
      }
    }
    return true;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...BASE_HEADERS, ...headers });
      res.end(JSON.stringify(body));
    };
    const sendStatic = (type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
      res.writeHead(200, { "content-type": type, ...BASE_HEADERS, ...extra });
      if (req.method === "HEAD") res.end();
      else res.end(body);
    };

    const host = this.allowedHost(req);
    if (!host) return send(403, { error: "Not allowed" });

    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
      return send(405, { error: "Method not allowed" }, { allow: "GET, HEAD, POST" });
    }

    const url = new URL(req.url ?? "/", "http://x");
    const isApi = url.pathname.startsWith("/api/");
    if (!this.allowedOrigin(req, host, isApi)) return send(403, { error: "Not allowed" });

    // Static app shell & PWA assets: contain zero user data, served with strict CSP (no inline script/style).
    if (req.method === "GET" || req.method === "HEAD") {
      switch (url.pathname) {
        case "/": return sendStatic("text/html; charset=utf-8", page, { "content-security-policy": PAGE_CSP });
        case "/assets/style.css": return sendStatic("text/css; charset=utf-8", styleCss);
        case "/assets/markdown.js": return sendStatic("application/javascript; charset=utf-8", markdownJs);
        case "/assets/app.js": return sendStatic("application/javascript; charset=utf-8", appJs);
        case "/sw.js": return sendStatic("application/javascript; charset=utf-8", swJs, { "service-worker-allowed": "/" });
        case "/manifest.webmanifest": return sendStatic("application/manifest+json; charset=utf-8", MANIFEST);
        case "/icon.svg": return sendStatic("image/svg+xml; charset=utf-8", ICON_SVG);
        case "/icon-192.png": return sendStatic("image/png", iconPng(192));
        case "/icon-512.png": return sendStatic("image/png", iconPng(512));
      }
    }

    const post = req.method === "POST";
    let body: Record<string, unknown> = {};
    if (post) {
      try { body = await readJson(req); }
      catch (err) {
        if (err instanceof BodyError) return send(err.status, { error: err.message }, err.status === 413 ? { connection: "close" } : {});
        return send(400, { error: "Invalid request." });
      }
    }

    if (post && url.pathname === "/api/pair") return this.enter(req, body, send);

    const device = this.who(req);
    if (!device) return send(401, { error: "This device isn't connected yet. Scan the code in Agent Zoo's settings." });
    if (Date.now() - device.seen > 60_000) { device.seen = Date.now(); this.devices.save(); }

    const id = String((post ? body.id : url.searchParams.get("id")) ?? "");
    const view = this.views.get(id);
    switch (`${req.method} ${url.pathname}`) {
      case "GET /api/state": return send(200, {
        needs: this.orderedNeeds(),
        sessions: this.list(),
        projects: this.knownProjects().map(({ id: pid, name, hint, updatedAt }) => ({ id: pid, name, ...(hint && { hint }), updatedAt })),
        agents: AGENTS,
        usage: this.usage(),
      });
      case "GET /api/session": return view
        ? send(200, { ...this.brief(id, view), items: view.items.slice(-MAX_ITEMS).flatMap(simple) })
        : send(404, { error: "That session is closed." });
      case "GET /api/models": {
        const agent = url.searchParams.get("agent") as AgentId;
        if (!AGENTS.includes(agent)) return send(400, { error: "Choose claude, codex, grok or gemini." });
        const list = await this.core.models(agent).catch(() => []);
        return send(200, { agent, models: list.map(({ id: mid, label, description, efforts }) => ({ id: mid, label, ...(description && { description }), ...(efforts?.length && { efforts }) })) });
      }
      case "GET /api/events": {
        // Keep per-device stream count bounded so a sleeping phone can't exhaust connections.
        const own = [...this.listeners.entries()].filter(([, d]) => d === device.id).map(([r]) => r);
        while (own.length >= MAX_STREAMS_PER_DEVICE) {
          const oldest = own.shift()!;
          this.listeners.delete(oldest);
          oldest.end();
        }
        req.setTimeout(0);
        res.setTimeout(0);
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "x-accel-buffering": "no", ...BASE_HEADERS });
        res.write("event: ping\ndata: 1\n\n");
        this.listeners.set(res, device.id);
        const alive = setInterval(() => { if (!res.writableEnded) res.write("event: ping\ndata: 1\n\n"); }, 20_000);
        alive.unref();
        res.on("close", () => { clearInterval(alive); this.listeners.delete(res); });
        return;
      }
      case "POST /api/send": {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!view || !text || text.length > MAX_TEXT) return send(400, { error: view ? (text ? "That message is too long." : "Write something first.") : "That session is closed." });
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
        const decision = ask?.type === "permission" && !ask.decision ? validateDecision(ask, body.decision) : undefined;
        if (!decision) return send(409, { error: "That was already answered or isn't an available choice." });
        const cmd = { kind: "permission" as const, id: String(body.ask), decision };
        this.core.command(id, cmd);
        this.core.onUser(id, cmd);
        return send(200, {});
      }
      case "POST /api/problem": {
        const proj = this.knownProjects().find((p) => p.id === body.projectId);
        if (!proj) return send(403, { error: "Choose a project Agent Zoo already knows." });
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return send(400, { error: "Write something first." });
        try { await this.core.onCall("tasks:add", { project: proj.path, problem: true, ...splitNote(text) }); }
        catch (err) { return send(400, { error: (err as Error).message }); }
        return send(200, {});
      }
      case "POST /api/start": return this.startSession(body, send);
      default: return send(404, { error: "Not found" });
    }
  }

  /** How full each plan limit is and when it starts again; the phone writes the time in its own time zone. */
  private usage() {
    const all = this.core.usage(), now = Date.now();
    return AGENTS.flatMap((agent) => {
      const u = all[agent];
      if (!u || u.billing === "api_key" || !u.windows.length) return [];
      return [{ agent, windows: u.windows.map((w) => ({ label: w.label, usedPct: w.resetsAt && w.resetsAt * 1000 <= now ? 0 : w.usedPct, resetsAt: w.resetsAt })) }];
    });
  }

  private async startSession(body: Record<string, unknown>, send: (status: number, body: unknown, headers?: Record<string, string>) => void) {
    // Security: the phone may never raise or choose a permission mode, and never supply an arbitrary folder path.
    if (body.permissionMode !== undefined || body.mode !== undefined) {
      return send(403, { error: "Permission level can't be changed from the phone." });
    }
    if (body.cwd !== undefined || body.path !== undefined || body.folder !== undefined) {
      return send(403, { error: "Choose a project Agent Zoo already knows." });
    }
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    const proj = this.knownProjects().find((p) => p.id === projectId);
    if (!proj) return send(403, { error: "Choose a project Agent Zoo already knows." });

    const agent = body.agent as AgentId;
    if (!AGENTS.includes(agent)) return send(400, { error: "Choose claude, codex, grok or gemini." });

    let model = typeof body.model === "string" ? body.model.trim() || undefined : undefined;
    let effort = typeof body.effort === "string" ? body.effort.trim().toLowerCase() || undefined : undefined;
    if (body.model !== undefined && typeof body.model !== "string") return send(400, { error: "Invalid model." });
    if (body.effort !== undefined && typeof body.effort !== "string") return send(400, { error: "Invalid effort." });
    if (model || effort) {
      const list = await this.core.models(agent).catch(() => []);
      if (list.length) {
        try { ({ model, effort } = matchModel(agent, list, model, effort)); }
        catch (err) { return send(400, { error: (err as Error).message }); }
      } else {
        if (model && !MODEL_SAFE.test(model)) return send(400, { error: "Invalid model name." });
        if (effort && !EFFORTS.includes(effort)) return send(400, { error: "Invalid effort level." });
      }
    }

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (body.prompt !== undefined && typeof body.prompt !== "string") return send(400, { error: "Invalid message." });
    if (prompt.length > MAX_TEXT) return send(400, { error: "That message is too long." });
    if (prompt && parseEnvelope(prompt)) return send(400, { error: "That can't be sent." });

    // Use the desktop's own default permission mode for this agent (never elevated from the phone).
    const desktopMode = this.desktop.value.modes[agent];
    const permissionMode = desktopMode && desktopMode !== "default" && agent !== "grok" && AGENT_MODES[agent].some((m) => m.id === desktopMode)
      ? desktopMode
      : undefined;

    const info = this.core.open({ agent, cwd: proj.path, project: proj.path, permissionMode, model, effort });
    if (prompt) {
      this.core.enqueue(info.id, prompt, "user");
      this.core.onUser(info.id, { kind: "send", text: prompt });
    }
    const created = this.views.get(info.id);
    return send(200, created ? this.brief(info.id, created) : { id: info.id });
  }

  private enter(req: IncomingMessage, body: Record<string, unknown>, send: (status: number, body: unknown, headers?: Record<string, string>) => void) {
    const ip = req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const recent = (this.pairAttempts.get(ip) ?? []).filter((t) => now - t < PAIR_WINDOW_MS);
    if (recent.length >= PAIR_LIMIT) {
      const waitSec = Math.max(1, Math.ceil((PAIR_WINDOW_MS - (now - recent[0]!)) / 1000));
      return send(429, { error: "Too many attempts. Wait a few minutes and try again." }, { "retry-after": String(waitSec) });
    }
    recent.push(now);
    if (this.pairAttempts.size >= MAX_TRACKED_IPS && !this.pairAttempts.has(ip)) {
      const firstKey = this.pairAttempts.keys().next().value;
      if (firstKey) this.pairAttempts.delete(firstKey);
    }
    this.pairAttempts.set(ip, recent);

    const c = this.code;
    if (!c || now > c.until) { this.code = undefined; return send(403, { error: "This code has run out. Make a new one in Agent Zoo's settings." }); }
    if (typeof body.code !== "string" || !same(body.code, c.value)) {
      if (++c.tries >= TRIES) this.code = undefined;
      return send(403, { error: "That code isn't right. Scan it again, or make a new one in Agent Zoo's settings." });
    }
    this.code = undefined; // works once
    const secret = randomBytes(32).toString("base64url");
    const name = String(body.name ?? "").replace(/[^\w .,'()-]/g, "").trim().slice(0, 40) || "A device";
    this.devices.value.list.push({ id: randomBytes(6).toString("hex"), name, hash: hash(secret), seen: now });
    this.devices.save();
    this.changed();
    const secure = this.isHttpsProxy(req) ? "; Secure" : "";
    send(200, {}, { "set-cookie": `${COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}` });
  }

  private who(req: IncomingMessage): Device | undefined {
    const secret = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? "")?.[1];
    if (!secret) return undefined;
    const h = hash(secret);
    let found: Device | undefined;
    for (const d of this.devices.value.list) {
      if (same(d.hash, h)) found = d;
    }
    return found;
  }

  private firstSeen(key: string): number {
    let at = this.seenAt.get(key);
    if (at === undefined) {
      at = Date.now();
      this.seenAt.set(key, at);
    }
    return at;
  }

  /** Known projects Agent Zoo already tracks (open sessions, people directory, and desktop-synced projects). */
  private knownProjects(): KnownProject[] {
    const map = new Map<string, number>();
    const add = (p: string | undefined, at: number) => {
      if (!p) return;
      const full = resolve(p);
      if (!isDirectory(full)) return;
      const prev = map.get(full) ?? 0;
      if (at >= prev) map.set(full, at);
    };
    for (const [id, v] of this.views) {
      if (this.core.isSide(id)) continue;
      const p = this.core.me(id);
      add(p?.project ?? v.info.project ?? v.info.cwd, this.updatedAt.get(id) ?? p?.updatedAt ?? Date.now());
    }
    for (const p of this.core.people()) {
      if (!p.guest) add(p.project, p.updatedAt);
    }
    for (const p of this.desktop.value.projects) add(p, 0);

    const list = [...map.entries()]
      .map(([path, updatedAt]) => ({ id: projectIdOf(path), path, name: basename(path) || path, updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
    const hints = projectHints(list);
    return list.map((p) => ({ ...p, hint: hints.get(p.id) }));
  }

  /** Everything waiting for the user, ordered by urgency like src/shared/board.ts. */
  private orderedNeeds() {
    type PhoneNeed = {
      id: string;
      level: Level;
      at: number;
      kind: "approval" | "question" | "letter" | "helper" | "browser" | "crew" | "automation" | "held" | "need";
      title: string;
      detail?: string;
      sessionId?: string;
      askId?: string;
      agent?: AgentId;
      pane?: string;
      answerable: boolean;
    };
    const items: PhoneNeed[] = [];
    const activeKeys = new Set<string>();

    // 1. Unanswered approvals and questions inside open sessions (level 0 — stops the agent).
    for (const [id, v] of this.views) {
      if (this.core.isSide(id)) continue;
      const p = this.core.me(id);
      const who = p?.handle ?? v.info.agent;
      for (const item of v.items) {
        if (item.type !== "permission" || item.decision) continue;
        const key = `ask:${id}:${item.id}`;
        activeKeys.add(key);
        items.push({
          id: key,
          level: 0,
          at: this.firstSeen(key),
          kind: item.question ? "question" : "approval",
          title: `${who} ${item.question ? "has a question" : "needs approval"}`,
          detail: item.title,
          sessionId: id,
          askId: item.id,
          agent: v.info.agent,
          answerable: true,
        });
      }
    }

    // 2. Module needs (mail, helpers, crews, automation, browser).
    const kindFor = (source: string): PhoneNeed["kind"] =>
      source === "mail" ? "letter" : source === "helpers" ? "helper" : source === "browser" ? "browser" : source === "crews" ? "crew" : source === "automation" ? "automation" : "need";
    for (const n of this.needs) {
      const key = `need:${n.source}:${n.id}`;
      activeKeys.add(key);
      const openSession = n.sessionId && this.views.has(n.sessionId) ? n.sessionId : undefined;
      items.push({
        id: key,
        level: n.level ?? 2,
        at: n.at ?? this.firstSeen(key),
        kind: kindFor(n.source),
        title: n.title,
        detail: n.detail,
        sessionId: openSession,
        pane: n.pane,
        answerable: false,
      });
    }

    // 3. Held queued messages (matching desktop NeedsYou.tsx).
    for (const q of this.core.queued()) {
      if (!q.held || q.held === WAITING_FOR_SPOT || q.held === CREW_PAUSED || q.held.startsWith(WAITS_FOR_RESET)) continue;
      const openSession = this.views.has(q.sessionId) ? q.sessionId : undefined;
      const p = openSession ? this.core.me(openSession) : undefined;
      items.push({
        id: `held:${q.id}`,
        level: 2,
        at: q.createdAt,
        kind: "held",
        title: p ? `${p.handle} has a held message` : "A message is on hold",
        detail: q.held,
        sessionId: openSession,
        answerable: false,
      });
    }

    // Clean up old firstSeen entries so memory never grows.
    for (const k of this.seenAt.keys()) if (!activeKeys.has(k)) this.seenAt.delete(k);

    return inOrder(items);
  }

  private brief(id: string, v: Session) {
    const p = this.core.me(id);
    const projectPath = resolve(p?.project ?? v.info.project ?? v.info.cwd);
    const waitingCount = v.items.filter((i) => i.type === "permission" && !i.decision).length;
    return {
      id,
      agent: v.info.agent,
      name: p?.handle ?? v.info.agent,
      title: p?.title ?? v.title ?? v.info.title,
      projectId: projectIdOf(projectPath),
      projectName: basename(projectPath) || projectPath,
      folder: basename(v.info.cwd) || v.info.cwd,
      status: p?.status ?? (waitingCount ? "waiting" : v.running ? "running" : "idle"),
      model: v.model ?? p?.model,
      updatedAt: this.updatedAt.get(id) ?? p?.updatedAt ?? Date.now(),
      queued: this.core.queued(id).length,
      waitingCount,
    };
  }

  private list() {
    const raw = [...this.views]
      .filter(([id]) => !this.core.isSide(id))
      .map(([id, v]) => this.brief(id, v));
    // Add project hints when two open projects share a folder name.
    const hintMap = new Map(this.knownProjects().map((p) => [p.id, p.hint]));
    return raw
      .map((s) => ({ ...s, ...(hintMap.get(s.projectId) && { projectHint: hintMap.get(s.projectId) }) }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

/** Validates a permission/question decision, including open "words" and "several" answers. */
function validateDecision(ask: Extract<Item, { type: "permission" }>, raw: unknown): PermissionOption["id"] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const exact = ask.options.find((o) => o.id === raw);
  if (exact) return exact.id;
  if ((ask.open === "words" || ask.open === "several") && raw.startsWith("choice:=")) {
    const words = raw.slice(8).trim();
    if (!words || words.length > MAX_ANSWER || parseEnvelope(words)) return undefined;
    return `choice:=${words}`;
  }
  return undefined;
}

function resolvedLabel(i: Extract<Item, { type: "permission" }>): string {
  if (!i.decision) return "";
  return i.options.find((o) => o.id === i.decision && o.id.startsWith("choice:"))?.label
    ?? (i.decision.startsWith("choice:=") ? i.decision.slice(8) : i.question ? "Not answered" : RESOLVED[i.decision] ?? "Answered");
}

function clip(text: string, max = MAX_TOOL_DETAIL): string {
  return text.length > max ? `${text.slice(0, max)}\n… (cut short)` : text;
}

function formatToolResult(r?: ToolResult): string | undefined {
  if (!r) return undefined;
  switch (r.kind) {
    case "shell": return [r.stdout, r.stderr].filter(Boolean).join("\n").trim() || undefined;
    case "edit": return r.hunks.flatMap((h) => h.lines).join("\n") || undefined;
    case "read": return r.content || undefined;
    case "text": return r.text || undefined;
  }
}

function toolDetail(i: Extract<Item, { type: "tool" }>): string | undefined {
  const parts: string[] = [];
  if (typeof i.input.command === "string" && i.input.command.trim()) parts.push(`$ ${i.input.command.trim()}`);
  else if (typeof i.input.file_path === "string") parts.push(i.input.file_path);
  else if (typeof i.input.path === "string") parts.push(i.input.path);
  const out = formatToolResult(i.result) ?? i.live;
  if (out) parts.push(out);
  const joined = parts.join("\n\n").trim();
  return joined ? clip(joined) : undefined;
}

/** What the phone shows of one item in the chat. */
function simple(i: Item): Record<string, unknown>[] {
  switch (i.type) {
    case "user": {
      const all = parseEnvelopes(i.text);
      return all.length
        ? all.map((e, n) => ({ type: "letter", id: `${i.id}:${n}`, kind: e.kind, from: e.attrs.from ?? "Agent Zoo", text: e.body }))
        : [{ type: "user", id: i.id, text: [i.images && `[${picturesNote(i.images.length)}]`, i.text].filter(Boolean).join(" ") }];
    }
    case "assistant": return i.text ? [{ type: "agent", id: i.id, text: i.text, streaming: i.streaming }] : [];
    case "tool": return [{
      type: "tool",
      id: i.id,
      tool: i.tool,
      name: i.name,
      title: i.title.slice(0, 200),
      text: `${i.name}: ${i.title}`.slice(0, 200),
      ok: i.ok,
      running: i.ok === undefined,
      approval: i.approval,
      detail: toolDetail(i),
    }];
    case "permission": return [{
      type: "ask",
      id: i.id,
      tool: i.tool,
      name: i.name,
      title: i.title,
      reason: i.reason,
      question: i.question,
      open: i.open,
      decision: i.decision ? resolvedLabel(i) : undefined,
      denied: i.decision === "deny",
      detail: i.decision ? undefined : (
        typeof i.input.command === "string" ? i.input.command
          : i.diff ? clip(i.diff.flatMap((h) => h.lines).join("\n"))
            : i.question ? undefined : clip(JSON.stringify(i.input, null, 2))
      ),
      options: i.options,
    }];
    case "error": return [{ type: "error", id: i.id, text: i.message }];
    case "notice": return [{ type: "notice", id: i.id, text: i.text }];
    default: return [];
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const len = req.headers["content-length"];
  if (len !== undefined) {
    const n = Number(len);
    if (!Number.isFinite(n) || n < 0) throw new BodyError(400, "Invalid content length.");
    if (n > MAX_BODY) throw new BodyError(413, "Request is too large.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new BodyError(413, "Request is too large.");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  let v: unknown;
  try { v = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new BodyError(400, "Invalid JSON."); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new BodyError(400, "Expected a JSON object.");
  return v as Record<string, unknown>;
}
