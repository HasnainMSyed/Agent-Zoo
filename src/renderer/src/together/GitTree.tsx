// The Git history as a tree: a line for every branch, and what each commit changed when you click it.
// Used by the History pane (everything) and by "Review changes" (just that helper's work).
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DiffHunk } from "@shared/events";
import type { ChangedFile, Commit, GitLog } from "@shared/git";
import { DiffView } from "../components/ToolCard";
import { layout, type GraphRow } from "../git-graph";
import { useHelpers } from "./HelperRequests";
import { errorText, usePeople, useZoo } from "./ui";
import "./git-tree.css";

const LANE = 14, ROW = 34, COLORS = ["var(--accent)", "#4e8cff", "#19a974", "#c65fd0", "#e0a52f", "#2aa6b8", "#e5566d", "#8b7bff"];
const color = (lane: number) => COLORS[lane % COLORS.length]!;
const x = (lane: number) => lane * LANE + LANE / 2 + 2;

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  if (m < 60 * 24 * 14) { const d = Math.round(m / 60 / 24); return d === 1 ? "yesterday" : `${d} days ago`; }
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function Lines({ row, width, merge }: { row: GraphRow; width: number; merge: boolean }) {
  const mid = ROW / 2, c = x(row.col);
  const bend = (from: number, to: number, top: number, bottom: number) => (from === to ? `M${from} ${top}V${bottom}` : `M${from} ${top}C${from} ${(top + bottom) / 2} ${to} ${(top + bottom) / 2} ${to} ${bottom}`);
  return <svg className="gt-lines" width={width * LANE + 4} height={ROW} aria-hidden="true">
    {row.past.map(([l, to]) => <path key={`p${l}`} d={bend(x(l), x(to), 0, ROW)} stroke={color(l)} />)}
    {row.up.map(l => <path key={`u${l}`} d={bend(x(l), c, 0, mid)} stroke={color(l)} />)}
    {row.down.map(l => <path key={`d${l}`} d={bend(c, x(l), mid, ROW)} stroke={color(l)} />)}
    <circle cx={c} cy={mid} r={merge ? 3.5 : 5} fill={merge ? "var(--canvas)" : color(row.col)} stroke={color(row.col)} />
  </svg>;
}

function FileChange({ sessionId, commit, file }: { sessionId: string; commit: string; file: ChangedFile }) {
  const [open, setOpen] = useState(false), [diff, setDiff] = useState<{ hunks: DiffHunk[]; cut: boolean }>(), [error, setError] = useState("");
  const toggle = () => {
    setOpen(!open);
    if (!diff) window.agents.zoo.call("git:diff", { sessionId, commit, path: file.path }).then(setDiff, e => setError(errorText(e)));
  };
  return <li>
    <button className="review-file" aria-expanded={open} onClick={toggle}>
      <span className={`chev-small ${open ? "open" : ""}`} aria-hidden="true">›</span><span className="rf-path">{file.path}</span>
      {file.binary ? <span className="muted">not text</span> : <span className="rf-count"><span className="plus">+{file.added}</span> <span className="minus">−{file.removed}</span></span>}
    </button>
    {open && (error ? <p className="muted small">{error}</p> : !diff ? <p className="muted small">Loading…</p>
      : diff.hunks.length ? <div className="review-diff"><DiffView hunks={diff.hunks} />{diff.cut && <p className="muted small">The rest is too long to show here.</p>}</div>
      : <p className="muted small">Nothing to show line by line.</p>)}
  </li>;
}

function Details({ sessionId, c }: { sessionId: string; c: Commit }) {
  const [files, setFiles] = useState<ChangedFile[]>(), [error, setError] = useState("");
  useEffect(() => { window.agents.zoo.call("git:files", { sessionId, commit: c.id }).then(setFiles, e => setError(errorText(e))); }, [sessionId, c.id]);
  return <div className="gt-details review-files">
    <p className="muted small"><code>{c.id.slice(0, 8)}</code> by {c.author}, {new Date(c.at).toLocaleString()}{c.parents.length > 1 ? ". Brings two branches together" : ""}
      <button className="btn-small" onClick={() => navigator.clipboard.writeText(c.id).catch(() => {})}>Copy its id</button></p>
    {error ? <p className="muted small">{error}</p> : !files ? <p className="muted small">Loading…</p>
      : files.length ? <ul>{files.slice(0, 300).map(f => <FileChange key={f.path} sessionId={sessionId} commit={c.id} file={f} />)}</ul> : <p className="muted small">No file changes.</p>}
    {files && files.length > 300 && <p className="muted small">And {files.length - 300} more files.</p>}
  </div>;
}

/** `helper`: only that helper's work and what the project did meanwhile. */
export function GitTree({ sessionId, helper, refresh, find = "" }: { sessionId: string; helper?: string; refresh?: unknown; find?: string }) {
  const { helpers } = useHelpers(), people = usePeople();
  const [log, setLog] = useState<GitLog>(), [error, setError] = useState(""), [open, setOpen] = useState(""), [limit, setLimit] = useState(200);
  const load = useCallback(() => window.agents.zoo.call("git:log", { sessionId, helper, limit }).then(l => {
    setError("");
    setLog(old => (old && JSON.stringify(old) === JSON.stringify(l) ? old : l)); // the same history keeps the page still
  }, e => setError(errorText(e))), [sessionId, helper, limit]);
  useEffect(() => { setLog(undefined); setOpen(""); }, [sessionId, helper]);
  // Agents commit while they work, so look again every few seconds while this is on screen.
  useEffect(() => { void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 5000); return () => clearInterval(t); }, [load, refresh]);
  const { rows, width } = useMemo(() => layout(log?.commits ?? []), [log]);
  const owner = (branch: string) => {
    const h = helpers.find(h => h.branch === branch);
    return h && { agent: h.agent, handle: people.find(p => h.key && p.project === h.project && p.key === h.key)?.handle ?? h.handle };
  };
  if (error) return <p className="muted small pad">{/isn't inside a git repository/.test(error) ? "This folder doesn't use Git, so there's no history to show. Ask an agent to set it up if you'd like one." : error}</p>;
  if (!log) return <p className="muted small pad">Reading the history…</p>;
  if (!log.commits.length) return <p className="muted small pad">No commits yet.</p>;
  const q = find.trim().toLowerCase();
  const hit = (c: Commit) => !q || `${c.subject} ${c.author} ${c.id} ${c.refs.map(r => `${r.name} ${owner(r.name)?.handle ?? ""}`).join(" ")}`.toLowerCase().includes(q);
  return <div className="git-tree">
    {log.dirty > 0 && !q && <div className="gt-dirty"><span aria-hidden="true">○</span> {log.dirty} {log.dirty === 1 ? "file" : "files"} changed in {helper ? "your project" : "this folder"}, not committed yet</div>}
    <ol>{log.commits.map((c, i) => hit(c) && <li key={c.id} className={c.id === log.head ? "now" : ""}>
      <button className="gt-row" style={{ minHeight: ROW }} aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? "" : c.id)}>
        {!q && <Lines row={rows[i]!} width={Math.min(width, 14)} merge={c.parents.length > 1} />}
        <span className="gt-text"><span className="gt-subject">{c.refs.map(r => { const o = r.kind === "remote" ? undefined : owner(r.name); return (
          <span key={r.kind + r.name} className={`gt-ref ${r.kind}`} style={o && { "--ref": `var(--agent-${o.agent})` } as React.CSSProperties} title={r.name}>{o ? `@${o.handle}` : r.name}</span>); })}{c.subject}</span></span>
        <span className="gt-when muted tiny" title={new Date(c.at).toLocaleString()}>{ago(c.at)}</span>
      </button>
      {open === c.id && <div className="gt-open">
        {!q && <svg className="gt-lines" width={Math.min(width, 14) * LANE + 4} aria-hidden="true">{rows[i]!.below.map(l => <line key={l} x1={x(l)} x2={x(l)} y1="0" y2="100%" stroke={color(l)} />)}</svg>}
        <Details sessionId={sessionId} c={c} /></div>}
    </li>)}</ol>
    {q && !log.commits.some(hit) && <p className="muted small pad">Nothing found in the {log.commits.length} newest commits.</p>}
    {log.more && <button className="btn-small gt-more" onClick={() => setLimit(limit + 300)}>Show older commits</button>}
  </div>;
}

/** The side pane: the whole project's history. */
export function HistoryPane({ visible }: { visible: boolean }) {
  const { active } = useZoo(), [find, setFind] = useState("");
  if (!active || active.info.cloud) return <p className="muted small pad">Open a session to see its project's history.</p>;
  return <>
    <input className="text-input" type="search" value={find} onChange={e => setFind(e.target.value)} placeholder="Search commits, branches and people" aria-label="Search the history" />
    {visible && <GitTree sessionId={active.info.id} refresh={active.running} find={find} />}
  </>;
}
