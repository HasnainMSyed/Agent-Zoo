import { useEffect, useRef, useState } from "react";
import type { PermissionOption } from "@shared/events";
import type { Item } from "../state";
import { DiffView, Icon, inputDiff } from "./ToolCard";

type PermissionItem = Extract<Item, { type: "permission" }>;

const RESOLVED: Record<string, string> = { allow: "Allowed once", allow_always: "Always allowed", deny: "Denied" };

/** `quiet`: another chat's question, which mustn't take the keyboard from what you're typing. */
export function ApprovalCard({ item, onDecide, quiet }: { item: PermissionItem; quiet?: boolean; onDecide: (d: PermissionOption["id"]) => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!item.decision && !quiet) first.current?.focus(); }, [item.decision, quiet]);

  if (item.decision) {
    return <div className={`approval-done ${item.decision === "deny" ? "denied" : ""}`}><Icon kind={item.tool} />{item.title}<span>{item.options.find((o) => o.id === item.decision && o.id.startsWith("choice:"))?.label ?? (item.decision.startsWith("choice:=") ? item.decision.slice(8) : item.question ? "Not answered" : RESOLVED[item.decision])}</span></div>;
  }
  const diff = item.diff ?? (item.tool === "edit" ? inputDiff(item.input) : null);
  const command = item.tool === "shell" ? String(item.input.command ?? "") : null;
  return (
    <div className="approval" role="alertdialog" aria-label={`Approve ${item.title}`}>
      <div className="approval-head"><Icon kind={item.tool} /><div><strong>{item.name} {item.question ? "asks" : "wants to run"}</strong><span>{item.title}</span></div></div>
      {command && <pre className="approval-cmd">$ {command}</pre>}
      {diff && <DiffView hunks={diff} />}
      {!command && !diff && !item.question && <pre className="approval-cmd">{JSON.stringify(item.input, null, 2)}</pre>}
      {item.reason && <p className="approval-reason">{item.reason}</p>}
      {item.open ? <Answers item={item} first={first} onDecide={onDecide} /> : <div className="approval-actions">
        {item.options.map((o, i) => (
          <button key={o.id} ref={i === 0 ? first : undefined} className={o.id === "deny" ? "btn-ghost" : i === 0 && !item.question ? "btn-primary" : "btn-secondary"} onClick={() => onDecide(o.id)}>{o.label}</button>
        ))}
      </div>}
    </div>
  );
}

/** A question with answers to pick from, or to put in your own words. */
function Answers({ item, first, onDecide }: { item: PermissionItem; first: React.RefObject<HTMLButtonElement | null>; onDecide: (d: PermissionOption["id"]) => void }) {
  const [picked, pick] = useState<string[]>([]), [words, setWords] = useState("");
  const several = item.open === "several", choices = item.options.filter((o) => o.id !== "deny"), skip = item.options.find((o) => o.id === "deny");
  const all = [...picked, words.trim()].filter(Boolean);
  return <form className="answers" onSubmit={(e) => { e.preventDefault(); if (all.length) onDecide(`choice:=${all.join(", ")}`); }}>
    {choices.map((o, i) => <button type="button" key={o.id} ref={i === 0 ? first : undefined} className="answer" aria-pressed={several ? picked.includes(o.label) : undefined}
      onClick={() => (several ? pick(picked.includes(o.label) ? picked.filter((x) => x !== o.label) : [...picked, o.label]) : onDecide(o.id))}><strong>{o.label}</strong>{o.about && <span>{o.about}</span>}</button>)}
    <div className="approval-actions">
      <input className="text-input" value={words} maxLength={2000} onChange={(e) => setWords(e.target.value)} placeholder={several ? "Something else as well" : "Or answer in your own words"} aria-label="Your own answer" />
      <button className={several ? "btn-primary" : "btn-secondary"} disabled={!all.length}>Answer</button>
      {skip && <button type="button" className="btn-ghost" onClick={() => onDecide("deny")}>{skip.label}</button>}
    </div>
  </form>;
}
