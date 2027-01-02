// Agents in ordinary terminals, and the phone page: src/main/together/remote.ts.

import type { AgentId } from "./events";
import "./together";

export interface RemoteState {
  /** The address terminal agents connect to (holds a secret), while switched on. */
  join?: string;
  phone?: {
    on: boolean;
    /** This computer's addresses on the network, best guess first. */
    addresses: string[];
    port: number;
    devices: { id: string; name: string; seen: number }[];
  };
  errors?: { join?: string; phone?: string };
}

declare module "./together" {
  interface ZooCalls {
    "remote:state": { in: Record<string, never>; out: RemoteState };
    /** A fresh one-time link for a new phone, with its QR code. */
    "remote:pair": { in: { address: string }; out: { link: string; qr: boolean[][]; until: number } };
    "remote:forget": { in: { id: string }; out: void };
    /** Shares known desktop project folders and default approval modes with the phone server. */
    "remote:sync": { in: { projects?: string[]; modes?: Partial<Record<AgentId, string>> }; out: void };
    /** A new secret address for terminal agents; the old one stops working. */
    "remote:new-join": { in: Record<string, never>; out: void };
  }
  interface ZooEvents { "remote:state": RemoteState }
  interface TogetherSettings { terminalAgents: boolean; phone: boolean }
}
