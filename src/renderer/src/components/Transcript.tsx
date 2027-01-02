import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { STOPPED, type PermissionOption } from "@shared/events";
import type { Item } from "../state";
import { CHUNK, earlierMine, openAt, trimTo } from "../chat-window";
import { parseEnvelopes } from "@shared/together";
import { EnvelopeCard } from "../together/EnvelopeCard";
import { ApprovalCard } from "./ApprovalCard";
import { Markdown } from "./Markdown";
import { modelRefusal } from "@shared/model-refused";
import { ModelRefused } from "./ModelRefused";
import { Pictures } from "./Pictures";
import { ToolCard } from "./ToolCard";

function Thinking({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`thinking ${streaming ? "live" : ""}`}>
      <button onClick={() => setOpen(!open)} aria-expanded={open}><span className="shimmer">{streaming ? "Thinking…" : "Thought"}</span><span className="muted">{text.length > 0 ? `${text.split(/\s+/).length} words` : ""}</span></button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}

const fmtSecs = (ms?: number) => (ms === undefined ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export function Items({ items, onDecide }: { items: Item[]; onDecide: (id: string, d: PermissionOption["id"]) => void }) {
  const render = (list: Item[]) => list.map((it) => {
    switch (it.type) {
      case "user": {
        const envs = parseEnvelopes(it.text);
        if (envs.length) return envs.map((env, n) => <EnvelopeCard key={`${it.id}:${n}`} env={env} />);
        return <div key={it.id} className="msg-user"><div className="bubble">{it.images && <Pictures images={it.images} />}{it.text}</div></div>;
      }
      case "assistant": return <div key={it.id} className={`msg-assistant ${it.streaming ? "streaming" : ""}`}><Markdown text={it.text} streaming={it.streaming} /></div>;
      case "thinking": return <Thinking key={it.id} text={it.text} streaming={it.streaming} />;
      case "tool": return <ToolCard key={it.id} item={it} renderChildren={render} />;
      case "permission": return <ApprovalCard key={it.id} item={it} onDecide={(d) => onDecide(it.id, d)} />;
      case "turn": return <div key={it.id} className={`turn-end ${it.ok || it.error === STOPPED ? "" : "failed"}`}>{it.ok ? "Turn finished" : it.error === STOPPED ? STOPPED : `Turn failed${it.error ? `: ${it.error}` : ""}`}{it.durationMs ? ` · ${fmtSecs(it.durationMs)}` : ""}</div>;
      case "error": { const refusal = modelRefusal(it.message); if (refusal) return <ModelRefused key={it.id} id={it.id} refusal={refusal} message={it.message} />; return <div key={it.id} className="error-banner" role="alert">{it.message}</div>; }
      case "notice": return <div key={it.id} className="notice">{it.text}</div>;
    }
  });
  return <>{render(items)}</>;
}

/** Scrolls to the bottom as content arrives, unless the user has scrolled up to read. */
export function Transcript({ items, onDecide, empty }: { items: Item[]; onDecide: (id: string, d: PermissionOption["id"]) => void; empty: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastAuto = useRef(-1);
  const [away, setAway] = useState(false); // scrolled up: the jump buttons show
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // The list is changed in place as a chat grows, so a different list means a different chat.
  const shown = useRef({ items, from: openAt(items) });
  if (shown.current.items !== items) { shown.current = { items, from: openAt(items) }; pinned.current = true; }
  else shown.current.from = trimTo(items, shown.current.from, pinned.current);
  const from = shown.current.from;
  /** Draws from an earlier item on, keeping what you're reading where it is. */
  const showFrom = (first: number) => {
    const el = ref.current!;
    const below = el.scrollHeight - el.scrollTop;
    pinned.current = false;
    shown.current.from = Math.max(0, first);
    flushSync(redraw);
    el.scrollTop = el.scrollHeight - below;
    lastAuto.current = el.scrollTop;
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) { el.scrollTop = el.scrollHeight; lastAuto.current = el.scrollTop; }
  });
  // Only a scroll the user made can unpin; our own jumps to the bottom are ignored.
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight / 2);
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom) { pinned.current = true; return; }
    if (el.scrollTop < lastAuto.current - 4) pinned.current = false;
    if (!pinned.current && shown.current.from > 0 && el.scrollTop < el.clientHeight) showFrom(shown.current.from - CHUNK);
  };
  /** To the message you sent before (-1) or after (1) the one at the top of the view. */
  const toMine = (way: -1 | 1) => {
    const el = ref.current!;
    const find = () => {
      const tops = [...el.querySelectorAll<HTMLElement>(".msg-user")].map((m) => m.getBoundingClientRect().top - el.getBoundingClientRect().top - 12);
      return way < 0 ? tops.filter((t) => t < -4).pop() : tops.find((t) => t > 4);
    };
    let next = find();
    // Letters from other agents aren't drawn as your messages, so it may take more than one look.
    while (next === undefined && way < 0 && shown.current.from > 0) { showFrom(earlierMine(items, shown.current.from)); next = find(); }
    pinned.current = false;
    el.scrollTop += next ?? (way < 0 ? -el.scrollTop : el.scrollHeight);
  };
  return <>
    {/* Focusable, so Page Up, Page Down, Home and End work after a click in the chat. */}
    <div className="transcript" ref={ref} onScroll={onScroll} tabIndex={-1}>
      <div className="transcript-inner">{from > 0 && <button className="earlier" onClick={() => showFrom(from - CHUNK)}>Show earlier messages</button>}
        {items.length ? <Items items={from ? items.slice(from) : items} onDecide={onDecide} /> : empty}</div>
    </div>
    {away && items.length > 0 && <div className="chat-jump" role="toolbar" aria-label="Move through the chat">
      <button onClick={() => toMine(-1)} aria-label="Your previous message" title="Your previous message">↑</button>
      <button onClick={() => toMine(1)} aria-label="Your next message" title="Your next message">↓</button>
      <button onClick={() => { pinned.current = true; ref.current!.scrollTop = ref.current!.scrollHeight; }}>Latest</button>
    </div>}
  </>;
}
