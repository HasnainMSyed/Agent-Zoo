// Messages the app delivered to an agent for someone else (see envelope() in shared/together.ts).

import type { Envelope } from "@shared/together";
import { Markdown } from "../components/Markdown";
import { HelperCard } from "./HelperCard";
import { MailCard } from "./MailCard";
import { AutomationCard } from "./AutomationCard";
import { HandoffCard } from "./SwitchAgent";

export function EnvelopeCard({ env }: { env: Envelope }) {
  if (env.kind === "mail") return <MailCard env={env} />;
  if (env.kind.startsWith("helper")) return <HelperCard env={env} />;
  if (env.kind === "schedule" || env.kind === "workflow") return <AutomationCard env={env} />;
  if (env.kind === "handoff") return <HandoffCard env={env} />;
  return <PlainEnvelope env={env} />;
}

export function PlainEnvelope({ env, title }: { env: Envelope; title?: string }) {
  return (
    <div className="zoo-envelope" data-kind={env.kind}>
      <div className="zoo-envelope-head">{title ?? (env.attrs.from ? `From ${env.attrs.from}` : "Agent Zoo")}</div>
      <Markdown text={env.body} />
    </div>
  );
}
