// The Mailroom: every letter of this project, grouped into conversations. The user can read along,
// join a conversation, or write to any agent.

import { useEffect, useMemo, useState } from "react";
import type { Letter } from "@shared/mail";
import { Markdown } from "../components/Markdown";
import { errorText, usePeople, useZoo } from "./ui";
import { Face, KIND_LABEL } from "./MailCard";
import { useMail } from "./useMail";
import "./mail.css";

type Filter = "all" | "you" | "open";
const time = (t: number) => new Date(t).toLocaleString(undefined, new Date(t).toDateString() === new Date().toDateString() ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const STATE: Record<Letter["state"], string> = { review: "Waiting for your OK", waiting: "On its way", delivered: "Delivered", posted: "Posted here only", stopped: "Not delivered" };

/** One entry per letter: copies to a group are shown as one. */
function merged(list: Letter[]): (Letter & { copies: Letter[] })[] {
  const out: (Letter & { copies: Letter[] })[] = [];
  for (const l of list) {
    const same = l.batch ? out.find((x) => x.batch === l.batch) : undefined;
    if (same) same.copies.push(l); else out.push({ ...l, copies: [l] });
  }
  return out;
}

/** One line of a letter, without its formatting marks. */
const plain = (text: string) => text.replace(/\*\*|__|`+|^#+ /gm, "").replace(/\s+/g, " ");

export function MailPane({ visible }: { visible: boolean }) {
  const { active, select } = useZoo();
  const project = active ? active.info.project ?? active.info.cwd : "";
  const mail = useMail(project);
  const people = usePeople(project);
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => { setOpen(null); setWriting(false); }, [project]);
  useEffect(() => setArmed(false), [open]);

  const threads = useMemo(() => {
    const by = new Map<string, Letter[]>();
    for (const l of mail) by.set(l.thread, [...(by.get(l.thread) ?? []), l]);
    return [...by].map(([id, list]) => ({ id, list, last: list[list.length - 1]! })).sort((a, b) => b.last.at - a.last.at);
  }, [mail]);
  const withYou = (list: Letter[]) => list.some((l) => !l.from.agent || !l.to.agent);
  const unsettled = (list: Letter[]) => list.some((l) => l.state === "review" || l.state === "waiting" || (l.kind === "question" && !l.answered));
  const shown = threads.filter((t) => filter === "all" || (filter === "you" ? withYou(t.list) : unsettled(t.list)));
  const thread = threads.find((t) => t.id === open);
  const unread = thread?.list.some((l) => l.unread);
  useEffect(() => { if (visible && open && unread) window.agents.zoo.call("mail:read", { thread: open }).catch(() => {}); }, [visible, open, unread]);

  if (thread) {
    const list = merged(thread.list);
    // Writing into the conversation answers its latest letter to you, or else its latest letter.
    const re = [...thread.list].reverse().find((l) => !l.to.agent) ?? thread.last;
    const others = [...new Set(thread.list.flatMap((l) => [l.from, l.to]).filter((p) => p.agent).map((p) => people.find((x) => (p.key && x.key === p.key) || (p.sessionId && x.sessionId === p.sessionId))?.handle ?? p.handle))];
    return (
      <div className="mailroom">
        <div className="mail-bar">
          <button className="btn-small" onClick={() => setOpen(null)}>Back</button>
          <strong className="mail-title">{list[0]!.subject ?? `${list[0]!.from.handle} and ${list[0]!.group ?? list[0]!.to.handle}`}</strong>
          <button className="btn-ghost" onClick={() => { if (!armed) { setArmed(true); return; } window.agents.zoo.call("mail:delete", { thread: thread.id }).catch(() => {}); setOpen(null); }}>{armed ? "Delete for good" : "Delete"}</button>
        </div>
        <ol className="mail-thread">
          {list.map((l) => (
            <li key={l.id} className="mail-letter" data-agent={l.from.agent}>
              <header><Face agent={l.from.agent} size={22} />
                <div className="mail-who"><strong>{l.from.agent ? l.from.handle : "You"} → {l.group ?? (l.to.agent ? l.to.handle : "you")}</strong><small>{l.re && l.kind === "note" ? "Answer" : KIND_LABEL[l.kind]} · {time(l.at)}{l.fromChat ? " · taken from its chat" : ""}</small></div>
                {l.urgent && <span className="mail-tag urgent">Urgent</span>}
              </header>
              <Markdown text={l.body} />
              <footer>{l.copies.map((c) => <span key={c.id} className="mail-state" data-state={c.state} title={c.why}>{l.copies.length > 1 ? `${c.to.handle}: ` : ""}{STATE[c.state]}{c.why ? `: ${c.why}` : ""}</span>)}
                {l.kind === "question" && !l.answered && l.state === "delivered" && <span className="mail-state">Waiting for the answer</span>}</footer>
            </li>
          ))}
        </ol>
        <Write key={thread.id} project={project} to={re.from.agent ? others[others.indexOf(re.from.handle)] ?? others[0] : others[0]} choices={others} re={re.id} onSent={() => {}} />
      </div>
    );
  }

  return (
    <div className="mailroom">
      <div className="mail-bar">
        <div className="seg" role="radiogroup" aria-label="Show">
          {([["all", "All"], ["you", "With you"], ["open", "Not finished"]] as const).map(([id, label]) => <button key={id} role="radio" aria-checked={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
        </div>
        <span className="pane-spacer" />
        <button className="btn-small" onClick={() => setWriting(!writing)} aria-expanded={writing}>{writing ? "Close" : "Write a letter"}</button>
      </div>
      {writing && <Write project={project} choices={[...people.map((p) => p.handle), "@all", "@idle"]} onSent={(l) => { setWriting(false); setOpen(l.thread); }} />}
      {people.length > 0 && (
        <div className="mail-people" aria-label="Who is here">
          {people.filter((p) => p.status !== "asleep").map((p) => (
            <button key={p.key ?? p.sessionId} data-agent={p.agent} disabled={!p.sessionId || p.guest} onClick={() => p.sessionId && select(p.sessionId)} title={p.guest ? `${p.title} (in a terminal)` : p.title}>
              <Face agent={p.agent} size={20} />{p.handle}
            </button>
          ))}
        </div>
      )}
      {shown.length ? (
        <ul className="mail-list">
          {shown.map((t) => {
            const l = t.last, first = t.list[0]!;
            return (
              <li key={t.id}>
                <button className="mail-row" data-agent={l.from.agent} data-unread={t.list.some((x) => x.unread) || undefined} onClick={() => setOpen(t.id)}>
                  <Face agent={l.from.agent} />
                  <span className="mail-row-text">
                    <span className="mail-row-top"><strong>{first.subject ?? plain(first.body).slice(0, 60)}</strong><time>{time(l.at)}</time></span>
                    <span className="mail-row-sub">{l.from.agent ? l.from.handle : "You"} → {l.group ?? (l.to.agent ? l.to.handle : "you")}: {plain(l.body).slice(0, 90)}</span>
                  </span>
                  {t.list.some((x) => x.state === "review") ? <span className="mail-tag urgent">Needs your OK</span> : merged(t.list).length > 1 && <span className="mail-tag">{merged(t.list).length}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small pad">{mail.length ? "Nothing here with this filter." : "No letters yet. Open two agents in this folder and ask one to write to the other, or write to one yourself."}</p>
      )}
    </div>
  );
}

function Write({ project, to: first, choices, re, onSent }: { project: string; to?: string; choices: string[]; re?: string; onSent: (l: Letter) => void }) {
  const [to, setTo] = useState(first ?? choices[0] ?? "");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [ask, setAsk] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const [error, setError] = useState("");
  const send = () => {
    if (!body.trim() || !to) return;
    setError("");
    window.agents.zoo.call("mail:send", { project, to, subject: subject.trim() || undefined, body, re, kind: ask ? "question" : "note", urgent })
      .then((l) => { setBody(""); setSubject(""); setUrgent(false); if (l[0]) onSent(l[0]); }).catch((e) => setError(errorText(e)));
  };
  if (!choices.length) return <p className="muted small pad">Nobody to write to yet. Open an agent in this folder first.</p>;
  return (
    <form className="mail-write" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="mail-write-row">
        <label>To <select className="text-input" value={to} onChange={(e) => setTo(e.target.value)}>{[...new Set(choices)].map((c) => <option key={c} value={c}>{c === "@all" ? "Everyone awake" : c === "@idle" ? "Everyone who's free" : c}</option>)}</select></label>
        {!re && <input className="text-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject (optional)" aria-label="Subject" maxLength={120} />}
      </div>
      <textarea className="text-input" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={re ? "Write into this conversation" : "Your letter"} aria-label="Letter"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
      {error && <p className="mail-error" role="alert">{error}</p>}
      <div className="mail-write-row">
        <label className="mail-check"><input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} /> I want an answer</label>
        <label className="mail-check" title="Stops what the agent is doing so it reads this next"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Interrupt</label>
        <span className="pane-spacer" />
        <button className="btn-primary" disabled={!body.trim() || !to}>Send</button>
      </div>
    </form>
  );
}
