// Names you give sessions. Agents title a conversation after its first message; a name typed here
// wins everywhere in the app. Saved conversations go by "agent:id"; a brand-new session goes by the
// app's own id until its agent has assigned one.

export type Names = Record<string, string>;

export const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 80);

/** Sets a name, or goes back to the automatic one when it's empty. */
export function withName(names: Names, key: string, name: string): Names {
  const next = { ...names }, clean = cleanName(name);
  if (clean) next[key] = clean; else delete next[key];
  return next;
}

/** Moves names of new sessions to their lasting key once it's known. Same object when nothing changed. */
export function settleNames(names: Names, sessions: { id: string; key: string | null }[]): Names {
  let next = names;
  for (const { id, key } of sessions) {
    if (!key || key === id || !(id in next)) continue;
    const { [id]: name, ...rest } = next;
    next = { ...rest, [key]: name! };
  }
  return next;
}
