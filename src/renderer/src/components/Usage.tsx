import { useEffect, useState } from "react";
import { resetLine } from "@shared/budget";
import type { UsageLimits } from "@shared/commands";

export const AGENT_NAMES = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" } as const;

export function timeAgo(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** Redraws once a minute, so "in 20 minutes" stays true. */
function useMinute() {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
}

/** How the session is paid for, without ever showing a key. */
export function billingLine(u?: UsageLimits): string | undefined {
  if (!u) return undefined;
  const parts: string[] = [];
  if (u.billing === "api_key") parts.push(`API key${u.keySource ? ` (${u.keySource})` : ""}, billed per token`);
  else if (u.billing === "subscription") parts.push(`${u.plan ?? "Subscription"}`);
  else if (u.plan) parts.push(u.plan);
  if (u.endpoint) parts.push(`via ${u.endpoint}`);
  return parts.join(" · ") || undefined;
}

export function LimitBars({ usage, compact }: { usage?: UsageLimits; compact?: boolean }) {
  useMinute();
  if (!usage?.windows.length) return null;
  return (
    <div className={`limits ${compact ? "compact" : ""}`}>
      {usage.windows.map((read) => {
        // A limit that has reset since it was read is empty again.
        const w = read.resetsAt && read.resetsAt * 1000 <= Date.now() ? { ...read, usedPct: 0 } : read;
        return (
        <div key={w.label} className="limit">
          <div className="limit-label"><span>{w.label}</span><span className="limit-pct">{w.usedPct}%</span></div>
          <div className="limit-track"><div className={`limit-fill ${w.usedPct >= 90 ? "high" : w.usedPct >= 70 ? "mid" : ""}`} style={{ width: `${Math.min(100, w.usedPct)}%` }} /></div>
          <div className="limit-reset">{resetLine(w)}</div>
        </div>
        );
      })}
    </div>
  );
}

/** A small ↻ button that re-reads plan limits; spins while it works. */
export function RefreshUsage({ agent, label }: { agent?: UsageLimits["agent"]; label?: string }) {
  const [busy, setBusy] = useState(false);
  const run = () => { if (busy) return; setBusy(true); window.agents.refreshUsage(agent).catch(() => {}).finally(() => setBusy(false)); };
  return (
    <button className={`refresh-usage ${busy ? "busy" : ""}`} onClick={run} disabled={busy} title={agent ? "Refresh this agent's usage" : "Refresh usage for all agents"}>
      <span className="ru-icon" aria-hidden="true">↻</span>{label ?? (busy ? "Refreshing…" : "Refresh")}
    </button>
  );
}

/** Paid by a plan rather than per token, so a dollar figure is only an estimate. */
export const onPlan = (u?: UsageLimits) => u?.billing === "subscription" || (u?.billing !== "api_key" && Boolean(u?.plan));

const HIDE_PRICE = "zoo.hideApiPrice";

/** What this chat would cost if you paid by use. Hide it with ×; a small link stays to bring it back. */
function ApiPrice({ agent, usd, plan }: { agent: UsageLimits["agent"]; usd: number; plan: boolean }) {
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_PRICE) === "1");
  const hide = (v: boolean) => { setHidden(v); localStorage.setItem(HIDE_PRICE, v ? "1" : "0"); };
  if (hidden) return <button className="price-show muted tiny" onClick={() => hide(false)}>Show API price</button>;
  // Claude and Grok report a price themselves; for the others it's worked out from the price list.
  const about = plan || agent === "codex" || agent === "gemini";
  return (
    <div className="session-cost">
      <span className="muted">{plan ? "API price" : "This chat"}</span>
      <strong>{about ? "about " : ""}{usd > 0 && usd < 0.01 ? "$0.01" : `$${usd.toFixed(2)}`}</strong>
      <button className="price-hide" onClick={() => hide(true)} aria-label="Hide the API price" title="Hide">×</button>
      {plan && <small className="muted">Covered by your plan. This is what the API would charge.</small>}
    </div>
  );
}

/** The right panel's usage section for one agent. */
export function UsageDetails({ agent, usage, sessionCost }: { agent: UsageLimits["agent"]; usage?: UsageLimits; sessionCost?: number }) {
  const billing = billingLine(usage);
  return (
    <div className="usage-details">
      {billing && <div className="billing">{billing}</div>}
      <LimitBars usage={usage} />
      {agent === "grok" && !usage?.windows.length && <p className="muted small">Reading Grok's plan limits from its /usage screen… If they don't appear, type /usage in the Terminal tab.</p>}
      {agent !== "grok" && !usage?.windows.length && <p className="muted small">Limits appear after the agent's first reply.</p>}
      {sessionCost !== undefined && <ApiPrice agent={agent} usd={sessionCost} plan={onPlan(usage)} />}
      <div className="usage-foot">
        {usage?.updatedAt ? <span className="muted tiny">Updated {timeAgo(usage.updatedAt)}</span> : <span />}
        <RefreshUsage agent={agent} />
      </div>
    </div>
  );
}
