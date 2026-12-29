// The browser while an agent uses it: its page, its pointer, a line saying what it does, and the
// question whether it may open a site. What may happen is decided in src/main/together/browser.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserAnswer, BrowserState } from "@shared/browser";
import { packFor } from "../mascots";
import { Mascot } from "../components/Mascot";
import { errorText, useZoo } from "./ui";
import { Face } from "./MailCard";
import "./browser.css";

export function useAgentBrowser(): BrowserState {
  const [state, set] = useState<BrowserState>({ opened: 0, hands: "agent", active: false });
  useEffect(() => {
    window.agents.zoo.call("browser:state", {}).then(set).catch(() => {});
    return window.agents.zoo.on("browser:state", set);
  }, []);
  return state;
}

/** Above the message box: may this agent open this site? */
export function BrowserAsk() {
  const { active } = useZoo(), { question: q } = useAgentBrowser();
  const [error, setError] = useState("");
  if (!q || q.sessionId !== active?.info.id) return null;
  const answer = (a: BrowserAnswer) => { setError(""); window.agents.zoo.call("browser:decide", { id: q.id, answer: a }).catch((e) => setError(errorText(e))); };
  return (
    <section className="browser-ask" data-agent={q.agent} role="group" aria-label={`${q.who} wants to open ${q.site}`} key={q.id}>
      <header>
        <Face agent={q.agent} />
        <div className="mail-who"><strong>{q.who} wants to open <bdi className="ask-site">{q.site}</bdi></strong>
          <small className="ask-url" title={q.url}>{q.url}</small></div>
      </header>
      {q.local && <p>This is a server running on your computer.</p>}
      {q.odd && <p className="ask-warn">Careful: this address has special letters, which can make it look like another site.</p>}
      {q.plain && <p className="ask-warn">This site isn't encrypted, so others on the network could read along.</p>}
      {error && <p className="mail-error" role="alert">{error}</p>}
      <div className="mail-actions">
        <button className="btn-primary" onClick={() => answer("once")} title="Until it leaves this site or finishes">Allow once</button>
        <button className="btn-small" onClick={() => answer("chat")} title={`Only ${q.site}, until this chat is closed`}>Allow for this chat</button>
        <button className="btn-ghost" onClick={() => answer("no")}>Don't allow</button>
      </div>
    </section>
  );
}

// React drops a plain `true` here, so it has to be text. Without it, links for a new tab do nothing;
// with it they open in this page (agent-page.ts allows no real pop-ups).
const POPUPS = { allowpopups: "true" as unknown as boolean };
const NEED = { password: "your password or sign-in code", payment: "the payment details" };

/** `shown`: it's what the pane shows. The page keeps working when it isn't. */
export function AgentPage({ state, shown }: { state: BrowserState; shown: boolean }) {
  const { prefs } = useZoo();
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const view = state.view!, user = state.hands === "user";
  const call = useCallback((name: "browser:take" | "browser:resume" | "browser:stop") => { setError(""); window.agents.zoo.call(name, {}).catch((e) => setError(errorText(e))); }, []);

  // Clicking in the page gives it the keyboard, also when an agent does the clicking. Whatever the
  // user was typing in gets it straight back. There's no event for this, so look at every frame.
  useEffect(() => {
    if (user) return;
    let last: HTMLElement | null = null, frame = 0;
    const look = () => {
      const now = document.activeElement as HTMLElement | null;
      if (now?.tagName === "WEBVIEW" && box.current?.contains(now)) { now.blur(); if (last?.isConnected) last.focus({ preventScroll: true }); }
      else if (now && now !== document.body) last = now;
      else last = null;
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [user]);

  const p = state.pointer, asking = state.question;
  const line = user ? (state.need ? <><strong>{view.who} needs you.</strong> Please fill in {NEED[state.need]}. {view.who} can't see what you type there.</> : <><strong>You have the page.</strong>{state.active && ` ${view.who} waits.`}</>)
    : asking ? <><strong>{view.who} waits for your answer</strong> about {asking.site}, in the chat.</>
    : state.doing ? <><strong>{view.who}</strong> is {state.doing}</>
    : state.active ? <><strong>{view.who}</strong> has the browser</> : <><strong>{view.who}</strong> is done here</>;
  return (
    <div className="agent-browser" data-agent={view.agent} data-hands={state.hands} data-shown={shown || undefined}>
      <div className="agent-bar">
        {prefs.showMascots ? <Mascot pack={packFor(view.agent)} state={user || asking ? "waiting" : state.doing ? "working" : "idle"} size={26} /> : <span className={`dot agent-${view.agent}`} aria-hidden="true" />}
        <div className="agent-line"><span role="status">{line}</span><small title={state.url}>{state.url ?? "No page yet"}</small></div>
        {user ? <button className="btn-small primary" onClick={() => call("browser:resume")}>{state.need ? "Done, go on" : `Let ${view.who} continue`}</button>
          : <button className="btn-small" onClick={() => call("browser:take")} title={`Use the page yourself; ${view.who} waits`}>Take over</button>}
        <button className={`btn-small ${state.active ? "agent-stop" : ""}`} onClick={() => call("browser:stop")} title={state.active ? `Closes the page and keeps ${view.who} out of the browser until your next message` : "Closes the page"}>{state.active ? "Stop" : "Close"}</button>
      </div>
      {error && <p className="mail-error" role="alert">{error}</p>}
      <div className="agent-page" ref={box}>
        <div className="agent-view" inert={!user}><webview src="about:blank" partition={view.partition} {...POPUPS} /></div>
        {/* The first click only takes the page over, so it can't land on something by accident. */}
        {!user && <div className="agent-shield" aria-hidden="true" title="Click to take over" onPointerDown={() => call("browser:take")} />}
        {!user && p && (
          <div className="agent-pointer" aria-hidden="true" data-press={p.press || undefined} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}>
            <svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2.500 20 12l-7.200 1.600L9 20.500z" /></svg>
            {prefs.showMascots && <Mascot pack={packFor(view.agent)} state="idle" size={26} />}
          </div>
        )}
      </div>
    </div>
  );
}
