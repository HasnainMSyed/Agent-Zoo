// Agents working together: what the main process, the page and the feature modules share.
// Each feature adds its own calls and events by declaration merging, in its own file:
//   declare module "./together" { interface ZooCalls { "mail:list": { in: { project: string }; out: Letter[] } } }

import type { Level } from "./board";
import type { AgentId, SessionInfo } from "./events";

/** Requests the page makes of the main process. `window.agents.zoo.call(name, input)`. */
export interface ZooCalls {
  "zoo:settings": { in: Partial<TogetherSettings>; out: TogetherSettings }; // {} only reads
  "zoo:people": { in: { project?: string }; out: Person[] };
  /** The user renamed a session; other agents see the new name. */
  "zoo:title": { in: { sessionId: string; title: string }; out: void };
  "zoo:enqueue": { in: { sessionId: string; text: string; images?: string[]; front?: boolean }; out: QueueItem };
  "zoo:queue": { in: { sessionId?: string }; out: QueueItem[] };
  "zoo:queue-edit": { in: { id: string; text?: string; remove?: boolean; to?: number }; out: void };
}
/** What the main process tells the page. `window.agents.zoo.on(name, callback)`. */
export interface ZooEvents {
  /** The main process opened a session (a helper, a woken session, a scheduled run). */
  "zoo:session-opened": { info: SessionInfo; focus?: boolean };
  "zoo:session-closed": { id: string };
  "zoo:people": Person[];
  "zoo:queue": QueueItem[]; // the whole queue, every session
  "zoo:settings": TogetherSettings;
  "zoo:needs": (Need & { source: string })[];
}
/** Settings kept by the main process, because it acts on them. Features add theirs by merging. */
export interface TogetherSettings {
  /** Master switch: whether agents get Agent Zoo's tools at all. */
  enabled: boolean;
}

/** A session other agents can address. */
export interface Person {
  handle: string;      // "codex", "codex-2": unique in its project, and kept across restarts
  agent: AgentId;
  project: string;     // sessions share mail and helpers only within one project
  cwd: string;         // differs from project for a helper working in a separate copy
  title: string;
  key?: string;        // "agent:nativeId", the lasting identity (missing until the agent gives an id)
  sessionId?: string;  // set while it's open in the app
  status: "asleep" | "idle" | "running" | "waiting" | "terminal";
  /** Handle of the session that started it. */
  parent?: string;
  /** An agent in an ordinary terminal that joined; it collects its mail itself. */
  guest?: boolean;
  /** What it last ran with, and how full its memory of the conversation is (percent). */
  model?: string;
  effort?: string;
  full?: number;
  updatedAt: number;
}

/** Something waiting for the user, for the "Needs you" list. */
export interface Need { id: string; sessionId?: string; title: string; detail?: string; pane?: "mail" | "work" | "automation";
  /** How much it holds up, and since when (shared/board.ts). */
  level?: Level; at?: number }

export type QueueSource = "user" | "mail" | "helper" | "schedule" | "workflow" | "browser";
/** Something waiting for the user, for the "Needs you" list. */
export interface Need { id: string; sessionId?: string; title: string; detail?: string; pane?: "mail" | "work" | "automation";
  /** How much it holds up, and since when (shared/board.ts). */
  level?: Level; at?: number }
/** A message waiting for a session to be free. User messages go before the others. */
export interface QueueItem {
  id: string;
  sessionId: string;
  text: string;
  /** Pictures that go with it; the page only gets their number. */
  images?: string[];
  pictures?: number;
  source: QueueSource;
  createdAt: number;
  /** May arrive in one turn together with others like it. */
  joins?: boolean;
  /** Copies of one letter share this, so they count once. */
  tally?: string;
  /** Why it isn't being delivered although the session is free (a gate stopped it). */
  held?: string;
}

/**
 * Text the app sends to an agent on someone else's behalf is wrapped in an envelope, so the agent
 * knows it isn't the user speaking, and Chat can draw a card for it (also from saved history).
 */
export interface Envelope { kind: string; attrs: Record<string, string>; body: string }

const esc = (s: string) => s.replace(/[&"<>\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
const unesc = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

export function envelope(kind: string, attrs: Record<string, string | undefined>, body: string): string {
  const list = Object.entries(attrs).filter((a): a is [string, string] => a[1] !== undefined).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
  // A body can't close its own envelope and pretend that what follows came from someone else.
  return `<agent-zoo kind="${esc(kind)}"${list}>\n${body.replace(/<(\/?)agent-zoo/gi, "<$1agent\u200b-zoo")}\n</agent-zoo>`;
}

/** Every envelope in a message; none when any of it is something else. Letters can arrive several at once. */
export function parseEnvelopes(text: string): Envelope[] {
  const out: Envelope[] = [], one = /\s*<agent-zoo ([^>]*)>\n([\s\S]*?)\n<\/agent-zoo>\s*/y;
  while (one.lastIndex < text.length) {
    const m = one.exec(text);
    if (!m) return [];
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]!] = unesc(a[2]!);
    const { kind = "", ...rest } = attrs;
    out.push({ kind, attrs: rest, body: m[2]! });
  }
  return out;
}
/** The first envelope, when the message is made of envelopes. */
export const parseEnvelope = (text: string): Envelope | undefined => parseEnvelopes(text)[0];
