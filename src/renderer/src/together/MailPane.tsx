// The Mailroom: this project's crews. Each has one group chat for what everyone in it reads, with the
// letters between two agents under it. The user can read along, join in, or write to any agent.

import { useEffect, useMemo, useRef, useState } from "react";
import { crewKey, crewOf } from "@shared/crews";
import type { Letter } from "@shared/mail";
import type { Person } from "@shared/together";
import { Markdown } from "../components/Markdown";
import { crewStyle } from "./crewColor";
import { errorText, usePeople, useZoo } from "./ui";
import { Face, KIND_LABEL } from "./MailCard";
import { useCrews, useMail } from "./useMail";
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

interface Thread { id: string; list: Letter[]; last: Letter }
interface Crew { lead: string; members: Person[]; chat: Letter[]; threads: Thread[]; at: number }
/** The group chat's id among the open conversations. */
const chatOf = (lead: string) => `crew:${lead}`;
const failed = (e: unknown) => console.error(errorText(e));

export function MailPane({ visible }: { visible: boolean }) {
  const { active, select } = useZoo();
  const project = active ? active.info.project ?? active.info.cwd : "";
  const mail = useMail(project);
  const people = usePeople(project);
  const crewState = useCrews();
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => { setOpen(null); setWriting(false); }, [project]);
  useEffect(() => setArmed(false), [open]);

  const crews = useMemo(() => {
    const leadOf = (p: Person) => crewOf(people, crewState.moved, p);
    const by = new Map<string, Crew>();
    const crew = (lead: string) => by.get(lead) ?? by.set(lead, { lead, members: [], chat: [], threads: [], at: 0 }).get(lead)!;
    for (const p of people) crew(leadOf(p)).members.push(p);
    const threads = new Map<string, Letter[]>();
    for (const l of mail) threads.set(l.thread, [...(threads.get(l.thread) ?? []), l]);
    for (const [id, list] of threads) {
      const first = list[0]!, last = list[list.length - 1]!;
      const name = first.crew ?? (first.from.agent ? first.from.handle : first.to.handle), who = people.find((p) => p.handle === name);
      const c = crew(who ? leadOf(who) : name);
      if (first.group || first.kind === "status") c.chat.push(...list); else c.threads.push({ id, list, last });
      c.at = Math.max(c.at, last.at);
    }
    for (const c of by.values()) {
      c.chat.sort((a, b) => a.at - b.at);
      c.threads.sort((a, b) => b.last.at - a.last.at);
      c.members.sort((a, b) => Number(b.handle === c.lead) - Number(a.handle === c.lead));
    }
    // Someone on their own with no letters isn't a crew yet, and a crew that's all asleep is history.
    const awake = (c: Crew) => c.members.some((p) => p.status !== "asleep");
    return [...by.values()].filter((c) => c.at || (c.members.length > 1 && awake(c))).sort((a, b) => Number(awake(b)) - Number(awake(a)) || b.at - a.at);
  }, [mail, people, crewState.moved]);
  const withYou = (list: Letter[]) => list.some((l) => !l.from.agent || !l.to.agent);
  const unsettled = (list: Letter[]) => list.some((l) => l.state === "review" || l.state === "waiting" || (l.kind === "question" && !l.answered));
  const passes = (list: Letter[]) => filter === "all" || (filter === "you" ? withYou(list) : unsettled(list));
  const chat = crews.find((c) => chatOf(c.lead) === open);
  const thread: Thread | undefined = chat ? { id: open!, list: chat.chat, last: chat.chat[chat.chat.length - 1]! } : crews.flatMap((c) => c.threads).find((t) => t.id === open);
  const unread = thread?.list.some((l) => l.unread);
  useEffect(() => { if (visible && unread) for (const id of new Set(thread!.list.filter((l) => l.unread).map((l) => l.thread))) window.agents.zoo.call("mail:read", { thread: id }).catch(() => {}); }, [visible, open, unread]);

  if (chat) return <CrewChat key={chat.lead} crew={chat} project={project} people={people} leads={crews} always={crewState.always.includes(crewKey(project, chat.lead))} paused={crewState.paused.find((p) => p.project === project && p.crew === chat.lead)} onBack={() => setOpen(null)} />;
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
        <Letters list={list} />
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
      {crews.map((c) => {
        const threads = c.threads.filter((t) => passes(t.list)), chatShown = passes(c.chat) && (c.chat.length > 0 || filter === "all"), paused = crewState.paused.find((p) => p.project === project && p.crew === c.lead);
        if (!threads.length && !chatShown && !paused) return null;
        const last = c.chat[c.chat.length - 1], lead = c.members.find((p) => p.handle === c.lead);
        return (
          <section key={c.lead} className="mail-crew" style={crewStyle(project, c.lead)} aria-label={`${c.lead}'s crew`}>
            <header><strong>{c.lead}'s crew</strong>{lead && <small title={lead.title}>{lead.title}</small>}</header>
            {c.members.length > 0 && <div className="mail-people">{c.members.map((p) => <Chip key={p.key ?? p.sessionId ?? p.handle} p={p} onClick={() => p.sessionId && select(p.sessionId)} />)}</div>}
            {paused && <Paused {...paused} />}
            <ul className="mail-list">
              {chatShown && (
                <li><button className="mail-row mail-row-chat" data-unread={c.chat.some((x) => x.unread) || undefined} onClick={() => setOpen(chatOf(c.lead))}>
                  <span className="mail-faces" aria-hidden="true">{c.members.slice(0, 3).map((p) => <Face key={p.handle} agent={p.agent} size={20} />)}</span>
                  <span className="mail-row-text">
                    <span className="mail-row-top"><strong>Group chat</strong>{last && <time>{time(last.at)}</time>}</span>
                    <span className="mail-row-sub">{last ? `${last.from.agent ? last.from.handle : "You"}: ${plain(last.subject ?? last.body).slice(0, 90)}` : "What one agent writes to the whole crew shows up here."}</span>
                  </span>
                  {c.chat.some((x) => x.state === "review") ? <span className="mail-tag urgent">Needs your OK</span> : c.chat.length > 0 && <span className="mail-tag">{merged(c.chat).length}</span>}
                </button></li>
              )}
              {threads.map((t) => <Row key={t.id} t={t} onOpen={() => setOpen(t.id)} />)}
            </ul>
          </section>
        );
      })}
      {!crews.some((c) => (passes(c.chat) && c.chat.length) || c.threads.some((t) => passes(t.list))) && (
        <p className="muted small pad">{mail.length ? "Nothing here with this filter." : "No letters yet. An agent and the helpers it starts form a crew, and write to each other here. You can write to any agent yourself."}</p>
      )}
    </div>
  );
}

function Row({ t, onOpen }: { t: Thread; onOpen: () => void }) {
  const l = t.last, first = t.list[0]!, count = merged(t.list).length;
  return (
    <li>
      <button className="mail-row" data-agent={l.from.agent} data-unread={t.list.some((x) => x.unread) || undefined} onClick={onOpen}>
        <Face agent={l.from.agent} />
        <span className="mail-row-text">
          <span className="mail-row-top"><strong>{first.subject ?? plain(first.body).slice(0, 60)}</strong><time>{time(l.at)}</time></span>
          <span className="mail-row-sub">{l.from.agent ? l.from.handle : "You"} → {l.to.agent ? l.to.handle : "you"}: {plain(l.body).slice(0, 90)}</span>
        </span>
        {t.list.some((x) => x.state === "review") ? <span className="mail-tag urgent">Needs your OK</span> : count > 1 && <span className="mail-tag">{count}</span>}
      </button>
    </li>
  );
}

function Chip({ p, onClick, onRemove }: { p: Person; onClick: () => void; onRemove?: () => void }) {
  return (
    <span className="mail-chip" data-agent={p.agent} data-asleep={p.status === "asleep" || undefined}>
      <button disabled={!p.sessionId || p.guest} onClick={onClick} title={p.guest ? `${p.title} (in a terminal)` : p.status === "asleep" ? `${p.title} (asleep)` : p.title}><Face agent={p.agent} size={20} />{p.handle}</button>
      {onRemove && <button className="mail-chip-x" onClick={onRemove} title={`Take ${p.handle} out of this crew`} aria-label={`Take ${p.handle} out of this crew`}>×</button>}
    </span>
  );
}

function Paused({ project, crew, count, waiting }: { project: string; crew: string; count: number; waiting: number }) {
  const go = (always?: boolean) => window.agents.zoo.call("crews:resume", { project, crew, always }).catch(failed);
  return (
    <div className="mail-paused" role="status">
      <p><strong>{crew}'s crew has paused.</strong> They wrote {count} letters without you, and {waiting === 1 ? "1 letter is" : `${waiting} letters are`} waiting.</p>
      <div className="mail-actions"><button className="btn-small primary" onClick={() => go()}>Keep going</button><button className="btn-small" onClick={() => go(true)}>Don't pause this crew again</button></div>
    </div>
  );
}

function Letters({ list }: { list: (Letter & { copies: Letter[] })[] }) {
  return (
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
  );
}

/** Everything written to the whole crew, the answers to it, and who's in it. */
function CrewChat({ crew, project, people, leads, always, paused, onBack }: { crew: Crew; project: string; people: Person[]; leads: Crew[]; always: boolean; paused?: { project: string; crew: string; count: number; waiting: number }; onBack: () => void }) {
  const { select } = useZoo();
  const [armed, setArmed] = useState(false), [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [crew.chat.length]);
  const move = (handle: string, to?: string) => { setError(""); window.agents.zoo.call("crews:move", { project, handle, crew: to }).catch((e) => setError(errorText(e))); };
  const others = people.filter((p) => p.status !== "asleep" && !crew.members.some((m) => m.handle === p.handle));
  const helpersOf = (p: Person) => (leads.find((c) => c.lead === p.handle)?.members.length ?? 1) - 1;
  return (
    <div className="mailroom">
      <div className="mail-bar">
        <button className="btn-small" onClick={onBack}>Back</button>
        <strong className="mail-title">{crew.lead}'s crew</strong>
        {crew.chat.length > 0 && <button className="btn-ghost" onClick={() => { if (!armed) { setArmed(true); return; } for (const thread of new Set(crew.chat.map((l) => l.thread))) window.agents.zoo.call("mail:delete", { thread }).catch(failed); setArmed(false); }}>{armed ? "Delete these letters for good" : "Delete"}</button>}
      </div>
      <div className="mail-people">
        {crew.members.map((p) => <Chip key={p.key ?? p.sessionId ?? p.handle} p={p} onClick={() => p.sessionId && select(p.sessionId)} onRemove={p.handle === crew.lead ? undefined : () => move(p.handle)} />)}
        {others.length > 0 && (
          <select className="mail-add" aria-label="Add an agent to this crew" value="" onChange={(e) => e.target.value && move(e.target.value, crew.lead)}>
            <option value="">+ Add an agent</option>
            {others.map((p) => <option key={p.handle} value={p.handle}>{p.handle}{helpersOf(p) > 0 ? ` and its ${helpersOf(p) === 1 ? "helper" : `${helpersOf(p)} helpers`}` : ""}</option>)}
          </select>
        )}
      </div>
      {error && <p className="mail-error pad" role="alert">{error}</p>}
      {paused && <Paused {...paused} />}
      {always && <p className="mail-always">This crew never pauses. <button className="conv-link-btn" onClick={() => window.agents.zoo.call("crews:resume", { project, crew: crew.lead, always: false }).catch(failed)}>Pause it again after many letters</button></p>}
      {crew.chat.length ? <Letters list={merged(crew.chat)} /> : <p className="muted small pad mail-empty">Nothing written to the whole crew yet.</p>}
      <div ref={end} />
      {crew.members.length > 0 && <Write project={project} crew={crew.lead} to="@all" choices={["@all", ...crew.members.map((p) => p.handle)]} onSent={() => {}} />}
    </div>
  );
}

function Write({ project, crew, to: first, choices, re, onSent }: { project: string; crew?: string; to?: string; choices: string[]; re?: string; onSent: (l: Letter) => void }) {
  const [to, setTo] = useState(first ?? choices[0] ?? "");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [ask, setAsk] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const [error, setError] = useState("");
  const send = () => {
    if (!body.trim() || !to) return;
    setError("");
    window.agents.zoo.call("mail:send", { project, to, subject: subject.trim() || undefined, body, re, crew: to.startsWith("@") ? crew : undefined, kind: ask ? "question" : "note", urgent })
      .then((l) => { setBody(""); setSubject(""); setUrgent(false); if (l[0]) onSent(l[0]); }).catch((e) => setError(errorText(e)));
  };
  if (!choices.length) return <p className="muted small pad">Nobody to write to yet. Open an agent in this folder first.</p>;
  return (
    <form className="mail-write" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="mail-write-row">
        <label>To <select className="text-input" value={to} onChange={(e) => setTo(e.target.value)}>{[...new Set(choices)].map((c) => <option key={c} value={c}>{c === "@all" ? (crew ? "The whole crew" : "Everyone awake") : c === "@idle" ? "Everyone who's free" : c}</option>)}</select></label>
        {!re && <input className="text-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject (optional)" aria-label="Subject" maxLength={120} />}
      </div>
      <textarea className="text-input" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={re ? "Write into this conversation" : "Your letter"} aria-label="Letter"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
      {error && <p className="mail-error" role="alert">{error}</p>}
      <div className="mail-write-row">
        <label className="mail-check"><input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} /> I want an answer</label>
        <label className="mail-check" title="The agent finishes the step it's on, then reads this before anything else"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Read it next</label>
        <span className="pane-spacer" />
        <button className="btn-primary" disabled={!body.trim() || !to}>Send</button>
      </div>
    </form>
  );
}
