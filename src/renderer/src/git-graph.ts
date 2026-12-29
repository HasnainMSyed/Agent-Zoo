// Lays out a Git history as lanes, the way `git log --graph` does: newest first, one row per commit.
export interface GraphRow {
  col: number;
  /** Lanes that end in this commit from above, lanes that leave it below, and lanes that pass by (from, to). */
  up: number[]; down: number[]; past: [number, number][];
  /** Lanes that carry on under this row. */
  below: number[];
}

export function layout(commits: { id: string; parents: string[] }[]): { rows: GraphRow[]; width: number } {
  const lanes: (string | null)[] = []; // which commit each lane is waiting for
  let width = 1;
  const free = () => { const i = lanes.indexOf(null); return i < 0 ? lanes.push(null) - 1 : i; };
  const rows = commits.map(({ id, parents }) => {
    const up = lanes.flatMap((l, i) => (l === id ? [i] : []));
    const col = up[0] ?? free();
    for (const i of up) lanes[i] = null;
    const past = lanes.flatMap((l, i): [number, number][] => (l !== null ? [[i, i]] : []));
    const down: number[] = [];
    for (const [n, p] of parents.entries()) {
      let at = lanes.indexOf(p);
      if (n === 0 && at > col) { // the line further left carries on; the other one joins it here
        lanes[at] = null; lanes[col] = p;
        past.find(([from]) => from === at)![1] = col;
        at = col;
      }
      if (at < 0) { at = n === 0 || lanes[col] === null ? col : free(); lanes[at] = p; }
      if (!down.includes(at)) down.push(at);
    }
    width = Math.max(width, lanes.length, col + 1);
    const below = lanes.flatMap((l, i) => (l !== null ? [i] : []));
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    return { col, up, down, past, below };
  });
  return { rows, width };
}
