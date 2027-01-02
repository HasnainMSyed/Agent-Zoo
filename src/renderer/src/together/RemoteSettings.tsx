// Settings → Together: the phone web app, and agents in ordinary terminals.

import { useContext, useEffect, useState } from "react";
import type { RemoteState } from "@shared/remote";
import { Row, Toggle } from "../components/SettingsPage";
import { ZooContext, errorText, useZooSettings, type ZooUi } from "./ui";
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

/** Reads project folders the desktop already knows (pinned, chosen, past, and open). */
function knownDesktopProjects(zooUi: ZooUi | null): string[] {
  const out = new Set<string>();
  const add = (p?: string) => { if (typeof p === "string" && p.trim()) out.add(p); };
  if (zooUi) {
    for (const s of Object.values(zooUi.sessions)) if (!s.info.cloud) add(s.info.project ?? s.info.cwd);
    for (const p of zooUi.past) if (!p.cloud) add(p.cwd);
  }
  try {
    const pinned = JSON.parse(localStorage.getItem("zoo.pinnedFolders") ?? "[]");
    if (Array.isArray(pinned)) for (const p of pinned) add(p);
    const stored = JSON.parse(localStorage.getItem("zoo.projects") ?? "{}");
    if (Array.isArray(stored?.chosen)) for (const p of stored.chosen) add(p);
  } catch { /* storage unavailable */ }
  return [...out];
}

export function RemoteSettings() {
  const zooUi = useContext(ZooContext);
  const [zoo, set] = useZooSettings();
  const [state, setState] = useState<RemoteState>({});
  const [address, setAddress] = useState("");
  const [pair, setPair] = useState<{ link: string; qr: boolean[][]; until: number } | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    window.agents.zoo.call("remote:state", {}).then(setState).catch(() => {});
    return window.agents.zoo.on("remote:state", setState);
  }, []);

  // Share known projects and default approval modes with the phone server so starting a session
  // from a phone uses only projects Agent Zoo already knows and never raises permission levels.
  const claudeMode = zooUi?.prefs.claudeMode;
  const codexMode = zooUi?.prefs.codexMode;
  const geminiMode = zooUi?.prefs.geminiMode;
  const sessionCount = zooUi ? Object.keys(zooUi.sessions).length : 0;
  const pastCount = zooUi?.past.length ?? 0;
  useEffect(() => {
    const projects = knownDesktopProjects(zooUi);
    const modes = zooUi ? { claude: claudeMode, codex: codexMode, gemini: geminiMode } : undefined;
    window.agents.zoo.call("remote:sync", { projects, modes }).catch(() => {});
  }, [zooUi, claudeMode, codexMode, geminiMode, sessionCount, pastCount, state.phone?.on]);

  const devices = state.phone?.devices ?? [];
  // The code works once: a new device means it's used up.
  useEffect(() => setPair(null), [devices.length, state.phone?.on]);
  useEffect(() => { if (!pair) return; const t = setTimeout(() => setPair(null), Math.max(0, pair.until - Date.now())); return () => clearTimeout(t); }, [pair]);
  if (!zoo) return null;
  const where = address || state.phone?.addresses[0] || "";
  const copy = (text: string) => { navigator.clipboard.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(""), 1500); }).catch(() => {}); };

  return (
    <>
      <section className="set-card">
        <h2>Phone and other computers</h2>
        <Row title="Phone access" hint="Watch agents, answer approvals and questions, send messages, and start new sessions in known projects from a phone on the same network. This computer has to stay on with Agent Zoo open.">
          <Toggle label="Phone access" on={zoo.phone} onChange={(phone) => { setError(""); set({ phone }); }} />
        </Row>
        {(error || state.errors?.phone) && <p className="mail-error" role="alert">{error || state.errors?.phone}</p>}
        {state.phone?.on && <>
          <p className="muted small">Use this only on a network you trust, such as your home Wi-Fi. Plain HTTP on a local network isn't encrypted, and a paired device can send messages and approve commands (it can't raise approval modes or open unknown folders). You can add the page to your phone's Home Screen; for encrypted access away from home (and HTTPS features like service workers), use a private network such as Tailscale with <code>tailscale serve</code> — never an open router port. See <code>docs/PHONE.md</code>.</p>
          {state.phone.port > 0 && <p className="muted small phone-port">Listening on port <code>{state.phone.port}</code></p>}
          {where ? (
            <div className="phone-pair">
              {state.phone.addresses.length > 1 && <label>Address <select className="text-input" value={where} onChange={(e) => { setAddress(e.target.value); setPair(null); }}>{state.phone.addresses.map((a) => <option key={a}>{a}</option>)}</select></label>}
              {pair ? <>
                <Qr grid={pair.qr} />
                <p className="small">Scan this with your phone's camera. It works once, for 10 minutes.</p>
                <div className="phone-pair-actions">
                  <button className="btn-small" onClick={() => copy(pair.link)}>{copied === pair.link ? "Copied" : "Copy the link instead"}</button>
                  <button className="btn-small" onClick={() => setPair(null)}>Hide code</button>
                </div>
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
