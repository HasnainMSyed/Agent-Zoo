// Grok: `grok agent stdio`, over ACP (docs/PROTOCOLS.md).

import type { AgentEvent } from "@shared/events";
import { AcpSession } from "./acp";
import type { ZooLink } from "../together/core";
import { GrokMapper } from "./grok-mapper";

export class GrokSession extends AcpSession {
  /** `resume`: a session id to continue, "latest" for the newest session in this folder, or nothing for a new one. */
  constructor(cwd: string, emit: (e: AgentEvent) => void, resume?: string, opts: { model?: string; effort?: string; zoo?: ZooLink } = {}, bin = "grok") {
    const flags = [...(opts.model ? ["-m", opts.model] : []), ...(opts.effort ? ["--reasoning-effort", opts.effort] : [])];
    super(cwd, emit, new GrokMapper(cwd), { name: "Grok", bin, args: ["agent", ...flags, "stdio"], resume, zoo: opts.zoo, wakesItself: true });
  }
}
