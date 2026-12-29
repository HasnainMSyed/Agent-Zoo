// A web page as text for an agent: what a screen reader would say, in reading order, with a number
// on everything that can be clicked or filled in. Made from Chromium's accessibility tree.

import { secretField, type Secret } from "@shared/browser";

/** The parts of a CDP AXNode used here. */
export interface AxNode {
  nodeId: string; ignored?: boolean; childIds?: string[]; parentId?: string; backendDOMNodeId?: number;
  role?: { value?: unknown }; name?: { value?: unknown }; value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
}
/** What the DOM says about a node. */
export interface DomNode { tag: string; attrs: Record<string, string>; clickable?: boolean; masked?: boolean }
export interface Ref { node: number; role: string; name: string; secret?: Secret }

const CONTROLS = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "treeitem", "listbox", "DisclosureTriangle", "ColorWell", "Date", "DateTime", "InputTime", "PopUpButton"]);
const FIELDS = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider", "Date", "DateTime", "InputTime", "ColorWell", "PopUpButton"]);
const BLOCKS = new Set(["paragraph", "list", "listitem", "table", "row", "form", "main", "navigation", "banner", "contentinfo", "article", "region", "section", "dialog", "alertdialog", "alert", "blockquote", "figure", "separator", "complementary", "search", "tablist", "menu", "group"]);
export const MAX_REFS = 400;

const str = (v: { value?: unknown } | undefined) => (v?.value === undefined || v.value === null ? "" : String(v.value)).replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function outline(nodes: AxNode[], dom: Map<number, DomNode>): { text: string; refs: Ref[] } {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const refs: Ref[] = [];
  let out = "";
  const line = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  const say = (s: string) => { if (s) out += (out && !/\s$/.test(out) ? " " : "") + s; };
  const children = (n: AxNode) => (n.childIds ?? []).map((id) => byId.get(id)).filter((c): c is AxNode => Boolean(c));
  const words = (n: AxNode): string => (str(n.role) === "StaticText" ? str(n.name) : children(n).map(words).filter(Boolean).join(" "));

  const number = (n: AxNode, role: string, name: string): boolean => {
    if (n.backendDOMNodeId === undefined || refs.length >= MAX_REFS) return false;
    const el = dom.get(n.backendDOMNodeId), a = el?.attrs ?? {};
    const prop = (k: string) => n.properties?.find((p) => p.name === k)?.value.value;
    const field = FIELDS.has(role);
    const secret = field ? secretField({ ...a, label: name, masked: el?.masked }) : undefined;
    refs.push({ node: n.backendDOMNodeId, role, name, secret });
    const bits = [`[${refs.length}] ${role}`, name && JSON.stringify(cut(name, 160))];
    const value = str(n.value);
    // What the user typed into a private field is not for the agent.
    if (secret) bits.push(value ? "(filled in; only the user may change it)" : "(only the user may fill this in: use zoo_browser_type on it with empty text, and they are asked to)");
    else if (field && value) bits.push(`= ${JSON.stringify(cut(value, 200))}`);
    if (el?.tag === "select") { const o = children(n).flatMap(function deep(c): string[] { return str(c.role) === "option" ? [str(c.name)] : children(c).flatMap(deep); }); if (o.length) bits.push(`options: ${o.slice(0, 30).map((x) => JSON.stringify(cut(x, 60))).join(", ")}${o.length > 30 ? ", …" : ""}`); }
    for (const k of ["checked", "pressed", "selected", "expanded"]) { const v = prop(k); if (v !== undefined && v !== "" && (String(v) !== "false" || k === "checked" || k === "expanded")) bits.push(`(${String(v) === "false" ? "not " : ""}${k})`); }
    if (prop("disabled")) bits.push("(disabled)");
    say(bits.filter(Boolean).join(" "));
    return true;
  };

  const walk = (n: AxNode, inside: boolean, depth: number): void => {
    if (depth > 400) return;
    const role = str(n.role), name = str(n.name);
    const el = n.backendDOMNodeId === undefined ? undefined : dom.get(n.backendDOMNodeId);
    if (!n.ignored) {
      if (role === "StaticText") return say(name);
      if (role === "InlineTextBox") return;
      if (role === "Iframe") { line(); say("(an embedded page, which you can't read or use)"); return line(); }
      if (CONTROLS.has(role) && !inside) {
        line();
        number(n, role, name);
        // A list box or a named control speaks for its contents; an unnamed one shows them.
        if (role === "listbox" && el?.tag !== "select") { line(); children(n).forEach((c) => walk(c, false, depth + 1)); }
        else if (!name && !FIELDS.has(role)) children(n).forEach((c) => walk(c, true, depth + 1));
        return line();
      }
      if (role === "image" || role === "img") return say(name && `(picture: ${cut(name, 160)})`);
      if (role === "heading") { line(); say("#".repeat(Math.min(6, Math.max(1, Number(n.properties?.find((p) => p.name === "level")?.value.value) || 2)))); children(n).forEach((c) => walk(c, inside, depth + 1)); return line(); }
    }
    // Things that only react to clicks (a <div> with a click handler). Big ones are just the page listening.
    if (!inside && el?.clickable && !["html", "body", "label"].includes(el.tag)) {
      const own = words(n);
      if (own.length <= 100 && (own || name) && !hasControl(n, 0)) { line(); number(n, "clickable", own || name); return line(); }
    }
    const block = BLOCKS.has(role) || /^(div|p|li|tr|section|ul|ol|table|form|header|footer|main|nav|pre|br)$/.test(el?.tag ?? "");
    if (block) line();
    if (role === "cell" || role === "gridcell" || role === "columnheader") say("|");
    children(n).forEach((c) => walk(c, inside, depth + 1));
    if (block) line();
  };
  const hasControl = (n: AxNode, depth: number): boolean => depth < 50 && children(n).some((c) => (!c.ignored && CONTROLS.has(str(c.role))) || hasControl(c, depth + 1));

  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  if (root) walk(root, false, 0);
  return { text: out.split("\n").map((l) => l.trim()).filter(Boolean).join("\n"), refs };
}
