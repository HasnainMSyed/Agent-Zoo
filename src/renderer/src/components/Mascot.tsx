import { useEffect, useState } from "react";
import type { MascotPack } from "../mascots";
import type { MascotState } from "../state";
import "../mascots/mascot.css";

const LABELS: Record<MascotState, string> = {
  idle: "Ready", thinking: "Thinking", working: "Working", waiting: "Needs your approval", done: "Done", error: "Something went wrong",
};

/** Shows a pack's SVG and animates it from the session state. "done" settles back to idle after a moment. */
export function Mascot({ pack, state, size = 64 }: { pack?: MascotPack; state: MascotState; size?: number }) {
  const [shown, setShown] = useState<MascotState>(state);
  useEffect(() => {
    setShown(state);
    if (state !== "done") return;
    const t = setTimeout(() => setShown("idle"), 3500);
    return () => clearTimeout(t);
  }, [state]);
  if (!pack) return null;
  return (
    <div className="mascot" data-state={shown} data-tint={pack.tint} style={{ width: size, height: size }} title={`${pack.name}: ${LABELS[shown]}`}
      role="img" aria-label={`${pack.name}, ${LABELS[shown]}`} dangerouslySetInnerHTML={{ __html: pack.svg }} />
  );
}

/** The shades: each agent's own colour (as set in Settings) laid over the drawing, keeping its light and dark. Rendered once, inside the app. */
export function TintFilters() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      {(["claude", "codex", "grok", "gemini"] as const).map((a) => (
        <filter key={a} id={`zoo-tint-${a}`} x="-30%" y="-30%" width="160%" height="160%" colorInterpolationFilters="sRGB">
          <feFlood style={{ floodColor: `var(--agent-${a})` }} floodOpacity=".6" result="shade" />
          <feBlend in="shade" in2="SourceGraphic" mode="color" result="mixed" />
          <feComposite in="mixed" in2="SourceAlpha" operator="in" />
        </filter>
      ))}
    </svg>
  );
}

export const mascotLabel = (s: MascotState) => LABELS[s];
