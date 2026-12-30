import { Row, Toggle } from "../components/SettingsPage";
import { useState } from "react";
import { PastHelpers } from "./PastHelpers";
import { useZooSettings } from "./ui";

export function HelperSettings() {
  const [s, set] = useZooSettings(), [past, setPast] = useState<"look" | "ask" | null>(null);
  if (!s) return null;
  const number = (label: string, value: number, max: number, change: (n: number) => void) => (
    <input type="number" aria-label={label} min={1} max={max} value={value}
      onChange={(e) => { if (e.target.validity.valid && e.target.value) change(e.target.valueAsNumber); }} />
  );
  return (
    <section className="set-card helper-settings">
      <h2>Helpers</h2>
      <Row title="Helpers working at once" hint="More than this wait for a free spot.">{number("Helpers working at once", s.helperLimit, 32, (helperLimit) => set({ helperLimit }))}</Row>
      <Row title="Pause a crew after this many letters" hint="So agents can't keep each other busy without you. A letter to everyone counts once, and your next message starts the count again. You can switch it off for one crew in the Mailroom.">{number("Letters before a crew pauses", s.crewLimit, 200, (crewLimit) => set({ crewLimit }))}</Row>
      <Row title="Wait when a plan limit is nearly used up" hint="Work from other agents waits until the limit resets, if that's within about 5 hours. Your own messages never wait.">
        <Toggle label="Wait when a plan limit is nearly used up" on={s.limitWaits} onChange={(limitWaits) => set({ limitWaits })} />
      </Row>
      <Row title="Delete helpers' copies when they're done" hint="A day after a helper's work reached your project, its own folder goes. That frees space, but it can't be undone. What it did stays listed below.">
        <Toggle label="Delete helpers' copies when they're done" on={s.tidyCopies} onChange={(on) => (on ? setPast("ask") : set({ tidyCopies: false }))} />
      </Row>
      <Row title="Past helpers" hint="What each one was asked, what it reported and what it changed">
        <button className="btn-small" onClick={() => setPast("look")}>Show</button>
      </Row>
      {past && <PastHelpers asking={past === "ask"} onClose={() => setPast(null)} onAgree={() => { set({ tidyCopies: true }); setPast(null); }} />}
    </section>
  );
}
