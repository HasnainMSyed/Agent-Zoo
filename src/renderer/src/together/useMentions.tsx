import type { KeyboardEvent } from "react";
import { startMode } from "../settings";
import { agents, helperMode, rank } from "@shared/helpers";
import { AGENT_LABEL, usePeople, useZoo } from "./ui";

export function useMentions(text: string, choose: (value: string) => void, highlight: number, move: (i: number) => void, dismiss: () => void, dismissed: boolean) {
  const { active, error, prefs } = useZoo();
  const people = usePeople(active?.info.project);
  // A helper may never do more than the session that sends it.
  const limit = (a: typeof agents[number]) => {
    if (!active) return "";
    const mode = helperMode(a, rank(active.info.agent, active.permissionMode));
    return !mode ? " (can't work read only)" : mode === "plan" ? " (can only read, because of this chat's permissions)" : "";
  };
  const choices = [...agents.map(a => ({ name: a as string, label: "New " + AGENT_LABEL[a] + " helper" + limit(a) })),
    ...people.filter(p => !p.guest && p.sessionId !== active?.info.id && !agents.some(a => a === p.handle)).map(p => ({ name: p.handle, label: p.title }))];
  const query = !dismissed && /^@([a-z0-9-]*)$/i.exec(text);
  const matches = query ? choices.filter(c => c.name.startsWith(query[1]!.toLowerCase())) : [];
  const pick = (name: string) => choose("@" + name + " ");
  return {
    submit(value: string) {
      const m = /^@([a-z][a-z0-9-]*)\s+([\s\S]+)$/i.exec(value);
      if (!m || !active) return false;
      const handle = m[1]!.toLowerCase(), sessionId = active.info.id;
      if (!choices.some(c => c.name === handle) && !/^(codex|gemini|claude|grok)-\d+$/.test(handle)) return false;
      window.agents.zoo.call("helpers:mention", { sessionId, handle, text: m[2]!, preferred: agents.some(a => a === handle) ? startMode(prefs, handle as typeof agents[number]) : undefined }).catch(e => error(sessionId, e));
      return true;
    },
    key(e: KeyboardEvent) {
      if (!matches.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") move((highlight + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
      else if (e.key === "Tab" || e.key === "Enter" && !e.shiftKey) pick((matches[highlight] ?? matches[0]!).name);
      else if (e.key === "Escape") dismiss();
      else return false;
      e.preventDefault();
      return true;
    },
    menu: matches.length > 0 && <div className="slash-menu" role="listbox" aria-label="Helpers and sessions">
      {matches.map((c, i) => <button key={c.name} role="option" aria-selected={i === highlight} className="slash-row"
        ref={el => { if (i === highlight) el?.scrollIntoView({ block: "nearest" }); }} onMouseEnter={() => move(i)}
        onMouseDown={e => e.preventDefault()} onClick={() => pick(c.name)}>
        <span className="slash-name">@{c.name}</span><span className="slash-desc">{c.label}</span>
      </button>)}
    </div>,
  };
}
