// Agents using the app's browser: src/main/together/browser.ts decides, src/main/agent-page.ts
// drives the page, src/renderer/src/together/AgentBrowser.tsx shows it.

import type { AgentId } from "./events";
import "./together";

/** A website, as permission is given: scheme, host and port together. */
export interface Site {
  origin: string;
  /** What the user reads: the host, with http:// in front when it isn't encrypted. */
  name: string;
  /** The full address, in its normal form. */
  url: string;
  /** This computer. */
  local: boolean;
  /** Letters from other alphabets, which can imitate a well-known address. */
  odd: boolean;
}

/** The site of a web address; undefined for anything that isn't a plain http(s) address. */
export function siteOf(raw: unknown): Site | undefined {
  if (typeof raw !== "string" || raw.length > 4000) return undefined;
  let u: URL;
  try { u = new URL(raw); } catch { return undefined; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return undefined;
  if (u.username || u.password) return undefined; // https://bank.com@evil.com is evil.com
  return {
    origin: u.origin, url: u.href, name: u.protocol === "https:" ? u.host : u.origin,
    local: /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/.test(u.hostname),
    odd: /(^|\.)xn--/.test(u.hostname),
  };
}

/** What an agent wrote as an address: "localhost:3000" and "example.com" work too, other schemes don't. */
export function addressFrom(input: string): Site | undefined {
  const t = input.trim();
  if (/^https?:\/\//i.test(t)) return siteOf(t);
  if (!/^[\w.-]+(:\d{1,5})?([/?#]|$)/.test(t)) return undefined;
  return siteOf(`${/^(localhost|127\.|0\.0\.0\.0)/i.test(t) ? "http" : "https"}://${t}`);
}

export interface Field { type?: string; autocomplete?: string; name?: string; id?: string; placeholder?: string; label?: string; masked?: boolean }
export type Secret = "password" | "payment";
const PASSWORD = /pass(word|wort|code|phrase|wd)|\bpwd\b|contrase|mot de passe|\bsenha\b|\bpin\b|\botp\b|one.?time|2fa|(security|verification|authenti\w+|sms) code/i;
const PAYMENT = /card.?(no\b|num|holder)|(credit|debit).?card|name on (the )?card|\bcc.?(num|name|csc|cvc|exp)|\b(cvv|cvc|csc)2?\b|\biban\b|sort.?code|(routing|account).?(no\b|num)|exp(iry|iration|\.)?.{0,3}(date|month|year)|\bmm ?\/ ?yy/i;
/** Fields only the user fills in. */
export function secretField(f: Field): Secret | undefined {
  const auto = (f.autocomplete ?? "").toLowerCase().split(/\s+/);
  if (auto.some((a) => a.startsWith("cc-"))) return "payment";
  if (f.type?.toLowerCase() === "password" || auto.some((a) => a.endsWith("-password") || a === "one-time-code")) return "password";
  // Names are written in many ways: cardNumber, card_number, card-number.
  const words = [f.name, f.id, f.placeholder, f.label].filter(Boolean).join(" · ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return PAYMENT.test(words) ? "payment" : PASSWORD.test(words) || f.masked ? "password" : undefined;
}

export type BrowserAnswer = "once" | "chat" | "no";
export interface BrowserQuestion { id: string; sessionId: string; who: string; agent: AgentId; site: string; url: string; local: boolean; odd: boolean; plain: boolean }

export interface BrowserState {
  /** The agent whose page is in the pane; undefined when none is. */
  view?: { partition: string; sessionId: string; agent: AgentId; who: string };
  /** Goes up each time an agent starts using the browser: the page then opens the pane. */
  opened: number;
  /** agent: it can act · user: the user took over, and it waits. */
  hands: "agent" | "user";
  /** Its turn is still going (or it waits for the user). */
  active: boolean;
  /** "clicking Sign up" */
  doing?: string;
  url?: string;
  /** Where the agent points, as a part of the page's width and height. */
  pointer?: { x: number; y: number; press?: boolean };
  question?: BrowserQuestion;
  /** Why the user has the page, when the agent asked for that. */
  need?: Secret;
}

declare module "./together" {
  interface ZooCalls {
    "browser:state": { in: Record<string, never>; out: BrowserState };
    "browser:decide": { in: { id: string; answer: BrowserAnswer }; out: void };
    /** The user takes the page (clicked it), or gives it back. */
    "browser:take": { in: Record<string, never>; out: void };
    "browser:resume": { in: Record<string, never>; out: void };
    "browser:stop": { in: Record<string, never>; out: void };
  }
  interface ZooEvents { "browser:state": BrowserState }
}
