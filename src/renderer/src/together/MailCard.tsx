import type { Envelope } from "@shared/together";
import { PlainEnvelope } from "./EnvelopeCard";

export function MailCard({ env }: { env: Envelope }) { return <PlainEnvelope env={env} />; }
