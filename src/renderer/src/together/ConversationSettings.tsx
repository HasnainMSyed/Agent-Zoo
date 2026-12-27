import { Row, Toggle } from "../components/SettingsPage";
import "@shared/conversation";
import { useZooSettings } from "./ui";

export function ConversationSettings() {
  const [zoo, set] = useZooSettings();
  if (!zoo) return null;
  return (
    <section className="set-card">
      <h2>Conversation</h2>
      <Row title="Keep waiting messages when Agent Zoo closes" hint="Messages you queued are offered again the next time you open that conversation.">
        <Toggle label="Keep waiting messages" on={zoo.keepQueuedMessages !== false} onChange={(keepQueuedMessages) => set({ keepQueuedMessages })} />
      </Row>
    </section>
  );
}
