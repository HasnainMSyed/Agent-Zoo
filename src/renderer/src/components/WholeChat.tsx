// The whole conversation to read over Claude's terminal, which keeps running underneath. It's the
// saved copy as it was when opened; answering still happens in the terminal.
import { useEffect, useState } from "react";
import { apply, newSession, type Item, type Session } from "../state";
import { errorText } from "../together/ui";
import { Transcript } from "./Transcript";

export function WholeChat({ session, onClose }: { session: Session; onClose: () => void }) {
  const [items, setItems] = useState<Item[]>(), [error, setError] = useState("");
  const id = session.info.id;
  useEffect(() => {
    window.agents.saved(id).then((events) => setItems(apply(newSession(session.info), { kind: "history", events }).items), (e) => setError(errorText(e)));
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [id]);
  return (
    <div className="whole-chat" role="region" aria-label="The whole chat">
      {items ? <Transcript items={items} onDecide={() => {}} empty={<p className="muted">Nothing has been said yet.</p>} /> : <p className="muted whole-chat-note">{error || "Opening the chat…"}</p>}
    </div>
  );
}
