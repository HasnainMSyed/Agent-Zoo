// Top bar: carry this conversation on with another agent, plus the compact handoff card in Chat.

import { useEffect, useRef, useState } from "react";
import type { AgentId } from "@shared/events";
import type { Envelope } from "@shared/together";
import type { HandoffEndpoint, HandoffLink } from "@shared/conversation";
import "@shared/conversation";
import { Markdown } from "../components/Markdown";
import { AGENT_LABEL, errorText, useZoo } from "./ui";
import "./conversation.css";

const AGENTS: AgentId[] = ["claude", "codex", "grok", "gemini"];

export function SwitchAgent() {
  const zoo = useZoo();
  const active = zoo.active;
  const sid = active?.info.id;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [waitTarget, setWaitTarget] = useState<AgentId | null>(null);
  const [links, setLinks] = useState<HandoffLink[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
    setWaitTarget(null);
    setError("");
  }, [sid]);

  useEffect(() => {
    if (!sid) { setLinks([]); return; }
    const load = () => window.agents.zoo.call("conv:links", { sessionId: sid }).then(setLinks).catch(() => setLinks([]));
    load();
    return window.agents.zoo.on("conv:links", load);
  }, [sid, active?.nativeId]);

  // Close popover on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);

  // If the user chose "Wait for turn to finish, then switch", switch as soon as the turn ends.
  useEffect(() => {
    if (!waitTarget || !active || active.running) return;
    const target = waitTarget;
    setWaitTarget(null);
    doSwitch(target, false);
  }, [waitTarget, active?.running]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!active || active.info.cloud) return null;

  const doSwitch = async (target: AgentId, stopFirst: boolean) => {
    setBusy(true);
    setError("");
    try {
      await window.agents.zoo.call("conv:switch", { sessionId: active.info.id, agent: target, stopFirst });
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const openLinked = async (ep: HandoffEndpoint) => {
    setError("");
    try {
      const res = await window.agents.zoo.call("conv:open-linked", { key: ep.key, sessionId: ep.sessionId });
      zoo.select(res.sessionId);
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const others = AGENTS.filter((a) => a !== active.info.agent);
  const myKey = active.nativeId ? `${active.info.agent}:${active.nativeId}` : undefined;
  const counterparts = links.map((l) => {
    const isFrom = l.from.sessionId === active.info.id || (myKey && l.from.key === myKey);
    return { id: l.id, dir: isFrom ? "to" as const : "from" as const, endpoint: isFrom ? l.to : l.from };
  });
  const latestLink = counterparts[0];

  return (
    <div className="conv-switch-wrap" ref={wrapRef}>
      {latestLink && (
        <button className="conv-link-chip" onClick={() => openLinked(latestLink.endpoint)}
          title={latestLink.dir === "to" ? `Open continuation in ${AGENT_LABEL[latestLink.endpoint.agent]}` : `Open original ${AGENT_LABEL[latestLink.endpoint.agent]} session`}>
          <span className={`dot mini agent-${latestLink.endpoint.agent}`} aria-hidden="true" />
          {latestLink.dir === "to" ? `Continued in ${AGENT_LABEL[latestLink.endpoint.agent]}` : `From ${AGENT_LABEL[latestLink.endpoint.agent]}`}
        </button>
      )}
      <button className={`conv-top-btn ${open || waitTarget ? "on" : ""}`} aria-expanded={open}
        aria-label="Switch agent"
        title="Carry this conversation on with another agent"
        onClick={() => setOpen((v) => !v)}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 3l4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16" />
        </svg>
        <span className="conv-top-label">{waitTarget ? `Switching…` : "Switch"}</span>
      </button>

      {open && (
        <div className="conv-popover" role="dialog" aria-label="Switch agent">
          <div className="conv-pop-head">
            <strong>Switch agent</strong>
            <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">×</button>
          </div>
          <p className="muted small conv-pop-note">
            Starts a new session in this folder with a summary of this conversation. The original stays untouched, and the new agent starts in its normal permission mode.
          </p>

          {active.running && (
            <div className="conv-running-box">
              <span>{AGENT_LABEL[active.info.agent]} is still working on a turn.</span>
              {waitTarget ? (
                <div className="conv-running-actions">
                  <span className="muted small">Waiting to switch to {AGENT_LABEL[waitTarget]}…</span>
                  <button className="btn-small primary" disabled={busy} onClick={() => { const t = waitTarget; setWaitTarget(null); doSwitch(t, true); }}>Stop now and switch</button>
                  <button className="btn-small" onClick={() => setWaitTarget(null)}>Cancel</button>
                </div>
              ) : (
                <span className="muted tiny">Pick an agent below to wait for this turn, or stop it and switch now.</span>
              )}
            </div>
          )}

          <div className="conv-agent-list">
            {others.map((a) => (
              <div key={a} className="conv-agent-row">
                <span className={`dot agent-${a}`} aria-hidden="true" />
                <span className="conv-agent-name">{AGENT_LABEL[a]}</span>
                {active.running ? (
                  <div className="conv-agent-btns">
                    <button className="btn-small" disabled={busy} onClick={() => setWaitTarget(a)}>Wait</button>
                    <button className="btn-small primary" disabled={busy} onClick={() => { setWaitTarget(null); doSwitch(a, true); }}>Stop and switch</button>
                  </div>
                ) : (
                  <button className="btn-small primary" disabled={busy} onClick={() => doSwitch(a, false)}>
                    {busy ? "Switching…" : "Switch"}
                  </button>
                )}
              </div>
            ))}
          </div>

          {counterparts.length > 0 && (
            <div className="conv-links-section">
              <div className="conv-links-title">Linked sessions</div>
              {counterparts.map((c) => (
                <button key={c.id} className="conv-linked-row" onClick={() => openLinked(c.endpoint)}>
                  <span className={`dot mini agent-${c.endpoint.agent}`} aria-hidden="true" />
                  <span>{c.dir === "to" ? "Continued in" : "Continued from"} <strong>{AGENT_LABEL[c.endpoint.agent]}</strong></span>
                  <span className="muted tiny conv-linked-title">{c.endpoint.title}</span>
                </button>
              ))}
            </div>
          )}

          {error && <p className="panel-error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** Compact card rendered inside Chat for a handoff envelope. */
export function HandoffCard({ env }: { env: Envelope }) {
  const zoo = useZoo();
  const [expanded, setExpanded] = useState(false);
  const [openError, setOpenError] = useState("");
  const fromAgent = (env.attrs.fromAgent as AgentId | undefined);
  const fromName = fromAgent && AGENT_LABEL[fromAgent] ? AGENT_LABEL[fromAgent] : (env.attrs.from || "another agent");
  const isSide = env.attrs.sideChat === "true";
  const hasOrigin = Boolean(env.attrs.fromKey || env.attrs.fromSessionId);

  const openOrigin = async () => {
    setOpenError("");
    try {
      const res = await window.agents.zoo.call("conv:open-linked", { key: env.attrs.fromKey, sessionId: env.attrs.fromSessionId });
      zoo.select(res.sessionId);
    } catch (err) {
      setOpenError(errorText(err));
    }
  };

  return (
    <div className="zoo-envelope conv-handoff-card" data-kind="handoff">
      <div className="conv-handoff-head">
        {fromAgent && <span className={`dot mini agent-${fromAgent}`} aria-hidden="true" />}
        <div className="conv-handoff-title">
          <strong>{isSide ? `Context from ${fromName}` : `Continued from ${fromName}`}</strong>
          {env.attrs.fromTitle && <span className="muted small"> · {env.attrs.fromTitle}</span>}
        </div>
        <div className="conv-handoff-actions">
          {hasOrigin && !isSide && (
            <button className="btn-small" onClick={openOrigin}>Open original</button>
          )}
          <button className="btn-small" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Hide summary" : "Show summary"}
          </button>
        </div>
      </div>
      {env.attrs.omitted && <p className="conv-handoff-omitted">{env.attrs.omitted}</p>}
      {openError && <p className="panel-error" role="alert">{openError}</p>}
      {expanded && (
        <div className="conv-handoff-body">
          <Markdown text={env.body} />
        </div>
      )}
    </div>
  );
}
