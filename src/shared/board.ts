// The board above the message box and "Needs you" on the left show one thing at a time.
// What holds an agent up comes first, and within that whatever has waited longest.

/** 0: an agent has stopped until you answer · 1: a helper waits to be allowed · 2: urgent, or work is on hold · 3: the rest. */
export type Level = 0 | 1 | 2 | 3;
export interface OnBoard { id: string; level: Level; at: number }

export const inOrder = <T extends OnBoard>(items: T[]): T[] => [...items].sort((a, b) => a.level - b.level || a.at - b.at);

/**
 * Which one to show. New arrivals never push away what you're reading; once that's dealt with, the most
 * pressing one that's left comes up.
 */
export const shownAt = (ids: string[], current?: string): number => Math.max(0, current === undefined ? 0 : ids.indexOf(current));
