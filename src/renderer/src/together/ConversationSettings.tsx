// Settings → Together: conversation.

import "@shared/conversation";
import { useZooSettings } from "./ui";
import "./conversation.css";

export function ConversationSettings() {
  const [settings, update] = useZooSettings();
  const keep = settings?.keepQueuedMessages !== false;
  return (
    <section id="set-conversation" className="set-card">
      <h2>Conversation</h2>
      <div className="set-row">
        <div>
          <strong>Keep waiting messages when Agent Zoo closes</strong>
          <p className="muted small">Saves queued messages you typed so you can restore them next time you open that conversation.</p>
        </div>
        <button role="switch" aria-checked={keep} className={`toggle ${keep ? "on" : ""}`}
          onClick={() => update({ keepQueuedMessages: !keep })}>
          <span />
        </button>
      </div>
    </section>
  );
}
