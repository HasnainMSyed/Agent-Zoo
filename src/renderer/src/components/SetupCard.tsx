// First start: which agents are on this computer and signed in. Agent Zoo uses their own sign-ins,
// so there is nothing to connect for the ones that are ready.
import type { AgentId } from "@shared/events";
import type { AccountInfo } from "@shared/commands";
import { packFor } from "../mascots";
import { Mascot } from "./Mascot";
import { AGENT_NAMES } from "./Usage";

export type Accounts = Record<AgentId, AccountInfo>;
const GET: Record<AgentId, string> = {
  claude: "https://code.claude.com/docs/en/setup", codex: "https://developers.openai.com/codex/cli",
  grok: "https://docs.x.ai/build/overview", gemini: "https://antigravity.google/docs/cli",
};

export function SetupCard({ accounts, onSignIn, onAgain, onDone }: { accounts: Accounts | null; onSignIn: () => void; onAgain: () => void; onDone: () => void }) {
  const ready = accounts ? Object.values(accounts).filter((a) => a.installed && a.signedIn !== false).length : 0;
  return (
    <section className="home-section setup" aria-label="Your agents">
      <span className="home-label">Your agents</span>
      <p className="muted small">{!accounts ? "Looking for agents on this computer…"
        : ready ? "Found on this computer. Agents you're already signed in to work right away; there's nothing to connect."
        : "Agent Zoo runs the agents installed on this computer. Get at least one to start."}</p>
      {accounts && <ul className="setup-list">{(Object.keys(AGENT_NAMES) as AgentId[]).map((a) => {
        const i = accounts[a];
        return <li key={a} data-skin={a}>
          <Mascot pack={packFor(a)} state="idle" size={34} />
          <div className="sa-text"><strong>{AGENT_NAMES[a]}</strong><span>{!i.installed ? "Not on this computer" : i.signedIn ? "Ready" : i.signedIn === false ? "Installed, but signed out" : "Installed; couldn't check the sign-in"}</span></div>
          {!i.installed ? <button className="btn-small" onClick={() => window.open(GET[a], "_blank")}>How to get it</button>
            : i.signedIn === false && <button className="btn-small primary" onClick={onSignIn}>Sign in</button>}
        </li>;
      })}</ul>}
      {accounts && <div className="modal-actions"><button className="btn-small" onClick={onAgain}>Look again</button>{ready > 0 && <button className="btn-small primary" onClick={onDone}>Got it</button>}</div>}
    </section>
  );
}
