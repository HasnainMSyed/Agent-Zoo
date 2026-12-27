// When a letter is delivered, the sender's mascot carries it to the receiver's. Off with reduced motion or hidden mascots.

import { useEffect, useRef, useState } from "react";
import type { ZooEvents } from "@shared/together";
import { Face } from "./MailCard";
import { useZoo } from "./ui";
import { useMail } from "./useMail";

type Flight = ZooEvents["mail:flight"] & { n: number };
const LAST_MS = 2600;

export function MailCourier() {
  const { active, prefs } = useZoo();
  const [flights, setFlights] = useState<Flight[]>([]);
  const here = useRef("");
  here.current = active ? active.info.project ?? active.info.cwd : "";
  const still = prefs.reduceMotion || !prefs.showMascots;
  useEffect(() => {
    if (still) return;
    let n = 0;
    return window.agents.zoo.on("mail:flight", (f) => {
      if (f.project !== here.current || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const flight = { ...f, n: ++n };
      setFlights((list) => [...list.slice(-1), flight]);
      setTimeout(() => setFlights((list) => list.filter((x) => x !== flight)), LAST_MS);
    });
  }, [still]);
  return (
    <div className="mail-courier" aria-hidden="true">
      {flights.map((f) => (
        <div key={f.n} className="mail-flight">
          <Face agent={f.from.agent} size={34} />
          <span className="mail-path"><svg viewBox="0 0 24 18"><rect x="1" y="1" width="22" height="16" rx="2.5" /><path d="M2 3l10 7.5L22 3" /></svg></span>
          <Face agent={f.to.agent} size={34} />
        </div>
      ))}
    </div>
  );
}

/** How many letters to you haven't been read (the badge on the Mailroom button). */
export function MailBadge() {
  const { active } = useZoo();
  const n = useMail(active ? active.info.project ?? active.info.cwd : undefined).filter((l) => l.unread || l.state === "review").length;
  return active && n ? <span className="tool-badge" aria-label={`${n} need your attention`}>{n > 9 ? "9+" : n}</span> : null;
}
