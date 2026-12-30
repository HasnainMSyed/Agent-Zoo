// On the board above the message box: letters waiting for the user's OK (Settings → Together → "Show me each letter first").

import { useState } from "react";
import type { Letter } from "@shared/mail";
import { errorText, useZoo } from "./ui";
import { useMail } from "./useMail";
import { Face } from "./MailCard";

export function useLettersToReview(): Letter[] {
  const { active } = useZoo();
  const letters = useMail(active ? active.info.project ?? active.info.cwd : undefined);
  return active ? letters.filter((l) => l.state === "review") : [];
}

export function LetterReview({ l }: { l: Letter }) {
  const [refusing, setRefusing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const decide = (ok: boolean, why?: string) => {
    setError("");
    window.agents.zoo.call("mail:review", { id: l.id, ok, reason: why }).then(() => { setRefusing(null); setReason(""); }).catch((e) => setError(errorText(e)));
  };
  return (
    <section className="mail-review" data-agent={l.from.agent} aria-label="A letter waiting for your OK">
      <header>
        <Face agent={l.from.agent} />
        <div className="mail-who"><strong>{l.from.handle} wants to write to {l.group ?? l.to.handle}</strong><small>{l.subject ?? (l.kind === "question" ? "A question" : "A letter")}{l.urgent ? " · urgent: it would interrupt" : ""}</small></div>
      </header>
      <div className="mail-review-body">{l.body}</div>
      {error && <p className="mail-error" role="alert">{error}</p>}
      {refusing === l.id ? (
        <form onSubmit={(e) => { e.preventDefault(); decide(false, reason); }}>
          <input className="text-input" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not? (optional, the sender sees it)" aria-label="Reason" />
          <button className="btn-small">Don't send</button>
          <button type="button" className="btn-ghost" onClick={() => setRefusing(null)}>Back</button>
        </form>
      ) : (
        <div className="mail-actions">
          <button className="btn-primary" onClick={() => decide(true)}>Send it</button>
          <button className="btn-ghost" onClick={() => setRefusing(l.id)}>Don't send</button>
        </div>
      )}
    </section>
  );
}
