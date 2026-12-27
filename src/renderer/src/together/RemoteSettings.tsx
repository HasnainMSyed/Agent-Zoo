// Settings → Together: the phone page, and agents in ordinary terminals.

import { useEffect, useState } from "react";
import type { RemoteState } from "@shared/remote";
import { Row, Toggle } from "../components/SettingsPage";
import { errorText, useZooSettings } from "./ui";
import "./remote.css";

const JOIN = (url: string): [string, string][] => [
  ["Claude Code", `claude mcp add --scope user --transport http agent-zoo-terminal ${url}`],
  ["Codex", `codex mcp add agent-zoo-terminal --url ${url}`],
  ["Grok", `grok mcp add agent-zoo-terminal ${url}`],
  ["Gemini", `agy mcp add agent-zoo-terminal ${url}`],
];

function Qr({ grid }: { grid: boolean[][] }) {
  const n = grid.length + 8; // the white edge scanners need
  return (
    <svg className="qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label="Code to scan with your phone" shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path fill="#000" d={grid.flatMap((row, y) => row.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ""))).join("")} />
    </svg>
  );
}

export function RemoteSettings() {
  const [zoo, set] = useZooSettings();
  const [state, setState] = useState<RemoteState>({});
  const [address, setAddress] = useState("");
  const [pair, setPair] = useState<{ link: string; qr: boolean[][]; until: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => { window.agents.zoo.call("remote:state", {}).then(setState).catch(() => {}); return window.agents.zoo.on("remote:state", setState); }, []);
  const devices = state.phone?.devices ?? [];
  // The code works once: a new device means it's used up.
  useEffect(() => setPair(null), [devices.length, state.phone?.on]);
  useEffect(() => { if (!pair) return; const t = setTimeout(() => setPair(null), pair.until - Date.now()); return () => clearTimeout(t); }, [pair]);
  if (!zoo) return null;
  const where = address || state.phone?.addresses[0] || "";
  const copy = (text: string) => { navigator.clipboard.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(""), 1500); }).catch(() => {}); };
  return (
    <>
      <section className="set-card">
        <h2>Phone and other computers</h2>
        <Row title="Phone access" hint="Watch your agents, answer them and send messages from a browser on the same network. This computer has to stay on with Agent Zoo open.">
          <Toggle label="Phone access" on={zoo.phone} onChange={(phone) => { setError(""); set({ phone }); }} />
        </Row>
        {(error || state.errors?.phone) && <p className="mail-error" role="alert">{error || state.errors?.phone}</p>}
        {state.phone?.on && <>
          <p className="muted small">Use this only on a network you trust, such as your home Wi-Fi. The connection isn't encrypted, and a connected device can do everything you can do in a chat, including approving commands. To reach it from elsewhere, use a private network app such as Tailscale, never an open port on your router.</p>
          {where ? (
            <div className="phone-pair">
              {state.phone.addresses.length > 1 && <label>Address <select className="text-input" value={where} onChange={(e) => { setAddress(e.target.value); setPair(null); }}>{state.phone.addresses.map((a) => <option key={a}>{a}</option>)}</select></label>}
              {pair ? <>
                <Qr grid={pair.qr} />
                <p className="small">Scan this with your phone's camera. It works once, for 10 minutes.</p>
                <button className="btn-small" onClick={() => copy(pair.link)}>{copied === pair.link ? "Copied" : "Copy the link instead"}</button>
              </> : <button className="btn-primary" onClick={() => { setError(""); window.agents.zoo.call("remote:pair", { address: where }).then(setPair).catch((e) => setError(errorText(e))); }}>Connect a device</button>}
            </div>
          ) : <p className="muted small">This computer isn't on a network right now.</p>}
        </>}
        {devices.map((d) => (
          <Row key={d.id} title={d.name} hint={`Last used ${new Date(d.seen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}>
            <button className="btn-small" onClick={() => window.agents.zoo.call("remote:forget", { id: d.id }).catch(() => {})}>Disconnect</button>
          </Row>
        ))}
      </section>
      <section className="set-card">
        <h2>Agents in a terminal</h2>
        <Row title="Let terminal agents join" hint="An agent you run in an ordinary terminal can write to the ones in here, when they work in the same folder. It collects its letters itself, so answers can take a while.">
          <Toggle label="Let terminal agents join" on={zoo.terminalAgents} onChange={(terminalAgents) => set({ terminalAgents })} />
        </Row>
        {state.errors?.join && <>
          <p className="mail-error" role="alert">{state.errors.join}</p>
          <Row title="Use a new address" hint="Terminal agents have to be connected again afterwards."><button className="btn-small" onClick={() => window.agents.zoo.call("remote:new-join", {}).catch(() => {})}>Change it</button></Row>
        </>}
        {state.join && <>
          <p className="muted small">Run one of these once in a terminal, then tell that agent to join Agent Zoo. The address holds a secret, so don't share it.</p>
          {JOIN(state.join).map(([name, cmd]) => (
            <Row key={name} title={name} hint={cmd.replace(/join\/.*/, "join/…")}><button className="btn-small" onClick={() => copy(cmd)}>{copied === cmd ? "Copied" : "Copy command"}</button></Row>
          ))}
          <Row title="Change the secret" hint="Terminal agents have to be connected again afterwards."><button className="btn-small" onClick={() => window.agents.zoo.call("remote:new-join", {}).catch(() => {})}>Change it</button></Row>
        </>}
      </section>
    </>
  );
}
