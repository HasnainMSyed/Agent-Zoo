// Settings → General → Remove Agent Zoo: one button that uninstalls it and deletes what it saved.

import { useEffect, useState } from "react";

type Info = Awaited<ReturnType<typeof window.agents.removalInfo>>;

export function RemoveCard() {
  const [info, setInfo] = useState<Info | null>(null);
  const [step, setStep] = useState<"" | "sure" | "busy" | "gone">("");
  const [error, setError] = useState("");
  useEffect(() => { window.agents.removalInfo().then(setInfo).catch(() => {}); }, []);
  const remove = () => {
    setStep("busy"); setError("");
    window.agents.removeApp().then(() => setStep("gone"), (e) => { setStep(""); setError(String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")); });
  };
  return (
    <section id="set-remove" className="set-card">
      <div className="set-card-head"><h2>Remove Agent Zoo</h2>{!step && <button className="btn-small" onClick={() => setStep("sure")}>Remove…</button>}</div>
      <span className="muted small">Uninstalls the app and deletes everything it saved. Your agents, their sign-ins and your conversations with them stay.</span>
      {step === "sure" && <>
        <div className="remove-list small">
          <strong>This deletes for good:</strong>
          <ul><li>{info?.kind === "mac" ? "The app (it goes to the Trash)" : "The app"}</li>{info?.data.map((p) => <li key={p}><code>{p}</code></li>)}</ul>
          <span className="muted">Those folders hold your Agent Zoo settings, session names, mail, tasks, schedules and mascots you made. Agents that are working now are stopped.{info?.kind === "deb" ? " Your computer asks for your password." : ""}</span>
        </div>
        <div className="update-actions"><button className="btn-small danger" onClick={remove}>Remove everything</button><button className="btn-small" onClick={() => setStep("")}>Keep it</button></div>
      </>}
      {step === "busy" && <span className="small" role="status">Removing…</span>}
      {step === "gone" && <span className="small" role="status">Removed. Agent Zoo closes now. Thanks for trying it!</span>}
      {error && <span className="small remove-error" role="alert">{error}</span>}
    </section>
  );
}
