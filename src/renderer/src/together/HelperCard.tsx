import type { Envelope } from "@shared/together";
import { PlainEnvelope } from "./EnvelopeCard";

export function HelperCard({ env }: { env: Envelope }) {
  const { from, outcome, review } = env.attrs;
  const name = from ? "@" + from : "Helper";
  const title = env.kind === "helper-report" ? `${review ? "Second opinion from " : ""}${name} · ${outcome}` :
    env.kind === "helper-question" ? `${name} has a question` : env.kind === "helper-task" ? `Task from ${name}` : env.kind === "helper-reminder" ? "Report requested" : "Helper request";
  return <PlainEnvelope env={env} title={title} />;
}
