// Your profile picture: the first letters of your name, a mascot with any of its faces, or a picture.
import { useRef, useState } from "react";
import type { MascotPack } from "../mascots";
import { AVATAR_DEFAULT, type AvatarChoice } from "../settings";
import type { MascotState } from "../state";
import "../mascots/mascot.css";

export const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
const COLORS = ["#e07b55", "#e5566d", "#c65fd0", "#7a5cf0", "#3f7fe8", "#2aa6b8", "#2f9e63", "#e0a52f", "#5d6470"];
const FACES: [MascotState, string][] = [["idle", "Calm"], ["done", "Happy"], ["thinking", "Thinking"], ["waiting", "Wide-eyed"], ["error", "Upset"]];
const SIDE = 256;

/** Dark or light letters, whichever reads better on the colour. */
function lettersOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (r! * 299 + g! * 587 + b! * 114) / 1000 > 150 ? "#1d1a24" : "#ffffff";
}

export function Avatar({ choice, name, packs, big }: { choice: AvatarChoice; name: string; packs: MascotPack[]; big?: boolean }) {
  const pack = choice.kind === "mascot" ? packs.find((p) => p.id === choice.pack) ?? packs[0] : undefined;
  const place = { transform: `translate(${choice.x}%, ${choice.y}%) scale(${choice.zoom})` };
  return (
    <span className={`avatar ${big ? "big" : ""}`} aria-hidden="true" style={choice.color ? { background: choice.color, color: lettersOn(choice.color) } : undefined}>
      {choice.kind === "image" && choice.image ? <img className="avatar-art" src={choice.image} alt="" draggable={false} style={place} />
        : pack ? <span className="mascot avatar-art" data-state={choice.face} style={place} dangerouslySetInnerHTML={{ __html: pack.svg }} />
        : initials(name)}
    </span>
  );
}

/** Any picture the app can show, made small (it's kept with the settings). */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || SIDE, h = img.naturalHeight || SIDE, k = SIDE / Math.min(w, h);
    const c = document.createElement("canvas");
    c.width = c.height = SIDE;
    c.getContext("2d")!.drawImage(img, (SIDE - w * k) / 2, (SIDE - h * k) / 2, w * k, h * k);
    return c.toDataURL("image/webp", 0.88);
  } catch { throw new Error("That file isn't a picture this app can open. Try a PNG or JPG."); }
  finally { URL.revokeObjectURL(url); }
}

export function AvatarPicker({ choice, name, packs, onChange }: { choice: AvatarChoice; name: string; packs: MascotPack[]; onChange: (a: AvatarChoice) => void }) {
  const file = useRef<HTMLInputElement>(null), drag = useRef<{ x: number; y: number; from: AvatarChoice } | null>(null);
  const [error, setError] = useState("");
  const set = (patch: Partial<AvatarChoice>) => onChange({ ...choice, ...patch });
  const middle = { zoom: 1, x: 0, y: 0 };
  const art = choice.kind !== "letters", clamp = (n: number) => Math.max(-100, Math.min(100, Math.round(n)));
  return (
    <div className="avatar-picker">
      <div className={`avatar-stage ${art ? "movable" : ""}`} title={art ? "Drag to move it" : undefined}
        onPointerDown={(e) => { if (art) { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, from: choice }; } }}
        onPointerMove={(e) => { const d = drag.current; if (d) set({ x: clamp(d.from.x + (e.clientX - d.x) / 1.04), y: clamp(d.from.y + (e.clientY - d.y) / 1.04) }); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <Avatar choice={choice} name={name} packs={packs} big />
      </div>
      <div className="avatar-options">
        <div className="seg" role="radiogroup" aria-label="Profile picture">
          <button role="radio" aria-checked={choice.kind === "letters"} onClick={() => set({ kind: "letters" })}>Letters</button>
          <button role="radio" aria-checked={choice.kind === "mascot"} onClick={() => set({ kind: "mascot", pack: choice.pack || packs[0]?.id || "", ...middle })}>Mascot</button>
          <button role="radio" aria-checked={choice.kind === "image"} onClick={() => (choice.image ? set({ kind: "image", ...middle }) : file.current?.click())}>Your picture</button>
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setError("");
          try { const image = await shrink(f); set({ kind: "image", image, ...middle }); } catch (err) { setError((err as Error).message); }
        }} />
        {choice.kind === "mascot" && <>
          <div className="avatar-row" role="radiogroup" aria-label="Mascot">{packs.map((p) => (
            <button key={p.id} role="radio" aria-checked={choice.pack === p.id} title={p.name} aria-label={p.name} onClick={() => set({ pack: p.id })}><Avatar choice={{ ...AVATAR_DEFAULT, kind: "mascot", pack: p.id }} name={name} packs={packs} /></button>))}</div>
          <div className="avatar-row" role="radiogroup" aria-label="Face">{FACES.map(([f, label]) => (
            <button key={f} role="radio" aria-checked={choice.face === f} title={label} aria-label={label} onClick={() => set({ face: f })}><Avatar choice={{ ...AVATAR_DEFAULT, kind: "mascot", pack: choice.pack, face: f, zoom: 1.5, y: 4 }} name={name} packs={packs} /></button>))}</div>
        </>}
        {choice.kind === "image" && <button className="btn-small" onClick={() => file.current?.click()}>Choose another picture…</button>}
        {art && <label className="avatar-zoom">Zoom <input type="range" min={0.6} max={4} step={0.05} value={choice.zoom} onChange={(e) => set({ zoom: Number(e.target.value) })} />
          <button type="button" className="btn-small" onClick={() => set(middle)}>Centre</button><span className="muted tiny">Drag the picture to move it.</span></label>}
        {choice.kind !== "image" && <div className="avatar-row colors" role="radiogroup" aria-label="Background colour">
          <button role="radio" aria-checked={!choice.color} title="Follow the theme" aria-label="Follow the theme" onClick={() => set({ color: "" })}><span className="swatch auto" /></button>
          {COLORS.map((c) => <button key={c} role="radio" aria-checked={choice.color === c} title={c} aria-label={`Colour ${c}`} onClick={() => set({ color: c })}><span className="swatch" style={{ background: c }} /></button>)}
        </div>}
        {error && <p className="panel-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
