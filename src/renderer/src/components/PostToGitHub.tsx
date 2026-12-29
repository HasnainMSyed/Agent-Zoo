// The last step of a report or feedback: says it's public and under whose name, then posts it.
import { useEffect, useState } from "react";
import { errorText } from "../together/ui";
import { openInApp } from "./InAppPage";
import { REPO } from "./StarPrompt";

export function PostToGitHub({ title, body, disabled, note, onPosted, onDone, children }: {
  title: string; body: string; disabled?: boolean; note?: string; onPosted?: () => void; onDone: () => void; children?: React.ReactNode;
}) {
  const [user, setUser] = useState<string | null | undefined>(); // undefined: still looking, null: gh can't be used
  const [busy, setBusy] = useState(false), [posted, setPosted] = useState(""), [error, setError] = useState("");
  useEffect(() => { window.agents.github.user().then((u) => setUser(u ?? null), () => setUser(null)); }, []);
  const byHand = () => { openInApp("Post on GitHub", `${REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body.slice(0, 5000))}`); onPosted?.(); onDone(); };
  const post = async () => {
    if (!user) return byHand();
    setBusy(true); setError("");
    try { setPosted(await window.agents.github.report(title, body)); onPosted?.(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  if (posted) return <div className="feedback-actions"><span className="muted small" role="status">Posted. Thank you!</span>
    <button className="btn-small" onClick={() => { openInApp("Your post on GitHub", posted); onDone(); }}>See it</button><button className="btn-small primary" onClick={onDone}>Done</button></div>;
  return <>
    <p className="muted tiny">{note} {user ? `Posts publicly on GitHub as ${user}.` : user === null ? "Opens GitHub here in the app, filled in, for you to post. It's public." : "Posts publicly on GitHub."}</p>
    {error && <p className="panel-error" role="alert">{error} <button className="btn-small" onClick={byHand}>Post it by hand</button></p>}
    <div className="feedback-actions"><span className="grow" />{children}
      <button className="btn-small primary" disabled={disabled || busy || user === undefined} onClick={post}>{busy ? "Posting…" : user === null ? "Continue on GitHub" : "Post on GitHub"}</button></div>
  </>;
}
