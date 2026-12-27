import { useRef } from "react";
import { agents, helperMode, usageWarning } from "@shared/helpers";
import { parseEnvelope } from "@shared/together";
import { AGENT_LABEL, useZoo } from "./ui";

export function SecondOpinion() {
  const { active, error, usage } = useZoo();
  const dialog = useRef<HTMLDialogElement>(null);
  if (!active || active.view !== "gui") return null;
  const question = active.items.findLast(i => i.type === "user" && !parseEnvelope(i.text));
  const answer = active.items.findLast(i => i.type === "assistant" && !i.streaming);
  const ready = question?.type === "user" && answer?.type === "assistant" && !active.running;
  return <>
    <button className="tool-btn" aria-label="Get a second opinion" title="Get a second opinion" onClick={() => dialog.current?.showModal()}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 4h14v10H8l-5 4zM20 8h1v13l-5-4h-5"/><path d="m7 9 2 2 4-4"/></svg>
    </button>
    <dialog className="helper-review" ref={dialog}>
      <strong>Get a second opinion</strong>
      <p>{ready ? "Share your request, the last answer and a summary of changes for a read-only review." : "Wait for an answer to your message first."}</p>
      {ready && active.info.agent !== "grok" && <p className="muted small">Grok is unavailable because it can’t guarantee a read-only review.</p>}
      {ready && agents.filter(a => a !== active.info.agent && helperMode(a, 0)).map(agent =>
        <button className="btn-small" key={agent} onClick={() => {
          dialog.current?.close();
          window.agents.zoo.call("helpers:review", { sessionId: active.info.id, agent, question: question.text, answer: answer.text }).catch(e => error(active.info.id, e));
        }}>{AGENT_LABEL[agent]} {usageWarning(usage, agent)}</button>)}
      <button className="btn-small" onClick={() => dialog.current?.close()}>Cancel</button>
    </dialog>
  </>;
}
