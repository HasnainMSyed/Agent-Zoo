import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

const MAX = 200_000;

/** Notes when the app froze or part of it crashed. It stays on this computer and holds nothing from chats. */
export function problemLog(file: string) {
  return (what: string) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      try { if (statSync(file).size > MAX) renameSync(file, `${file}.old`); } catch { /* first problem */ }
      appendFileSync(file, `${new Date().toISOString()} ${what.replace(/\s+/g, " ")}\n`, { mode: 0o600 });
    } catch { /* a full disk mustn't cause a second problem */ }
  };
}
