// The right panel's Team section: everyone working for this chat. Helpers are full agents with a
// chat of their own; subagents are the agent's own assistants, gone when their task is done.
import { useState, type ReactNode } from "react";
import type { Helper } from "@shared/helpers";
import type { Person } from "@shared/together";
import { Mascot } from "../components/Mascot";
import { Subagents, type SubagentView } from "../components/Subagents";
import { packFor, type MascotPack } from "../mascots";
import { useHelpers } from "./HelperRequests";
import { ReviewWork } from "./ReviewWork";
import { AGENT_LABEL, errorText, usePeople, useQueue, useZoo } from "./ui";

const STATUS: Record<string, string> = { running: "Working", waiting: "Needs your answer", terminal: "Open in Terminal", done: "Finished", partly: "Partly finished", failed: "Failed", "needs input": "Has a question", idle: "Idle" };

function Row({ h, p, queued, review, setReview }: { h: Helper; p?: Person; queued: boolean; review: boolean; setReview: (on: boolean) => void }) {
  const { select } = useZoo(), others = useHelpers().helpers;
  const [note, show] = useState("");
  const busy = queued || p?.status === "running" || p?.status === "waiting";
  const id = h.id, handle = p?.handle ?? h.handle;
  const now = queued ? "queued" : busy ? p!.status : h.outcome ?? p?.status ?? "";
  const fail = (e: unknown) => show(errorText(e));
  return <li className="helper-row">
    <div className="helper-top">
      <Mascot pack={packFor(h.agent)} state={busy ? p?.status === "waiting" ? "waiting" : "working" : h.outcome === "failed" ? "error" : h.outcome === "done" ? "done" : "idle"} size={30} />
      <div className="sa-text">
        <button className="helper-link" title={`Open @${handle}'s chat`} onClick={() => window.agents.zoo.call("helpers:open", { id }).then(select).catch(fail)}>@{handle}</button>
        <span>{AGENT_LABEL[h.agent]} · {queued ? "Waiting for its turn" : STATUS[now] ?? "Closed"}{h.merged || h.closed === "added" ? " · added" : ""}</span>
      </div>
      {busy && <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:stop", { id }).catch(fail)}>Stop</button>}
      {!busy && h.closed && <button className="icon-btn" aria-label={`Take @${handle} off the list`} title="Take it off the list. Its chat and its copy of the code stay." onClick={() => window.agents.zoo.call("helpers:clear", { ids: [id] }).catch(fail)}>×</button>}
      {!busy && !h.closed && <button className="icon-btn" aria-label={`Close @${handle}`} title="Close this card. Its chat and its copy of the code stay." onClick={() => window.agents.zoo.call("helpers:close", { id, closed: true }).catch(fail)}>×</button>}
    </div>
    <div className="helper-excerpt" title={h.task}>{h.reviews ? `Reviewing @${others.find(x => x.id === h.reviews)?.handle ?? "a helper"}'s changes` : h.review ? "Second opinion" : h.task}</div>
    {!busy && (h.branch || h.closed) && <div className="helper-actions">
      {h.branch && <button className="btn-small review-open" onClick={() => setReview(true)}>Review changes</button>}
      {h.closed && <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:close", { id, closed: false }).catch(fail)}>Bring back</button>}</div>}
    {note && <div className="helper-task" role="status">{note}</div>}
    {review && <ReviewWork h={h} handle={handle} busy={busy} onClose={() => setReview(false)} />}
  </li>;
}

export function TeamSection({ subs, pack, section }: { subs: SubagentView[]; pack?: MascotPack; section: (summary: string, body: ReactNode) => ReactNode }) {
  const { active } = useZoo(), { helpers } = useHelpers(), people = usePeople(), queue = useQueue();
  const me = people.find(x => x.sessionId === active?.info.id);
  const here = helpers.filter(h => me && !h.removed && h.project === me.project && (h.parentKey ? h.parentKey === me.key : h.from === me.handle)).map(h => {
    const p = people.find(x => x.project === h.project && (h.key ? h.key === x.key : h.handle === x.handle));
    return { h, p, queued: queue.some(q => q.sessionId === p?.sessionId) };
  });
  // A card stays while its review window is open, so "Undo" is still there right after adding the work.
  const [reviewing, setReviewing] = useState(""), [showClosed, setShowClosed] = useState(false);
  const open = here.filter(x => !x.h.closed || x.h.id === reviewing || x.queued || x.p?.status === "running" || x.p?.status === "waiting"), closed = here.filter(x => !open.includes(x) && !x.h.away);
  const row = (x: typeof here[number]) => <Row key={x.h.id} {...x} review={reviewing === x.h.id} setReview={on => setReviewing(on ? x.h.id : "")} />;
  if (!active || (!open.length && !closed.length && !subs.length)) return null;
  const working = here.filter(x => x.queued || x.p?.status === "running" || x.p?.status === "waiting").length + subs.filter(s => s.state !== "done" && s.state !== "error").length;
  return section(working ? `${working} working` : open.length + subs.length ? `${open.length + subs.length}` : "", <div className="team">
    {open.length > 0 && <div><p className="team-label"><strong>Helpers</strong> Other agents, each with its own chat</p>
      <ul className="helper-list">{open.map(row)}</ul></div>}
    {subs.length > 0 && <div><p className="team-label"><strong>Subagents</strong> {AGENT_LABEL[active.info.agent]}'s own assistants, inside this chat</p>
      <Subagents list={subs} pack={pack} /></div>}
    {closed.length > 0 && <div className="team-put-away">
      <button className="team-closed" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>{showClosed ? "Hide" : "Show"} {closed.length} closed {closed.length === 1 ? "helper" : "helpers"}</button>
      <button className="team-closed" title="Take them all off the list. Their chats and copies of the code stay." onClick={() => void window.agents.zoo.call("helpers:clear", { ids: closed.map(x => x.h.id) }).catch(() => {})}>Clear</button>
      {showClosed && <ul className="helper-list">{closed.map(row)}</ul>}</div>}
  </div>);
}
