// Lazy KaTeX loader, bounded LRU render cache, and copy-tex selection handler.
// KaTeX JS + CSS + bundled fonts are imported on demand only when a message actually contains math.

import type katexType from "katex";

type KatexModule = typeof katexType;

let katexLoaded: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;
let copyHandlerInstalled = false;

export interface MathRenderResult {
  ok: boolean;
  html: string;
}

const CACHE_MAX = 1500;
const renderCache = new Map<string, MathRenderResult>();

/** Returns the already-loaded KaTeX module synchronously, or null if not yet loaded. */
export function getLoadedKatex(): KatexModule | null {
  return katexLoaded;
}

/** Loads KaTeX (plus its bundled stylesheet and fonts) on demand, once. */
export function loadKatex(): Promise<KatexModule> {
  if (katexLoaded) return Promise.resolve(katexLoaded);
  if (!katexPromise) {
    katexPromise = Promise.all([
      import("katex"),
      import("katex/dist/katex.min.css"),
    ]).then(([mod]) => {
      const k = ("default" in mod ? mod.default : mod) as KatexModule;
      katexLoaded = k;
      installCopyTexHandler();
      return k;
    });
  }
  return katexPromise;
}

/** Strict, safe KaTeX options: trust off, bounded macro expansion and size, accessible MathML kept. */
export const KATEX_OPTIONS = {
  trust: false,
  strict: "ignore" as const,
  output: "htmlAndMathml" as const,
  throwOnError: true,
  errorColor: "currentColor",
  maxSize: 20,
  maxExpand: 1000,
};

/** Renders TeX with the loaded KaTeX module using a bounded LRU cache. */
export function renderKatexCached(katex: KatexModule, source: string, displayMode: boolean): MathRenderResult {
  const key = `${displayMode ? "D" : "I"}:${source}`;
  const hit = renderCache.get(key);
  if (hit) {
    // Refresh recency in LRU order.
    renderCache.delete(key);
    renderCache.set(key, hit);
    return hit;
  }

  let result: MathRenderResult;
  try {
    const html = katex.renderToString(source, { ...KATEX_OPTIONS, displayMode });
    result = { ok: true, html };
  } catch {
    result = { ok: false, html: "" };
  }

  if (renderCache.size >= CACHE_MAX) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
  renderCache.set(key, result);
  return result;
}

/** Replaces KaTeX nodes in a cloned DocumentFragment with their LaTeX source (copy-tex behavior). */
export function replaceKatexWithTex(fragment: DocumentFragment): DocumentFragment {
  // Strip hover copy buttons so selecting across a display equation never copies "Copy LaTeX".
  fragment.querySelectorAll(".math-copy").forEach((el) => el.remove());

  // Remove visual HTML layer when MathML annotation is present (prevents doubled output).
  fragment.querySelectorAll(".katex-mathml + .katex-html").forEach((el) => el.remove());

  fragment.querySelectorAll(".katex-mathml").forEach((mathml) => {
    const annotation = mathml.querySelector('annotation[encoding="application/x-tex"]') ?? mathml.querySelector("annotation");
    if (!annotation) return;
    const tex = annotation.textContent ?? "";
    const isDisplay = Boolean(mathml.closest(".katex-display, .math-display-wrap"));
    const wrapped = isDisplay
      ? (/^\\begin\{/.test(tex.trim()) ? tex : `$$${tex}$$`)
      : `$${tex}$`;
    mathml.replaceWith(fragment.ownerDocument.createTextNode(wrapped));
  });
  return fragment;
}

function closestKatex(node: Node): Element | null {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest(".katex") ?? null;
}

/** Installs the global copy-tex selection handler once in the browser document. */
function installCopyTexHandler(): void {
  if (copyHandlerInstalled || typeof document === "undefined") return;
  copyHandlerInstalled = true;
  document.addEventListener("copy", (event) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !event.clipboardData || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0).cloneRange();
    const startK = closestKatex(range.startContainer);
    if (startK) range.setStartBefore(startK);
    const endK = closestKatex(range.endContainer);
    if (endK) range.setEndAfter(endK);
    const fragment = range.cloneContents();
    if (!fragment.querySelector(".katex-mathml")) return;

    const htmlFrag = fragment.cloneNode(true) as DocumentFragment;
    htmlFrag.querySelectorAll(".math-copy").forEach((el) => el.remove());
    const html = Array.from(htmlFrag.childNodes)
      .map((n) => (n instanceof Text ? n.textContent ?? "" : (n as Element).outerHTML))
      .join("");

    event.clipboardData.setData("text/html", html);
    event.clipboardData.setData("text/plain", replaceKatexWithTex(fragment).textContent ?? "");
    event.preventDefault();
  });
}

/** Clears the KaTeX render cache (useful for benchmarks and tests). */
export function clearKatexCache(): void {
  renderCache.clear();
}
