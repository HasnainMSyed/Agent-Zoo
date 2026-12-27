// Small JSON files that survive a restart. Written to a temporary file first and then swapped in,
// so a crash in the middle of writing never leaves half a file.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class JsonStore<T> {
  private file: string;
  private timer: NodeJS.Timeout | undefined;
  value: T;

  constructor(dir: string, name: string, initial: T) {
    this.file = join(dir, `${name}.json`);
    this.value = initial;
    let text: string | undefined;
    try { text = readFileSync(this.file, "utf8"); } catch { /* first run */ }
    if (text === undefined) return;
    try {
      const saved = JSON.parse(text);
      const plain = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
      this.value = plain(initial) && plain(saved) ? { ...initial, ...saved } : saved;
    } catch { try { renameSync(this.file, `${this.file}.damaged`); } catch { /* keep going with a fresh one */ } }
  }

  /** Call after changing `value`. Changes close together are written once. */
  save() { this.timer ??= setTimeout(() => this.flush(), 200); }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.value, null, 1), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
  /** Writes what's still waiting, at quit. */
  close() { if (this.timer) this.flush(); }
}
