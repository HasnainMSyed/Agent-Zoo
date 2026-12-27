// Top bar: ask a side question about this conversation without disturbing it.

import { useEffect, useRef, useState } from "react";
import type { PermissionOption } from "@shared/events";
import type { SideChatState } from "@shared/conversation";
import "@shared/conversation";
import { Items } from "../components/Transcript";
import type { Item } from "../state";
import { AGENT_LABEL, errorText, useZoo } from "./ui";
import "./conversation.css";

const MODE_BADGE: Record<SideChatState["mode"], string> = {
  plan: "Plan mode",
  "read-only": "Read-only",
  unrestricted: "No read-only mode",
};

function latestAnswer(items: Item[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.type === "assistant" && it.text.trim()) return it.text.trim();
  }
  return undefined;
}

export function SideChat() {
  const zoo = useZoo();
  const active = zoo.active;
  const mainId = active?.info.id;
  const [sides, setSides] = useState<SideChatState[]>([]);
  const [visibleFor, setVisibleFor] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState("");
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [showEarlier, setShowEarlier] = useState(false);
  const [sentToDraft, setSentToDraft] = useState(false);
  // Remembers how many forked history items existed before the user asked their first side question.
  const baselineCount = useRef<Record<string, number>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.agents.zoo.call("conv:side-state", {}).then(setSides).catch(() => {});
    return window.agents.zoo.on("conv:side-chats", setSides);
  }, []);

  const side = mainId ? sides.find((s) => s.mainSessionId === mainId) : undefined;
  const sideSession = side ? zoo.sessions[side.sideSessionId] : undefined;
  const isOpen = Boolean(mainId && side && visibleFor[mainId]);

  useEffect(() => {
    setShowEarlier(false);
    setSentToDraft(false);
    setError("");
  }, [mainId, side?.sideSessionId]);

  // Capture forked history item count before the first side question is sent.
  useEffect(() => {
    if (!side || !sideSession || side.method !== "fork") return;
    if (baselineCount.current[side.sideSessionId] === undefined && sideSession.items.length > 0 && !sideSession.running) {
      baselineCount.current[side.sideSessionId] = sideSession.items.length;
    }
  }, [side, sideSession?.items.length, sideSession?.running]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sideSession?.items.length, isOpen]);

  if (!active || active.info.cloud) return null;

  const openPanel = async () => {
    if (side && isOpen) { setVisibleFor((v) => ({ ...v, [active.info.id]: false })); return; }
    if (side) { setVisibleFor((v) => ({ ...v, [active.info.id]: true })); return; }
    setOpening(true);
    setError("");
    try {
      await window.agents.zoo.call("conv:side-open", { sessionId: active.info.id });
      setVisibleFor((v) => ({ ...v, [active.info.id]: true }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setOpening(false);
    }
  };

  const closePanel = async () => {
    setVisibleFor((v) => ({ ...v, [active.info.id]: false }));
    if (side) {
      delete baselineCount.current[side.sideSessionId];
      await window.agents.zoo.call("conv:side-close", { mainSessionId: active.info.id }).catch(() => {});
    }
  };

  const keepSession = async () => {
    if (!side) return;
    setError("");
    try {
      const res = await window.agents.zoo.call("conv:side-keep", { mainSessionId: active.info.id });
      delete baselineCount.current[side.sideSessionId];
      setVisibleFor((v) => ({ ...v, [active.info.id]: false }));
      zoo.select(res.sessionId);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const sendQuestion = async () => {
    const q = input.trim();
    if (!q || !side || sideSession?.running) return;
    if (side.method === "fork" && baselineCount.current[side.sideSessionId] === undefined) {
      baselineCount.current[side.sideSessionId] = sideSession?.items.length ?? 0;
    }
    setInput("");
    setError("");
    setSentToDraft(false);
    try {
      await window.agents.zoo.call("conv:side-send", { mainSessionId: active.info.id, text: q });
    } catch (err) {
      setError(errorText(err));
    }
  };

  const stopSide = () => {
    if (side) window.agents.command(side.sideSessionId, { kind: "interrupt" }).catch(() => {});
  };

  const decideSide = (permId: string, d: PermissionOption["id"]) => {
    if (side) window.agents.command(side.sideSessionId, { kind: "permission", id: permId, decision: d }).catch(() => {});
  };

  const allItems = sideSession?.items ?? [];
  const base = side ? (baselineCount.current[side.sideSessionId] ?? 0) : 0;
  const visibleItems = showEarlier || base === 0 ? allItems : allItems.slice(base);
  const answer = latestAnswer(visibleItems);

  const sendAnswerToMain = () => {
    if (!answer) return;
    zoo.setDraft(answer);
    setSentToDraft(true);
    setTimeout(() => setSentToDraft(false), 2500);
  };

  return (
    <>
      <button className={`conv-top-btn ${isOpen ? "on" : ""}`} disabled={opening}
        aria-pressed={isOpen}
        aria-label="Side chat"
        title="Ask a side question without disturbing this conversation"
        onClick={openPanel}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a8 8 0 0 1-11.7 7.1L4 20l1.1-4.8A8 8 0 1 1 21 12z" />
        </svg>
        <span className="conv-top-label">{opening ? "Opening…" : "Side chat"}</span>
      </button>

      {isOpen && side && (
        <aside className="conv-side-panel" role="dialog" aria-label="Side chat">
          <header className="conv-side-head">
            <div className="conv-side-title">
              <span className={`dot mini agent-${side.agent}`} aria-hidden="true" />
              <strong>Side chat</strong>
              <span className={`conv-mode-pill ${side.mode}`}>{MODE_BADGE[side.mode]}</span>
            </div>
            <div className="conv-side-head-actions">
              <button className="btn-small" onClick={keepSession} title="Keep this side chat as a normal session in the sidebar">
                Keep as its own session
              </button>
              <button className="icon-btn" onClick={closePanel} aria-label="Close side chat" title="Close side chat and end its session">×</button>
            </div>
          </header>

          {side.warning && (
            <div className="conv-side-warn" role="status">{side.warning}</div>
          )}

          <div className="conv-side-meta">
            <span>
              {side.method === "fork"
                ? `Copied from ${AGENT_LABEL[side.agent]}. The main conversation stays untouched.`
                : side.method === "handoff"
                  ? `Uses a summary of ${AGENT_LABEL[side.agent]}'s conversation.`
                  : "Fresh side chat in this folder."}
            </span>
            {base > 0 && (
              <button className="conv-link-btn" onClick={() => setShowEarlier((v) => !v)}>
                {showEarlier ? "Hide earlier history" : `Show earlier history (${base})`}
              </button>
            )}
          </div>

          <div className="conv-side-body" ref={scrollRef}>
            {visibleItems.length ? (
              <div className="conv-side-items">
                <Items items={visibleItems} onDecide={decideSide} />
              </div>
            ) : (
              <p className="muted small conv-side-empty">Ask a quick question about this conversation without interrupting it.</p>
            )}
          </div>

          {error && <p className="panel-error conv-side-err" role="alert">{error}</p>}

          {answer && (
            <div className="conv-side-answer-bar">
              <button className="btn-small primary" onClick={sendAnswerToMain}>
                {sentToDraft ? "Added to main chat draft" : "Send the answer to the main chat"}
              </button>
            </div>
          )}

          <div className="conv-side-input">
            <textarea rows={2} value={input} placeholder="Ask a side question…"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendQuestion(); }
                if (e.key === "Escape") {
                  if (sideSession?.running) stopSide();
                  else closePanel();
                }
              }} />
            {sideSession?.running
              ? <button className="send stop" onClick={stopSide}>Stop</button>
              : <button className="send" disabled={!input.trim()} onClick={sendQuestion}>Ask</button>}
          </div>
        </aside>
      )}
    </>
  );
}
