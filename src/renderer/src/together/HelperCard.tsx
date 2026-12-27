import type { Envelope } from "@shared/together";
import { PlainEnvelope } from "./EnvelopeCard";

export function HelperCard({ env }: { env: Envelope }) { return <PlainEnvelope env={env} />; }
