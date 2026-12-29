// Settings → Together: mail.

import { Choice, Row, Toggle } from "../components/SettingsPage";
import { useZooSettings } from "./ui";

export function MailSettings() {
  const [zoo, set] = useZooSettings();
  if (!zoo) return null;
  return (
    <section className="set-card">
      <h2>Mail</h2>
      <Row title="Agents can work together" hint="Gives every agent the tools to write to the others and ask for help. Sessions that are open now pick this up when they start again.">
        <Toggle label="Agents can work together" on={zoo.enabled} onChange={(enabled) => set({ enabled })} />
      </Row>
      <Row title="Letters between agents" hint={"You can read every letter in the Mailroom either way. Urgent ones, like \"stop, you're overwriting my file\", never wait for you."}>
        <Choice label="Letters between agents" value={zoo.mailDelivery} onChange={(mailDelivery) => set({ mailDelivery })} options={[["auto", "Deliver them"], ["review", "Show me first"]]} />
      </Row>
      <Row title="Letters wake sleeping sessions" hint="A letter to a session that isn't running starts it. Off: it waits until you open that session.">
        <Toggle label="Letters wake sleeping sessions" on={zoo.mailWakes} onChange={(mailWakes) => set({ mailWakes })} />
      </Row>
    </section>
  );
}
