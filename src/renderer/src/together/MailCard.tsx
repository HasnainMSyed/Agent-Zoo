// A letter in the chat of the agent that received it: the sender's mascot and colour, so it's never
// mistaken for something the user typed.

import type { AgentId } from "@shared/events";
import type { Envelope } from "@shared/together";
import { Markdown } from "../components/Markdown";
import { Mascot } from "../components/Mascot";
import { packFor } from "../mascots";
import { useZoo } from "./ui";
import "./mail.css";

const AGENTS = ["claude", "codex", "grok", "gemini"];
export const KIND_LABEL: Record<string, string> = { note: "Letter", question: "Question", handoff: "Handover", status: "Status" };

/** The sender's face: an agent's mascot, or the user's initial. */
export function Face({ agent, size = 26 }: { agent?: string; size?: number }) {
  const known = agent && AGENTS.includes(agent) ? (agent as AgentId) : undefined;
  return known
    ? <span className="mail-face" data-agent={known}><Mascot pack={packFor(known)} state="idle" size={size} /></span>
    : <span className="mail-face mail-you" aria-hidden="true" style={{ width: size, height: size }}>You</span>;
}

export function MailCard({ env }: { env: Envelope }) {
  const { openPane } = useZoo();
  const a = env.attrs;
  return (
    <article className="mail-card" data-agent={a.agent} aria-label={`${KIND_LABEL[a.type ?? ""] ?? "Letter"} from ${a.from}`}>
      <header>
        <Face agent={a.agent} />
        <div className="mail-who"><strong>{a.from === "you" ? "You, by mail" : a.from}</strong><small>{[a.re ? "Answer" : KIND_LABEL[a.type ?? ""] ?? "Letter", a.group && `to ${a.group}`].filter(Boolean).join(" ")}</small></div>
        {a.urgent && <span className="mail-tag urgent">Urgent</span>}
        <button className="btn-small" onClick={() => openPane("mail")}>Mailroom</button>
      </header>
      {a.subject && <h3>{a.subject}</h3>}
      <Markdown text={env.body} />
    </article>
  );
}
