// "Buy me a coffee" (Settings → Coffee): a pot fills a cup while the mascots wait for theirs.
// They cheer when you point at the button, and pull the window open together when you press it.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentId } from "@shared/events";
import type { MascotPack } from "../mascots";
import { openInApp } from "./InAppPage";
import { Mascot } from "./Mascot";

export const COFFEE_URL = "https://buymeacoffee.com/hasnainms";

export function CoffeeScene() {
  return (
    <svg className="coffee-scene" viewBox="0 0 200 150" aria-hidden="true">
      <defs><clipPath id="coffee-inside"><path d="M52 73h62v26a22 22 0 0 1-22 22H74a22 22 0 0 1-22-22z" /></clipPath></defs>
      <g className="cs-steam"><path d="M68 62c-5-7 5-10 0-18" /><path d="M83 62c-5-7 5-10 0-18" /><path d="M98 62c-5-7 5-10 0-18" /></g>
      <rect className="cs-stream" x="81" y="44" width="4" height="74" rx="2" />
      <g clipPath="url(#coffee-inside)"><g className="cs-fill"><path className="cs-wave" d="M-8 80q10-6 20 0t20 0 20 0 20 0 20 0 20 0 20 0 20 0v60H-8z" /></g></g>
      <path className="cs-cup" d="M50 70h66v29a24 24 0 0 1-24 24H74a24 24 0 0 1-24-24z" />
      <path className="cs-cup" d="M116 78h6a11 11 0 0 1 0 22h-7" />
      <path className="cs-cup" d="M38 133h90" />
      <g className="cs-pot">
        <path className="cs-pot-body" d="M106 14h44l6 40a8 8 0 0 1-8 9h-40a8 8 0 0 1-8-9z" />
        <path className="cs-pot-line" d="M106 14l-15 10 12 12M156 22h8a9 9 0 0 1 9 10l-2 12a8 8 0 0 1-8 7h-6M112 8h32" />
      </g>
      <path className="cs-heart" d="M83 36c-8-6-12-10-12-15a6 6 0 0 1 12-3 6 6 0 0 1 12 3c0 5-4 9-12 15z" />
    </svg>
  );
}

type Packs = [AgentId, MascotPack | undefined][];
const PULL_MS = 750; // as long as the coffee-pull animation

/** One mascot at each corner, pulling an empty window to the size the real one has. */
function PullOpen({ packs, onOpen, onGone }: { packs: Packs; onOpen: () => void; onGone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    // The real window fades in underneath before this one goes, so nothing blinks.
    const open = setTimeout(() => { onOpen(); setLeaving(true); }, PULL_MS), gone = setTimeout(onGone, PULL_MS + 400);
    return () => { clearTimeout(open); clearTimeout(gone); };
  }, []);
  return createPortal(
    <div className={`coffee-pull ${leaving ? "leaving" : ""}`} aria-hidden="true"><div className="coffee-pull-window">
      <span className="coffee-pull-cup">☕</span>
      {packs.map(([a, pack]) => <span key={a} className="coffee-puller"><Mascot pack={pack} state="working" size={64} /></span>)}
    </div></div>, document.querySelector(".app") ?? document.body);
}

export function CoffeeCard({ packs }: { packs: Packs }) {
  const [cheer, setCheer] = useState(false), [pulling, setPulling] = useState(false);
  const show = () => openInApp("Buy me a coffee", COFFEE_URL);
  const press = () => {
    const calm = document.documentElement.matches(".reduce-motion, .no-mascots") || matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (calm) show(); else setPulling(true);
  };
  const on = () => setCheer(true), off = () => setCheer(false);
  return (
    <section id="set-coffee" className={`set-card coffee ${cheer ? "cheer" : ""}`}>
      <h2>Coffee</h2>
      <div className="coffee-body">
        <CoffeeScene />
        <div>
          <p>Agent Zoo is free, and it keeps the agents fed. If it saves you some time, you can buy its keeper a coffee.</p>
          <p className="muted small">The zoo runs on caffeine and good bug reports. Both are welcome.</p>
          <div className="coffee-queue">{packs.map(([a, pack]) => <Mascot key={a} pack={pack} state={cheer ? "done" : "idle"} size={60} />)}</div>
          <button className="btn-primary big coffee-btn" onMouseEnter={on} onMouseLeave={off} onFocus={on} onBlur={off} onClick={press} disabled={pulling}><span className="coffee-btn-cup" aria-hidden="true">☕</span> Buy me a coffee</button>
          {pulling && <PullOpen packs={packs} onOpen={show} onGone={() => setPulling(false)} />}
        </div>
      </div>
    </section>
  );
}
