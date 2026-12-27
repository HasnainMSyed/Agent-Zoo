import { useZooSettings } from "./ui";

export function HelperSettings() {
  const [s, set] = useZooSettings();
  if (!s) return null;
  return <section className="set-card helper-settings"><h2>Helpers</h2>
    <label>Helpers working at once <input type="number" min={1} max={32} value={s.helperLimit}
      onChange={e => { if (e.target.validity.valid && e.target.value) set({ helperLimit: e.target.valueAsNumber }); }} /></label>
    <label>Pause after this many messages between agents <input type="number" min={1} max={100} value={s.exchangeLimit}
      onChange={e => { if (e.target.validity.valid && e.target.value) set({ exchangeLimit: e.target.valueAsNumber }); }} /></label>
    <p className="muted small">Your next message resets the count for this project.</p>
  </section>;
}
