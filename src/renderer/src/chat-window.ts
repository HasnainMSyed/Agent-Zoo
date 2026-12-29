// A long chat draws only its latest part: thousands of messages on the page at once keep the
// whole window busy, even when nothing is happening.
import type { Item } from "./state";

/** How many items are drawn to begin with, and added each time you scroll up to the start of them. */
export const CHUNK = 100;

/** An approval or question still waiting for its answer must stay on the page. */
const keepWaiting = (items: Item[], from: number) => {
  const waiting = items.findIndex((it) => it.type === "permission" && !it.decision);
  return waiting >= 0 ? Math.min(waiting, from) : from;
};

/** The first item to draw when a chat opens. */
export const openAt = (items: Item[]) => keepWaiting(items, Math.max(0, items.length - CHUNK));

/** As a chat grows, older items leave the page a chunk at a time, but never while you're reading further up. */
export function trimTo(items: Item[], from: number, atBottom: boolean): number {
  if (from > items.length) return openAt(items);
  return atBottom && items.length - from > CHUNK * 2 ? Math.max(from, openAt(items)) : from;
}

/** Where to start so that the message you sent before the ones drawn is included. */
export function earlierMine(items: Item[], from: number): number {
  for (let i = from - 1; i >= 0; i--) if (items[i]!.type === "user") return i;
  return 0;
}
