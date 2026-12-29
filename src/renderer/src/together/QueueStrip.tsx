// Above the message box: waiting messages (yours and other agents') plus saved messages from before a restart.

import { useEffect, useState } from "react";
import { parseEnvelope, type QueueItem } from "@shared/together";
import { WAITS_FOR_RESET } from "@shared/budget";
import { CREW_PAUSED } from "@shared/crews";
import { WAITING_FOR_SPOT } from "@shared/helpers";
import type { SavedQueueItem } from "@shared/conversation";
import { picturesNote } from "@shared/images";
import "@shared/conversation";
import { errorText, useQueue, useZoo } from "./ui";
import "./conversation.css";

const SOURCE_LABEL: Record<QueueItem["source"], string> = {
  user: "You",
  mail: "Mail",
  helper: "Helper",
  schedule: "Schedule",
  workflow: "Workflow",
  browser: "Browser",
};

function describeItem(item: QueueItem): { who: string; preview: string } {
  if (item.source === "user") return { who: "You", preview: [item.pictures && picturesNote(item.pictures), item.text].filter(Boolean).join(" · ") };
  const env = parseEnvelope(item.text);
  if (!env) return { who: SOURCE_LABEL[item.source], preview: item.text };
  const who = env.attrs.from ? `From @${env.attrs.from}`
    : env.kind === "schedule" ? `Schedule: ${env.attrs.name || "run"}`
    : env.kind === "workflow" ? `Workflow: ${env.attrs.step || env.attrs.workflow || "step"}`
    : SOURCE_LABEL[item.source];
  const preview = env.body.replace(/\s+/g, " ").trim();
  return { who, preview };
}

export function QueueStrip() {
  const zoo = useZoo();
  const sid = zoo.active?.info.id;
  const items = useQueue(sid);
  const [saved, setSaved] = useState<SavedQueueItem[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!sid) { setSaved([]); return; }
    const load = () => window.agents.zoo.call("conv:saved-queue", { sessionId: sid }).then(setSaved).catch(() => setSaved([]));
    load();
    return window.agents.zoo.on("conv:saved-queue", load);
  }, [sid, zoo.active?.nativeId]);

  if (!sid || (!items.length && !saved.length)) return null;

  const move = (id: string, to: number) => {
    window.agents.zoo.call("zoo:queue-edit", { id, to }).catch((err) => zoo.error(sid, errorText(err)));
  };
  const remove = (id: string) => {
    if (editingId === id) setEditingId(null);
    window.agents.zoo.call("zoo:queue-edit", { id, remove: true }).catch((err) => zoo.error(sid, errorText(err)));
  };
  const saveEdit = (id: string) => {
    const clean = draft.trim();
    setEditingId(null);
    if (!clean) { remove(id); return; }
    window.agents.zoo.call("zoo:queue-edit", { id, text: clean }).catch((err) => zoo.error(sid, errorText(err)));
  };
  const sendNow = async (id: string) => {
    setBusyId(id);
    try { await window.agents.zoo.call("conv:send-now", { sessionId: sid, id }); }
    catch (err) { zoo.error(sid, errorText(err)); setBusyId(null); }
    // It stays "finishing a step" until the message has gone and its row with it.
  };

  return (
    <div className="conv-queue-wrap">
      {saved.length > 0 && (
        <div className="conv-saved-banner" role="region" aria-label="Saved waiting messages">
          <div className="conv-saved-head">
            <span>{saved.length === 1 ? "1 message was waiting when Agent Zoo closed." : `${saved.length} messages were waiting when Agent Zoo closed.`}</span>
            <div className="conv-saved-actions">
              <button className="btn-small primary" onClick={() => window.agents.zoo.call("conv:restore-queue", { sessionId: sid }).catch((err) => zoo.error(sid, err))}>
                Put back in queue
              </button>
              <button className="btn-small" onClick={() => window.agents.zoo.call("conv:dismiss-queue", { sessionId: sid }).catch(() => {})}>
                Dismiss
              </button>
            </div>
          </div>
          <ul className="conv-saved-list">
            {saved.map((m) => (
              <li key={m.id}>
                <span className="conv-saved-text">{m.text}</span>
                <button className="conv-link-btn" onClick={() => window.agents.zoo.call("conv:restore-queue", { sessionId: sid, ids: [m.id] }).catch((err) => zoo.error(sid, err))}>Restore</button>
                <button className="conv-link-btn muted" onClick={() => window.agents.zoo.call("conv:dismiss-queue", { sessionId: sid, ids: [m.id] }).catch(() => {})} aria-label="Dismiss saved message">×</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {items.length > 0 && (
        <div className="conv-queue" role="region" aria-label="Queued messages">
          <div className="conv-queue-head">
            <strong>{items.length === 1 ? "1 message waiting" : `${items.length} messages waiting`}</strong>
            <span className="muted tiny">Sent in order as soon as the agent is free</span>
          </div>
          <ol className="conv-queue-list">
            {items.map((item, idx) => {
              const { who, preview } = describeItem(item);
              const editable = item.source === "user";
              const isEditing = editingId === item.id;
              return (
                <li key={item.id} className={`conv-queue-row ${item.held ? "is-held" : ""} ${editable ? "is-user" : "is-other"}`}>
                  <div className="conv-queue-main">
                    <div className="conv-queue-meta">
                      <span className={`conv-src ${item.source}`}>{who}</span>
                      {(item.source === "mail" || item.source === "helper") && <span className="muted tiny">From another agent</span>}
                      {item.held && <span className="conv-held" title={item.held}>{item.held.startsWith(WAITS_FOR_RESET) ? "" : "Held: "}{item.held}</span>}
                    </div>
                    {isEditing ? (
                      <div className="conv-queue-edit">
                        <textarea rows={2} value={draft} autoFocus onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(item.id); }
                            if (e.key === "Escape") { e.preventDefault(); setEditingId(null); }
                          }} />
                        <div className="conv-queue-edit-actions">
                          <button className="btn-small primary" onClick={() => saveEdit(item.id)}>Save</button>
                          <button className="btn-small" onClick={() => setEditingId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="conv-queue-text">{preview}</div>
                    )}
                  </div>
                  {!isEditing && (
                    <div className="conv-queue-controls">
                      {item.held && item.held !== WAITING_FOR_SPOT && item.held !== CREW_PAUSED ? <button className="btn-small" title="Deliver it now all the same"
                        onClick={() => window.agents.zoo.call("helpers:continue", { id: item.id }).catch((err) => zoo.error(sid, errorText(err)))}>Send anyway</button>
                      : <button className="btn-small" disabled={busyId === item.id || Boolean(item.held)}
                        title={item.held ? `Held: ${item.held}` : "Send this as soon as the step it's on is finished. An edit or command isn't cut off."}
                        onClick={() => sendNow(item.id)}>
                        {busyId === item.id ? "Finishing a step…" : "Send now"}
                      </button>}
                      {editable && (
                        <button className="icon-btn" title="Edit message" aria-label="Edit message"
                          onClick={() => { setEditingId(item.id); setDraft(item.text); }}>✎</button>
                      )}
                      <button className="icon-btn" disabled={idx === 0} title="Move up" aria-label="Move up" onClick={() => move(item.id, idx - 1)}>↑</button>
                      <button className="icon-btn" disabled={idx === items.length - 1} title="Move down" aria-label="Move down" onClick={() => move(item.id, idx + 1)}>↓</button>
                      <button className="icon-btn" title="Remove from queue" aria-label="Remove from queue" onClick={() => remove(item.id)}>×</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
