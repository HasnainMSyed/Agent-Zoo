// Chat card for envelopes delivered by scheduled runs and workflow steps.

import { useState } from "react";
import type { Envelope } from "@shared/together";
import { Markdown } from "../components/Markdown";
import "./automation.css";

export function AutomationCard({ env }: { env: Envelope }) {
  const [showFull, setShowFull] = useState(false);
  const isWorkflow = env.kind === "workflow";
  const isLong = env.body.length > 900;
  const shown = !isLong || showFull ? env.body : `${env.body.slice(0, 820)}\n\n…`;

  return (
    <div className="zoo-envelope auto-card" data-kind={env.kind}>
      <div className="auto-card-head">
        <span className={`auto-card-badge ${env.kind}`}>{isWorkflow ? "Workflow" : "Scheduled"}</span>
        <strong>
          {isWorkflow
            ? `${env.attrs.workflow || "Workflow"} · ${env.attrs.step || "Step"}`
            : env.attrs.name || "Scheduled run"}
        </strong>
        {env.attrs.proposedBy && <span className="muted tiny">Proposed by @{env.attrs.proposedBy}</span>}
        {isLong && (
          <button className="btn-small auto-card-toggle" onClick={() => setShowFull((v) => !v)}>
            {showFull ? "Show less" : "Show full prompt"}
          </button>
        )}
      </div>
      <div className="auto-card-body">
        <Markdown text={shown} />
      </div>
    </div>
  );
}
