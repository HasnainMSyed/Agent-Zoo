import { useEffect, useRef } from "react";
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
    return <div className={`approval-done ${item.decision === "deny" ? "denied" : ""}`}><Icon kind={item.tool} />{item.title}<span>{item.options.find((o) => o.id === item.decision && o.id.startsWith("choice:"))?.label ?? (item.question ? "Not answered" : RESOLVED[item.decision])}</span></div>;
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
      <div className="approval-actions">
        {item.options.map((o, i) => (
          <button key={o.id} ref={i === 0 ? first : undefined} className={o.id === "deny" ? "btn-ghost" : i === 0 && !item.question ? "btn-primary" : "btn-secondary"} onClick={() => onDecide(o.id)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}
