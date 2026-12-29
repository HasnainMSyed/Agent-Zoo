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

function Row({ h, p, queued }: { h: Helper; p?: Person; queued: boolean }) {
  const { select } = useZoo(), others = useHelpers().helpers;
  const [note, show] = useState(""), [review, setReview] = useState(false);
  const busy = queued || p?.status === "running" || p?.status === "waiting";
  const id = h.id, handle = p?.handle ?? h.handle;
  const now = queued ? "queued" : busy ? p!.status : h.outcome ?? p?.status ?? "";
  const fail = (e: unknown) => show(errorText(e));
  return <li className="helper-row">
    <div className="helper-top">
      <Mascot pack={packFor(h.agent)} state={busy ? p?.status === "waiting" ? "waiting" : "working" : h.outcome === "failed" ? "error" : h.outcome === "done" ? "done" : "idle"} size={30} />
      <div className="sa-text">
        <button className="helper-link" title={`Open @${handle}'s chat`} onClick={() => window.agents.zoo.call("helpers:open", { id }).then(select).catch(fail)}>@{handle}</button>
        <span>{AGENT_LABEL[h.agent]} · {queued ? "Waiting for its turn" : STATUS[now] ?? "Closed"}{h.merged ? " · added" : ""}</span>
      </div>
      {busy && <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:stop", { id }).catch(fail)}>Stop</button>}
    </div>
    <div className="helper-excerpt" title={h.task}>{h.reviews ? `Reviewing @${others.find(x => x.id === h.reviews)?.handle ?? "a helper"}'s changes` : h.review ? "Second opinion" : h.task}</div>
    {!busy && h.branch && <button className="btn-small review-open" onClick={() => setReview(true)}>Review changes</button>}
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
  if (!active || (!here.length && !subs.length)) return null;
  const working = here.filter(x => x.queued || x.p?.status === "running" || x.p?.status === "waiting").length + subs.filter(s => s.state !== "done" && s.state !== "error").length;
  return section(working ? `${working} working` : `${here.length + subs.length}`, <div className="team">
    {here.length > 0 && <div><p className="team-label"><strong>Helpers</strong> Other agents, each with its own chat</p>
      <ul className="helper-list">{here.map(x => <Row key={x.h.id} {...x} />)}</ul></div>}
    {subs.length > 0 && <div><p className="team-label"><strong>Subagents</strong> {AGENT_LABEL[active.info.agent]}'s own assistants, inside this chat</p>
      <Subagents list={subs} pack={pack} /></div>}
  </div>);
}
