import { useRef, useState } from "react";

/** The box that replaces a session's name while you type a new one. Enter or clicking away saves, Esc doesn't. */
export function RenameInput({ value, onDone }: { value: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(value);
  // Saving takes the box away, which can count as clicking away too.
  const over = useRef(false);
  const finish = (name: string | null) => { if (!over.current) { over.current = true; onDone(name); } };
  const save = () => finish(text === value ? null : text);
  return (
    <input className="rename-input" autoFocus value={text} maxLength={80} aria-label="Session name" placeholder="Automatic name"
      onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
        else if (e.key === "Escape") finish(null);
      }} />
  );
}
