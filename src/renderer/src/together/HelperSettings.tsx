import { Row } from "../components/SettingsPage";
import { useZooSettings } from "./ui";

export function HelperSettings() {
  const [s, set] = useZooSettings();
  if (!s) return null;
  const number = (label: string, value: number, max: number, change: (n: number) => void) => (
    <input type="number" aria-label={label} min={1} max={max} value={value}
      onChange={(e) => { if (e.target.validity.valid && e.target.value) change(e.target.valueAsNumber); }} />
  );
  return (
    <section className="set-card helper-settings">
      <h2>Helpers</h2>
      <Row title="Helpers working at once" hint="More than this wait for a free spot.">{number("Helpers working at once", s.helperLimit, 32, (helperLimit) => set({ helperLimit }))}</Row>
      <Row title="Pause after this many messages between agents" hint="So agents can't keep each other busy without you. Your next message starts the count again.">{number("Messages between agents", s.exchangeLimit, 100, (exchangeLimit) => set({ exchangeLimit }))}</Row>
    </section>
  );
}
