// The page an agent uses in the Browser pane, driven through Chromium's DevTools protocol. It
// follows together/browser.ts, which decides; here are the limits a page can't talk its way out of:
//  - its own in-memory storage, no permissions (camera, location, clipboard, ...), no downloads,
//    no file choosers, no pop-up windows, no message boxes, no client certificates
//  - every navigation of the page goes through the Gate, in the page's events (which keeps the page
//    where it is) and again at the network (which catches whatever way there is besides)
//  - scripts of ours run in an isolated world, so the page can't swap the functions they use.

import { nativeImage, session, type Session, type WebContents, type WebPreferences } from "electron";
import { secretField, siteOf, type Field } from "@shared/browser";
import { loadError } from "../renderer/src/browser-url";
import { plainUserAgent } from "./browser-pane";
import { PrivateField, type AgentPage, type Gate, type PageHost, type Target } from "./together/browser";
import { outline, type AxNode, type DomNode, type Ref } from "./together/page-outline";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const COMMAND_MS = 8000;
/** Pictures are made at most this wide: enough to read, and small enough to send. */
const SHOT_WIDTH = 1100;
const GONE = "That's no longer on the page. Read the page again.";

export class AgentPages implements PageHost {
  private gates = new Map<string, Gate>();
  private pages = new Map<string, Page>();
  private ready = new Set<string>();
  private waiting = new Set<() => void>();

  /** A page may be made with this partition right now. */
  expects(partition: string | undefined): boolean { return partition !== undefined && this.gates.has(partition); }
  /** Settings of the <webview>, on top of the ones every page gets. */
  preferences(prefs: WebPreferences): void {
    prefs.disableDialogs = true;       // a message box would hold everything up
    prefs.focusOnNavigation = false;   // the user may be typing in the chat
    prefs.plugins = false;
  }
  prepare(partition: string, gate: Gate): void {
    this.gates.set(partition, gate);
    if (this.ready.has(partition)) return;
    this.ready.add(partition);
    this.setUp(session.fromPartition(partition), partition);
  }
  private setUp(s: Session, partition: string) {
    plainUserAgent(s);
    // The session outlives a visit, so it looks up who's in charge each time.
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.on("will-download", (e) => e.preventDefault());
    s.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (d, callback) => {
      const ok = d.resourceType === "mainFrame" ? Boolean(this.gates.get(partition)?.go(d.url, "request")) : /^(https?|wss?|data|blob):/i.test(d.url);
      callback({ cancel: !ok });
    });
  }
  /** A <webview> came up. False when it isn't an agent's page. */
  attached(contents: WebContents): boolean {
    for (const partition of this.ready) {
      if (session.fromPartition(partition) !== contents.session) continue;
      const page = new Page(contents, () => this.gates.get(partition));
      this.pages.set(partition, page);
      contents.once("destroyed", () => { if (this.pages.get(partition) === page) this.pages.delete(partition); });
      for (const w of [...this.waiting]) w();
      return true;
    }
    return false;
  }
  async page(partition: string, ms: number): Promise<AgentPage> {
    const end = Date.now() + ms;
    for (;;) {
      const p = this.pages.get(partition);
      if (p) return p;
      const left = end - Date.now();
      if (left <= 0) throw new Error("The Browser pane didn't open. Try again.");
      await new Promise<void>((resolve) => {
        const go = () => { clearTimeout(timer); this.waiting.delete(go); resolve(); };
        const timer = setTimeout(go, left);
        this.waiting.add(go);
      });
    }
  }
  close(partition: string) { this.gates.delete(partition); }
  forget(partition: string) {
    this.close(partition);
    if (!this.ready.has(partition)) return;
    const s = session.fromPartition(partition);
    void s.clearStorageData().catch(() => {});
    void s.clearCache().catch(() => {});
  }
}

/** Runs on an element, in our isolated world: what kind of thing it is. */
const ABOUT = `function () {
  const e = this, a = (n) => (e.getAttribute && e.getAttribute(n)) || "";
  const tag = e.nodeName.toLowerCase(), style = e.nodeType === 1 ? getComputedStyle(e) : {};
  return { tag, type: tag === "input" ? String(e.type) : "", autocomplete: a("autocomplete"), name: a("name"), id: a("id"), placeholder: a("placeholder"),
    masked: Boolean(style.webkitTextSecurity && style.webkitTextSecurity !== "none"), editable: Boolean(e.isContentEditable),
    off: Boolean(e.disabled || e.readOnly), href: tag === "a" || tag === "area" ? String(e.href) : "",
    file: tag === "input" && e.type === "file" || tag === "label" && Boolean(e.control && e.control.type === "file") };
}`;
interface About extends Field { tag: string; editable: boolean; off: boolean; href: string; file: boolean }

/** Whether a click at x, y reaches this element, and not something on top of it. */
const REACHES = `function (x, y) {
  let hit = this.getRootNode().elementFromPoint(x, y);
  const el = this.nodeType === 1 ? this : this.parentElement;
  return Boolean(hit && el && (hit === el || el.contains(hit) || hit.contains(el) || (el.labels && [...el.labels].some((l) => l.contains(hit)))));
}`;
const SELECT_ALL = `function () {
  if (this.select) { this.select(); return; }
  const r = document.createRange(); r.selectNodeContents(this);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}`;
/** Lists, dates, colours: set at once, with the events a page expects. */
const SET = `function (text) {
  const say = () => { for (const t of ["input", "change"]) this.dispatchEvent(new Event(t, { bubbles: true })); };
  if (this.nodeName === "SELECT") {
    const want = text.trim().toLowerCase(), all = [...this.options].filter((o) => !o.disabled);
    const o = all.find((x) => x.label.trim().toLowerCase() === want) || all.find((x) => x.value.toLowerCase() === want) || all.find((x) => want && x.label.toLowerCase().includes(want));
    if (!o) return "That list has no such option. It has: " + all.slice(0, 30).map((x) => x.label.trim().slice(0, 60)).join(", ");
    o.selected = true; say(); return "";
  }
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(this, text);
  say();
  return text && !this.value ? "That field didn't take the value. Dates are written like 2026-01-31, times like 14:30, colours like #ff8800." : "";
}`;
// Typing and Enter run inside the page's own document. The protocol's Input.insertText and
// dispatchKeyEvent go to whatever has the keyboard in the whole window: that can be the chat box,
// where an agent would then be writing (and sending!) messages as the user.
const INSERT = `function (text) { return this.matches(":focus") && document.execCommand(text ? "insertText" : "delete", false, text); }`;
const ENTER = `function () {
  const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
  const go = this.dispatchEvent(new KeyboardEvent("keydown", init)) && this.dispatchEvent(new KeyboardEvent("keypress", init));
  if (go && this.nodeName === "INPUT" && this.form) {
    // A form can have a field called "requestSubmit" or "querySelector": use the real functions.
    const send = Element.prototype.querySelector.call(this.form, "button:not([type]), button[type=submit], input[type=submit], input[type=image]");
    if (send) send.click(); else HTMLFormElement.prototype.requestSubmit.call(this.form);
  } else if (go && this.nodeName !== "INPUT") document.execCommand("insertLineBreak");
  this.dispatchEvent(new KeyboardEvent("keyup", init));
}`;
const SET_TYPES = new Set(["date", "time", "month", "week", "datetime-local", "color", "range"]);
const SCROLL = `(to) => {
  let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
  const box = e || document.scrollingElement || document.documentElement, step = box.clientHeight * 0.8;
  box.scrollTo({ top: to === "top" ? 0 : to === "bottom" ? box.scrollHeight : box.scrollTop + (to === "down" ? step : -step), behavior: "instant" });
  const max = box.scrollHeight - box.clientHeight;
  return max < 4 ? -1 : Math.round((box.scrollTop / max) * 100);
}`;

class Page implements AgentPage {
  private refs: Ref[] = [];
  /** Elements that were private once: a "show password" button doesn't open them up. */
  private secrets = new Set<number>();
  private setup: Promise<void> | undefined;

  constructor(private wc: WebContents, private gate: () => Gate | undefined) {
    const go = (url: string, how: "link" | "redirect") => Boolean(gate()?.go(url, how));
    wc.on("will-navigate", (e) => { if (!go(e.url, "link")) e.preventDefault(); });
    wc.on("will-redirect", (e) => { if (e.isMainFrame && !go(e.url, "redirect")) e.preventDefault(); });
    wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame && !/^(https?|about|blob|data):/i.test(e.url)) e.preventDefault(); });
    // A link for a new tab opens here instead; there are no other windows.
    wc.setWindowOpenHandler(({ url }) => {
      if (siteOf(url)) setImmediate(() => { if (!wc.isDestroyed() && go(url, "link")) wc.loadURL(url).catch(() => {}); });
      return { action: "deny" };
    });
    wc.on("did-navigate", (_e, url) => { this.refs = []; this.secrets.clear(); gate()?.at(url); });
    wc.on("did-navigate-in-page", (_e, url, main) => { if (main) gate()?.at(url); });
    // Only real key presses come by here, not ours. The page takes none unless the user took over.
    wc.on("before-input-event", (e) => { if (!gate()?.users()) e.preventDefault(); });
    wc.on("select-client-certificate", (e, _url, _list, callback) => { e.preventDefault(); (callback as (c?: unknown) => void)(); });
    wc.on("select-bluetooth-device", (e, _list, callback) => { e.preventDefault(); callback(""); });
    wc.debugger.on("detach", () => { this.setup = undefined; });
    void this.start().catch(() => {});
  }

  private start(): Promise<void> {
    return (this.setup ??= (async () => {
      const d = this.wc.debugger;
      if (!d.isAttached()) d.attach("1.3");
      await Promise.all([
        d.sendCommand("Page.enable"), d.sendCommand("DOM.enable"),
        d.sendCommand("Page.setInterceptFileChooserDialog", { enabled: true }),
        d.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }), // the page behaves as if it had the keyboard, while the user is in the chat
      ]);
    })().catch((err) => { this.setup = undefined; throw err; }));
  }
  private async cdp(method: string, params: Record<string, unknown> = {}): Promise<any> {
    if (this.wc.isDestroyed()) throw new Error("The page was closed.");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error("The page doesn't respond. Try again, or open it again.")), COMMAND_MS); });
    try { return await Promise.race([this.start().then(() => this.wc.debugger.sendCommand(method, params)), late]); }
    finally { clearTimeout(timer); }
  }
  /** Our own corner of the page's main frame. */
  private async world(): Promise<number> {
    const { frameTree } = await this.cdp("Page.getFrameTree");
    return (await this.cdp("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "agent-zoo" })).executionContextId;
  }
  private async on<T>(node: number, fn: string, ...args: unknown[]): Promise<T> {
    let objectId: string;
    try { objectId = (await this.cdp("DOM.resolveNode", { backendNodeId: node, executionContextId: await this.world() })).object.objectId; }
    catch (err) { throw /respond|closed/.test((err as Error).message) ? err : new Error(GONE); }
    const r = await this.cdp("Runtime.callFunctionOn", { objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true });
    if (r.exceptionDetails) throw new Error("That didn't work on this page. Read it again.");
    return r.result.value as T;
  }

  url() { return this.wc.isDestroyed() ? "" : this.wc.getURL(); }
  stop() { if (!this.wc.isDestroyed()) this.wc.stop(); }

  async load(url: string, ms: number): Promise<string | undefined> {
    let problem: string | undefined, over = false;
    const loading = this.wc.loadURL(url).then(() => { over = true; }, (err: Error & { errno?: number; code?: string }) => {
      over = true;
      if (err.errno !== -3) problem = loadError(err.errno ?? 0, err.code ?? "");
    });
    // A page is usable once its text is there; pictures and trackers can take their time.
    const usable = new Promise<void>((resolve) => { this.wc.once("dom-ready", () => setTimeout(resolve, 2500)); });
    await Promise.race([loading, usable, sleep(ms)]);
    if (over && !problem) await sleep(200); // pages that fill themselves in
    return problem ?? (!over && this.wc.isLoadingMainFrame() && this.url() !== siteOf(url)?.url ? "The page is taking too long to answer. Try again later." : undefined);
  }
  async settle(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    await sleep(350);
    while (!this.wc.isDestroyed() && this.wc.isLoadingMainFrame()) { if (Date.now() > end) return false; await sleep(100); }
    return true;
  }

  private async look(): Promise<{ dom: Map<number, DomNode>; ax: AxNode[] }> {
    const [snap, ax] = await Promise.all([
      this.cdp("DOMSnapshot.captureSnapshot", { computedStyles: ["-webkit-text-security"] }),
      this.cdp("Accessibility.getFullAXTree"),
    ]);
    const dom = new Map<number, DomNode>(), at = (i: number): string => (i < 0 ? "" : snap.strings[i] ?? "");
    for (const doc of snap.documents.slice(0, 1)) {
      const { nodeName, attributes, backendNodeId, isClickable } = doc.nodes;
      const clicks = new Set<number>(isClickable?.index ?? []);
      const masked = new Set<number>();
      doc.layout.nodeIndex.forEach((i: number, k: number) => { const v = at(doc.layout.styles[k]?.[0] ?? -1); if (v && v !== "none") masked.add(i); });
      backendNodeId.forEach((id: number, i: number) => {
        const attrs: Record<string, string> = {}, list: number[] = attributes[i] ?? [];
        for (let k = 0; k < list.length; k += 2) attrs[at(list[k]!)] = at(list[k + 1]!);
        dom.set(id, { tag: at(nodeName[i]).toLowerCase(), attrs, clickable: clicks.has(i), masked: masked.has(i) || this.secrets.has(id) });
      });
    }
    return { dom, ax: ax.nodes };
  }
  async read() {
    const { dom, ax } = await this.look();
    const { text, refs } = outline(ax, dom);
    this.refs = refs;
    for (const r of refs) if (r.secret) this.secrets.add(r.node);
    return { title: this.wc.getTitle(), text };
  }

  private ref(n: number): Ref {
    const r = this.refs[n - 1];
    if (!r) throw new Error(this.refs.length ? `There is no [${n}]. The last read had 1 to ${this.refs.length}.` : "The page is new or has changed. Use zoo_browser_read first; it gives the numbers.");
    return r;
  }
  private async about(r: Ref) {
    const a = await this.on<About>(r.node, ABOUT);
    const secret = secretField({ ...a, label: r.name }) ?? r.secret ?? (this.secrets.has(r.node) ? "password" as const : undefined);
    if (secret) this.secrets.add(r.node);
    return { a, secret };
  }
  /** The middle of an element, in the page's own pixels. */
  private async middle(r: Ref) {
    let quads: number[][];
    try { quads = (await this.cdp("DOM.getContentQuads", { backendNodeId: r.node })).quads; } catch { throw new Error(GONE); }
    const { cssLayoutViewport: v } = await this.cdp("Page.getLayoutMetrics");
    // A link over two lines has two boxes: use the first that's on screen.
    for (const q of quads) {
      const xs = [q[0]!, q[2]!, q[4]!, q[6]!], ys = [q[1]!, q[3]!, q[5]!, q[7]!];
      const left = Math.max(0, Math.min(...xs)), right = Math.min(v.clientWidth, Math.max(...xs)), top = Math.max(0, Math.min(...ys)), bottom = Math.min(v.clientHeight, Math.max(...ys));
      if (right - left >= 1 && bottom - top >= 1) return { x: (left + right) / 2, y: (top + bottom) / 2, w: v.clientWidth as number, h: v.clientHeight as number };
    }
    throw new Error("That isn't visible on the page right now. Something may have to be opened first.");
  }
  async find(n: number): Promise<Target> {
    const r = this.ref(n), { a, secret } = await this.about(r);
    await this.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: r.node }).catch(() => {});
    const { x, y, w, h } = await this.middle(r);
    const text = a.tag === "textarea" || a.editable || (a.tag === "input" && !/^(button|submit|reset|image|checkbox|radio|file|hidden)$/.test(a.type ?? ""));
    if (a.off && (text || a.tag === "select" || a.tag === "button")) throw new Error(`[${n}] is switched off on this page.`);
    return { x: x / w, y: y / h, name: r.name, kind: a.file ? "file" : a.tag === "select" ? "select" : text ? "field" : "other", secret: text || a.tag === "select" ? secret : undefined, href: a.href || undefined };
  }
  async click(n: number): Promise<void> {
    const r = this.ref(n), { x, y } = await this.middle(r); // it may have moved since
    if (!await this.on<boolean>(r.node, REACHES, x, y)) throw new Error(`Something is on top of [${n}], for example a dialog or a cookie notice. Read the page again.`);
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  async type(n: number, text: string, step: () => void): Promise<void> {
    const r = this.ref(n), first = await this.about(r);
    if (first.secret) throw new PrivateField(first.secret);
    step();
    if (first.a.tag === "select" || SET_TYPES.has(first.a.type ?? "")) {
      const problem = await this.on<string>(r.node, SET, text);
      if (problem) throw new Error(problem);
      return;
    }
    await this.cdp("DOM.focus", { backendNodeId: r.node }).catch(() => { throw new Error(`[${n}] can't be typed in right now.`); });
    await this.on(r.node, SELECT_ALL);
    const chars = [...(first.a.tag === "input" ? text.replace(/\s*\n\s*/g, " ") : text)];
    if (!chars.length) { await this.on(r.node, INSERT, ""); return; }
    // Letter by letter for the user to follow, but never longer than a few seconds.
    const size = Math.max(1, Math.ceil(chars.length / 60));
    for (let i = 0; i < chars.length; i += size) {
      step();
      // The page can move the focus or change the field while we type: look again each time.
      const now = await this.about(r);
      if (now.secret) throw new PrivateField(now.secret);
      step();
      if (!await this.on<boolean>(r.node, INSERT, chars.slice(i, i + size).join(""))) throw new Error(`The page moved away from [${n}] while typing, after ${i} characters. Read the page again.`);
      await sleep(28);
    }
  }
  async enter(n: number): Promise<void> {
    const r = this.ref(n), { secret } = await this.about(r);
    if (secret) throw new PrivateField(secret);
    await this.on(r.node, ENTER).catch((err: Error) => { if (err.message !== GONE && !/didn't work/.test(err.message)) throw err; }); // the page may be gone already
  }
  async scroll(to: "up" | "down" | "top" | "bottom"): Promise<string> {
    const r = await this.cdp("Runtime.evaluate", { expression: `(${SCROLL})(${JSON.stringify(to)})`, contextId: await this.world(), returnByValue: true });
    const at = r.result?.value;
    if (typeof at !== "number") throw new Error("This page can't be scrolled.");
    return at < 0 ? "The whole page is already on screen." : `Scrolled: now at ${at}% of the page.`;
  }
  backUrl() {
    const h = this.wc.navigationHistory;
    const url = h.canGoBack() ? h.getEntryAtIndex(h.getActiveIndex() - 1)?.url : undefined;
    return url;
  }
  back() { this.wc.navigationHistory.goBack(); }

  async shot(): Promise<Buffer> {
    const { dom } = await this.look();
    const cover: number[][] = [];
    for (const [node, el] of dom) {
      const frame = /^(iframe|frame|embed|object)$/.test(el.tag);
      const field = /^(input|textarea|select)$/.test(el.tag) && (secretField({ ...el.attrs, masked: el.masked }) || this.secrets.has(node));
      if (!frame && !field) continue;
      if (frame && await this.on<boolean>(node, "function () { try { return Boolean(this.contentDocument); } catch { return false; } }").catch(() => false)) continue;
      const quads: number[][] = await this.cdp("DOM.getContentQuads", { backendNodeId: node }).then((r) => r.quads, () => []);
      cover.push(...quads);
    }
    const { cssLayoutViewport: v } = await this.cdp("Page.getLayoutMetrics");
    const { data } = await this.cdp("Page.captureScreenshot", { format: "png" });
    let img = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
    const { width, height } = img.getSize(), scale = width / v.clientWidth;
    if (cover.length) {
      const px = img.toBitmap();
      for (const q of cover) {
        const xs = [q[0]!, q[2]!, q[4]!, q[6]!].map((x) => x * scale), ys = [q[1]!, q[3]!, q[5]!, q[7]!].map((y) => y * scale);
        const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(width, Math.ceil(Math.max(...xs)));
        for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.ceil(Math.max(...ys))); y++) if (x1 > x0) px.fill(0x9a, (y * width + x0) * 4, (y * width + x1) * 4);
      }
      for (let i = 3; i < px.length; i += 4) px[i] = 255;
      img = nativeImage.createFromBitmap(px, { width, height });
    }
    if (width > SHOT_WIDTH) img = img.resize({ width: SHOT_WIDTH, quality: "good" });
    return img.toJPEG(78);
  }
}
