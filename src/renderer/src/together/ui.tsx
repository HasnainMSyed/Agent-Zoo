// What the "agents together" parts of the page get from the app, without reaching into App.tsx.

import { createContext, useContext, useEffect, useState } from "react";
import type { AgentId } from "@shared/events";
import type { PastSession, UsageLimits } from "@shared/commands";
import type { Person, QueueItem, TogetherSettings } from "@shared/together";
import type { Session } from "../state";
import type { Settings } from "../settings";

export interface StartOptions { cwd?: string; prompt?: string; resumeId?: string; fork?: boolean; background?: boolean }
/** The panels beside the chat that belong to these features. */
export type ZooPane = "history" | "mail" | "work" | "automation";

export interface ZooUi {
  sessions: Record<string, Session>;
  active?: Session;
  past: PastSession[];
  usage: Partial<Record<AgentId, UsageLimits>>;
  /** The app's own preferences (theme, mascots, ...). */
  prefs: Settings;
  label(s: Session): string;
  /** Opens a session and returns its id (undefined when it couldn't; the reason is shown). */
  start(agent: AgentId, opts?: StartOptions): Promise<string | undefined>;
  select(sessionId: string): void;
  /** Sends the user's message now (use zoo:enqueue to let it wait its turn). */
  send(sessionId: string, text: string): void;
  close(sessionId: string): void;
  /** Shows an error in that session's chat. */
  error(sessionId: string, err: unknown): void;
  openPane(pane: ZooPane | "browser" | null): void;
  /** Puts text in the message box of the session on screen. */
  setDraft(text: string): void;
}

export const ZooContext = createContext<ZooUi | null>(null);
export const useZoo = (): ZooUi => { const z = useContext(ZooContext); if (!z) throw new Error("ZooContext is missing"); return z; };

export const AGENT_LABEL: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" };
export const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));

/** Everyone who can be written to, kept current. */
export function usePeople(project?: string): Person[] {
  const [all, setAll] = useState<Person[]>([]);
  useEffect(() => { window.agents.zoo.call("zoo:people", {}).then(setAll).catch(() => {}); return window.agents.zoo.on("zoo:people", setAll); }, []);
  return project ? all.filter((p) => p.project === project) : all;
}
/** Messages waiting for a session to be free. */
export function useQueue(sessionId?: string): QueueItem[] {
  const [all, setAll] = useState<QueueItem[]>([]);
  useEffect(() => { window.agents.zoo.call("zoo:queue", {}).then(setAll).catch(() => {}); return window.agents.zoo.on("zoo:queue", setAll); }, []);
  return sessionId ? all.filter((q) => q.sessionId === sessionId) : all;
}
/** Settings the main process keeps (see TogetherSettings). */
export function useZooSettings(): [TogetherSettings | null, (patch: Partial<TogetherSettings>) => void] {
  const [value, setValue] = useState<TogetherSettings | null>(null);
  useEffect(() => { window.agents.zoo.call("zoo:settings", {}).then(setValue).catch(() => {}); return window.agents.zoo.on("zoo:settings", setValue); }, []);
  return [value, (patch) => { window.agents.zoo.call("zoo:settings", patch).then(setValue).catch(() => {}); }];
}
