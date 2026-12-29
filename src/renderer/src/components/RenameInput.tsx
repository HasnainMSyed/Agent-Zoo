import { useState } from "react";

/** The box that replaces a session's name while you type a new one. Enter or clicking away saves, Esc doesn't. */
export function RenameInput({ value, onDone }: { value: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(value);
  return (
    <input className="rename-input" autoFocus value={text} maxLength={80} aria-label="Session name" placeholder="Automatic name"
      onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)}
      onBlur={() => onDone(text === value ? null : text)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
        else if (e.key === "Escape") onDone(null);
      }} />
  );
}
