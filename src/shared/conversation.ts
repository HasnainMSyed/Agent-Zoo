// Conversation features: message queue persistence, agent handoff, and side chat.

import type { AgentId } from "./events";
import "./together";

export interface SavedQueueItem {
  id: string;
  text: string;
  createdAt: number;
}

export interface HandoffEndpoint {
  key?: string;
  sessionId?: string;
  agent: AgentId;
  handle?: string;
  title: string;
  cwd: string;
}

export interface HandoffLink {
  id: string;
  createdAt: number;
  from: HandoffEndpoint;
  to: HandoffEndpoint;
  omitted?: string;
}

export interface SideChatState {
  mainSessionId: string;
  sideSessionId: string;
  agent: AgentId;
  mode: "plan" | "read-only" | "unrestricted";
  method: "fork" | "handoff" | "fresh";
  warning?: string;
}

declare module "./together" {
  interface ZooCalls {
    "conv:send-now": { in: { sessionId: string; id: string }; out: void };
    "conv:saved-queue": { in: { sessionId?: string }; out: SavedQueueItem[] };
    "conv:restore-queue": { in: { sessionId: string; ids?: string[] }; out: void };
    "conv:dismiss-queue": { in: { sessionId: string; ids?: string[] }; out: void };
    "conv:switch": { in: { sessionId: string; agent: AgentId; stopFirst?: boolean }; out: { sessionId: string; link: HandoffLink } };
    "conv:links": { in: { sessionId?: string }; out: HandoffLink[] };
    "conv:open-linked": { in: { key?: string; sessionId?: string }; out: { sessionId: string } };
    "conv:side-open": { in: { sessionId: string }; out: SideChatState };
    "conv:side-send": { in: { mainSessionId: string; text: string }; out: void };
    "conv:side-close": { in: { mainSessionId: string }; out: void };
    "conv:side-keep": { in: { mainSessionId: string }; out: { sessionId: string } };
    "conv:side-state": { in: { mainSessionId?: string }; out: SideChatState[] };
  }
  interface ZooEvents {
    "conv:saved-queue": Record<string, SavedQueueItem[]>;
    "conv:links": HandoffLink[];
    "conv:side-chats": SideChatState[];
    "conv:side-kept": { sessionId: string };
  }
  interface TogetherSettings {
    keepQueuedMessages?: boolean;
  }
}
