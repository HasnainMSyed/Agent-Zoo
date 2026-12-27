// A small QR code encoder: text in, black-and-white grid out. Byte mode, error correction M,
// versions 1 to 10 (up to 213 bytes), which is plenty for a link. Follows ISO/IEC 18004.

// Per version: error correction words per block, then [blocks, data words] groups.
const VERSIONS: [number, [number, number][]][] = [
  [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
  [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]],
];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP: number[] = [], LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0); }
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0);

function correction(data: number[], n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) { const next = [...gen, 0]; gen.forEach((g, j) => { next[j + 1]! ^= mul(g, EXP[i]!); }); gen = next; }
  const rest = [...data, ...Array<number>(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]!; if (f) gen.forEach((g, j) => { rest[i + j]! ^= mul(g, f); }); }
  return rest.slice(data.length);
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
  (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0,
];

/** `mask` is only given by tests; normally the one that scans best is chosen. */
export function qrCode(text: string, mask?: number): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  const at = VERSIONS.findIndex(([, groups], i) => groups.reduce((n, [b, d]) => n + b * d, 0) >= bytes.length + (i < 9 ? 2 : 3));
  if (at < 0) throw new Error("Too long for a QR code.");
  const version = at + 1, [ecc, groups] = VERSIONS[at]!, room = groups.reduce((n, [b, d]) => n + b * d, 0);

  // Mode, length, data, end mark, then padding.
  const bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push(v >> i & 1); };
  put(4, 4); put(bytes.length, version < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, room * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const words: number[] = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let i = 0; words.length < room; i++) words.push(i % 2 ? 0x11 : 0xec);

  // Split into blocks and interleave them.
  const blocks: number[][] = [];
  let from = 0;
  for (const [count, size] of groups) for (let i = 0; i < count; i++) { blocks.push(words.slice(from, from + size)); from += size; }
  const checks = blocks.map((b) => correction(b, ecc));
  const out: number[] = [];
  for (let i = 0; i < Math.max(...blocks.map((b) => b.length)); i++) for (const b of blocks) if (i < b.length) out.push(b[i]!);
  for (let i = 0; i < ecc; i++) for (const c of checks) out.push(c[i]!);

  // Fixed patterns.
  const size = 17 + 4 * version;
  const grid: (boolean | undefined)[][] = Array.from({ length: size }, () => Array(size).fill(undefined));
  const set = (r: number, c: number, v: boolean) => { if (r >= 0 && c >= 0 && r < size && c < size) grid[r]![c] = v; };
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) {
      const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(r0 + r, c0 + c, d !== 2 && d <= 3);
    }
  }
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const spots = ALIGN[at]!, last = spots.at(-1);
  for (const r of spots) for (const c of spots) {
    if ((r === 6 && (c === 6 || c === last)) || (r === last && c === 6)) continue;
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
  }
  const info = (value: number, poly: number, n: number) => { let v = value << n; for (let i = 31; i >= n; i--) if (v >> i & 1) v ^= poly << (i - n); return value << n | v; };
  if (version > 6) { const v = info(version, 0x1f25, 12); for (let i = 0; i < 18; i++) { const on = Boolean(v >> i & 1), a = Math.floor(i / 3), b = size - 11 + i % 3; set(a, b, on); set(b, a, on); } }
  const format = (m: number) => {
    const v = info(m, 0x537, 10) ^ 0x5412; // level M is 00
    for (let i = 0; i < 15; i++) {
      const on = Boolean(v >> i & 1);
      if (i < 6) set(i, 8, on); else if (i < 8) set(i + 1, 8, on); else set(size - 15 + i, 8, on);
      if (i < 8) set(8, size - 1 - i, on); else if (i < 9) set(8, 7, on); else set(8, 14 - i, on);
    }
    set(size - 8, 8, true);
  };
  format(0); // reserves the place

  // Data runs in a zigzag from the bottom right; the mask flips it.
  const cells: [number, number][] = [];
  for (let c = size - 1, up = true; c > 0; c -= 2, up = !up) {
    if (c === 6) c--;
    for (let i = 0; i < size; i++) { const r = up ? size - 1 - i : i; for (const x of [c, c - 1]) if (grid[r]![x] === undefined) cells.push([r, x]); }
  }
  const draw = (m: number) => {
    format(m);
    cells.forEach(([r, c], i) => { set(r, c, Boolean((out[i >> 3] ?? 0) >> (7 - i % 8) & 1) !== MASKS[m]!(r, c)); });
    return grid.map((row) => row.map(Boolean));
  };
  if (mask !== undefined) return draw(mask);
  return MASKS.map((_, m) => draw(m)).reduce((best, g) => (penalty(g) < penalty(best) ? g : best));
}

function penalty(g: boolean[][]): number {
  const n = g.length;
  let score = 0, dark = 0;
  for (const rows of [g, g[0]!.map((_, c) => g.map((r) => r[c]!))]) for (const row of rows) {
    let run = 1;
    for (let i = 1; i <= n; i++) { if (i < n && row[i] === row[i - 1]) run++; else { if (run >= 5) score += run - 2; run = 1; } }
    const s = row.map((v) => (v ? "1" : "0")).join("");
    for (let i = 0; i + 11 <= n; i++) { const w = s.slice(i, i + 11); if (w === "10111010000" || w === "00001011101") score += 40; }
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (g[r]![c]) dark++;
    if (r && c && g[r]![c] === g[r - 1]![c] && g[r]![c] === g[r]![c - 1] && g[r]![c] === g[r - 1]![c - 1]) score += 3;
  }
  return score + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}
