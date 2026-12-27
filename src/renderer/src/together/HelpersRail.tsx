import { useState } from "react";
import type { Helper } from "@shared/helpers";
import type { Person } from "@shared/together";
import { useHelpers } from "./HelperRequests";
import { errorText, usePeople, useQueue, useZoo } from "./ui";

function Row({ h, p, queued }: { h: Helper; p?: Person; queued: boolean }) {
  const { select } = useZoo();
  const [note, show] = useState("");
  const [confirm, ask] = useState<"merge" | "remove">();
  const busy = queued || p?.status === "running" || p?.status === "waiting";
  const id = h.id;
  const fail = (e: unknown) => show(errorText(e));
  const copy = (action: "show" | "merge" | "remove") => {
    ask(undefined);
    window.agents.zoo.call("helpers:copy", { id, action }).then(show).catch(fail);
  };
  return <div className="helper-row">
    <div className="helper-actions">
      <button className="helper-link" title="Open helper" onClick={() => window.agents.zoo.call("helpers:open", { id }).then(select).catch(fail)}>@{p?.handle ?? h.handle}</button>
      <span className="muted">{busy ? queued ? "queued" : p?.status : h.outcome ?? p?.status ?? "unavailable"}</span>
      {busy && <button className="btn-small" onClick={() => window.agents.zoo.call("helpers:stop", { id }).catch(fail)}>Stop</button>}
    </div>
    <div className="helper-excerpt" title={h.task}>{h.review ? "Second opinion" : h.task}</div>
    {h.branch && <div className="helper-actions">
      <button className="btn-small" onClick={() => copy("show")}>Show changes</button>
      <button className="btn-small" disabled={busy} onClick={() => ask("merge")}>Merge into the project</button>
      <button className="btn-small" disabled={busy} onClick={() => ask("remove")}>Remove copy</button>
      {confirm && <><span>{confirm === "merge" ? "Merge commits into the current project branch?" : "Remove this copy and its merged branch?"}</span>
        <button className="btn-small" onClick={() => copy(confirm)}>Confirm</button><button className="btn-small" onClick={() => ask(undefined)}>Cancel</button></>}
    </div>}
    {note && <div className="helper-task" role="status">{note}</div>}
  </div>;
}

export function HelpersRail() {
  const { active } = useZoo(), { helpers } = useHelpers(), people = usePeople(), queue = useQueue();
  const p = people.find(x => x.sessionId === active?.info.id);
  const here = helpers.filter(h => p && !h.removed && h.project === p.project && (h.parentKey ? h.parentKey === p.key : h.from === p.handle));
  if (!here.length) return null;
  return <section className="helper-rail"><strong>Helpers</strong>
    {here.map(h => {
      const person = people.find(x => x.project === h.project && (h.key ? h.key === x.key : h.handle === x.handle));
      return <Row key={h.id} h={h} p={person} queued={queue.some(q => q.sessionId === person?.sessionId)} />;
    })}
  </section>;
}
