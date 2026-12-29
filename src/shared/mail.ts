// Letters between agents (and the user): src/main/together/mail.ts, Mailroom in the page.

import type { AgentId } from "./events";
import "./together";

export type LetterKind = "note" | "question" | "handoff" | "status";
/** The user writes as "you". */
export interface Party { handle: string; agent?: AgentId; key?: string; sessionId?: string }

export interface Letter {
  id: string;
  project: string;
  /** The first letter of the conversation it belongs to (its own id when it starts one). */
  thread: string;
  re?: string; // the letter it answers
  from: Party;
  to: Party;
  /** Written to a group: every copy has the same batch, and the group as it was written ("@all"). */
  batch?: string;
  group?: string;
  /** The crew it was written in, by its lead's handle then (letters from before 0.6.0 have none). */
  crew?: string;
  kind: LetterKind;
  subject?: string;
  body: string;
  urgent?: boolean;
  at: number;
  /** review: waits for the user's OK · waiting: on its way · delivered · posted: only shown in the Mailroom · stopped: the user or a problem stopped it */
  state: "review" | "waiting" | "delivered" | "posted" | "stopped";
  why?: string; // for "stopped"
  /** A question: whether an answer came, or none can come any more. */
  answered?: "yes" | "no";
  /** An answer taken from what the agent said in its chat, because it didn't write one. */
  fromChat?: boolean;
  /** For letters to the user. */
  unread?: boolean;
}

export interface NewLetter { project: string; to: string; body: string; subject?: string; kind?: LetterKind; urgent?: boolean; re?: string;
  /** The user writes to a group ("@all"): only this crew, by its lead's handle. */
  crew?: string }

declare module "./together" {
  interface ZooCalls {
    "mail:list": { in: { project?: string }; out: Letter[] };
    /** The user writes a letter; returns the copies (one per receiver). */
    "mail:send": { in: NewLetter; out: Letter[] };
    "mail:review": { in: { id: string; ok: boolean; reason?: string }; out: void };
    "mail:read": { in: { thread: string }; out: void };
    "mail:delete": { in: { thread: string }; out: void };
  }
  interface ZooEvents {
    "mail:changed": Letter[];
    /** A letter reaches its receiver right now (the page lets the mascots carry it). */
    "mail:flight": { from: Party; to: Party; project: string };
  }
  interface TogetherSettings {
    /** auto: letters are delivered by themselves · review: the user sees each one first. */
    mailDelivery: "auto" | "review";
    /** A letter to a session that's asleep starts it again. */
    mailWakes: boolean;
  }
}
