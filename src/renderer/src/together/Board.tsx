// One board above the message box for everything that waits for you in this chat: what helpers want to do,
// new helpers, websites and letters. One at a time, with arrows (see shared/board.ts for the order).

import { useEffect, useState, type ReactNode } from "react";
import { inOrder, shownAt, type OnBoard } from "@shared/board";
import { ApprovalCard } from "../components/ApprovalCard";
import { BrowserAsk, useAgentBrowser } from "./AgentBrowser";
import { Approval, HelperProgress, useHelperRequests } from "./HelperRequests";
import { LetterReview, useLettersToReview } from "./MailReview";
import { useMemory } from "./useMemory";
import { Face } from "./MailCard";
import { usePeople, useZoo } from "./ui";
import "./board.css";

export function usePager(ids: string[]) {
  const [current, show] = useState<string>();
  const at = shownAt(ids, current), id = ids[at];
  useEffect(() => { show(id); }, [id]);
  return { at, go: (to: number) => show(ids[(to + ids.length) % ids.length]) };
}

export function Arrows({ at, count, go, urgent }: { at: number; count: number; go: (to: number) => void; urgent?: boolean }) {
  if (count < 2) return null;
  return <span className="board-arrows">
    {urgent && <span className="board-urgent">An agent is waiting</span>}
    <button type="button" className="icon-btn" aria-label="Previous" title="Previous" onClick={() => go(at - 1)}>‹</button>
    <span aria-live="polite">{at + 1} of {count}</span>
    <button type="button" className="icon-btn" aria-label="Next" title="Next" onClick={() => go(at + 1)}>›</button>
  </span>;
}

interface Card extends OnBoard { what: string; body: ReactNode }

export function Board() {
  const { active, sessions, select, label } = useZoo();
  const people = usePeople(), since = useMemory();
  const requests = useHelperRequests(), letters = useLettersToReview(), page = useAgentBrowser().question;
  const me = people.find((p) => p.sessionId === active?.info.id);
  const cards: Card[] = [];
  // What this chat's helpers want to do can be answered here, without visiting each of them.
  for (const p of people) {
    const s = p.sessionId ? sessions[p.sessionId] : undefined;
    if (!s || !me || p.parent !== me.handle || p.project !== me.project) continue;
    for (const i of s.items) if (i.type === "permission" && !i.decision) {
      const id = `ask:${s.info.id}:${i.id}`;
      cards.push({ id, level: 0, at: since(id), what: i.question ? "A helper has a question" : "A helper needs your OK", body: <div className="board-ask">
        <header><Face agent={p.agent} /><strong>@{p.handle}</strong><button className="helper-link" onClick={() => select(s.info.id)} title={label(s)}>Open its chat</button></header>
        <ApprovalCard item={i} quiet onDecide={(d) => window.agents.command(s.info.id, { kind: "permission", id: i.id, decision: d })} />
      </div> });
    }
  }
  if (page && page.sessionId === active?.info.id) cards.push({ id: `page:${page.id}`, level: 0, at: since(`page:${page.id}`), what: "A website", body: <BrowserAsk /> });
  for (const r of requests) if (r.phase === "approval") cards.push({ id: `helper:${r.id}`, level: 1, at: r.at ?? since(r.id), what: "A new helper", body: <Approval r={r} /> });
  for (const l of letters) cards.push({ id: `letter:${l.id}`, level: l.urgent ? 2 : 3, at: l.at, what: l.urgent ? "An urgent letter" : "A letter", body: <LetterReview l={l} /> });
  const all = inOrder(cards), { at, go } = usePager(all.map((c) => c.id));
  if (!active) return null;
  return <>
    {all.length > 0 && <section className="board" aria-label="Waiting for you">
      <div className="board-head"><strong>Waiting for you</strong><span className="muted">{all[at]!.what}</span>
        <Arrows at={at} count={all.length} go={go} urgent={all[0]!.level === 0 && all[at]!.level > 0} /></div>
      {/* The others stay in the page, so a reason you started typing is still there when you come back. */}
      {all.map((c, i) => <div key={c.id} hidden={i !== at}>{c.body}</div>)}
    </section>}
    <HelperProgress requests={requests} />
  </>;
}
