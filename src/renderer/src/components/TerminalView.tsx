import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { TEXT_SIZE_EVENT } from "../settings";

// Output is buffered until a terminal is first shown, so nothing printed before that is lost. After
// that the terminal itself is kept while you look at another chat and goes on taking in output.
// Terminal programs only send what changed on their screen, so a rebuilt one would come back blank
// or in pieces until the program happened to redraw everything.
interface Kept { term: Terminal; fit: FitAddon; box: HTMLDivElement }
const kept = new Map<string, Kept>();
const buffers = new Map<string, string[]>();
let subscribed = false;

function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  window.agents.onTermData((id, chunk) => {
    const open = kept.get(id);
    if (open) { open.term.write(chunk); return; }
    const buf = buffers.get(id) ?? [];
    buf.push(chunk);
    if (buf.length > 5000) buf.splice(0, buf.length - 5000);
    buffers.set(id, buf);
  });
}

/** Forgets a terminal: its program ended, or its session or tab was closed. */
export function clearTerminalBuffer(id: string) {
  buffers.delete(id);
  const open = kept.get(id);
  kept.delete(id);
  open?.term.dispose();
  open?.box.remove();
}
ensureSubscribed();

/** Reads the skin's tokens so the terminal matches the agent's colours. */
function themeFrom(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { background: v("--canvas"), foreground: v("--text"), cursor: v("--accent"), cursorAccent: v("--canvas"), selectionBackground: v("--surface-2") };
}

const fontFamily = (el: HTMLElement) => getComputedStyle(el).getPropertyValue("--font-mono").trim() || "monospace";
const fontSize = () => Math.round(13 * (Number(document.documentElement.style.getPropertyValue("--text-scale")) || 1));

function create(sessionId: string, el: HTMLElement): Kept {
  const box = document.createElement("div");
  box.className = "terminal-box";
  el.appendChild(box);
  const term = new Terminal({
    fontFamily: fontFamily(el),
    fontSize: fontSize(), lineHeight: 1.15, cursorBlink: true, scrollback: 10000,
    theme: themeFrom(el),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(box);
  for (const chunk of buffers.get(sessionId) ?? []) term.write(chunk);
  buffers.delete(sessionId);
  term.onData((d) => window.agents.termInput(sessionId, d));
  const made = { term, fit, box };
  kept.set(sessionId, made);
  return made;
}

export function TerminalView({ sessionId }: { sessionId: string }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const again = kept.get(sessionId);
    const here = again ?? create(sessionId, el);
    const { term, fit, box } = here;
    if (again) el.appendChild(box);

    // Another agent's colours blend into this one's for a moment, so they're read again afterwards.
    const recolour = () => { if (kept.get(sessionId) === here) term.options.theme = themeFrom(el); };
    const app = el.closest(".app");
    const blended = (e: Event) => { if ((e as TransitionEvent).propertyName === "--text") recolour(); };
    app?.addEventListener("transitionend", blended);
    const later = setTimeout(recolour, 700);
    recolour();

    const resize = () => {
      if (kept.get(sessionId) !== here) return;
      try { fit.fit(); } catch { return; }
      window.agents.termResize(sessionId, term.cols, term.rows);
    };
    const sized = () => { if (kept.get(sessionId) === here) { term.options.fontSize = fontSize(); term.options.fontFamily = fontFamily(el); resize(); } };
    window.addEventListener(TEXT_SIZE_EVENT, sized);
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    sized();
    if (again) term.refresh(0, term.rows - 1);
    term.focus();

    return () => {
      ro.disconnect();
      window.removeEventListener(TEXT_SIZE_EVENT, sized);
      clearTimeout(later);
      app?.removeEventListener("transitionend", blended);
      box.remove();
    };
  }, [sessionId]);

  return <div className="terminal-view" ref={host} />;
}
