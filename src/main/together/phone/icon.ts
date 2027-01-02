// Original Agent Zoo phone app icon: crisp SVG and pure-Node PNG encoder (zero dependencies)
// so iOS "Add to Home Screen" and Android manifest icons both get real PNGs.

import { deflateSync } from "node:zlib";

/** Original geometric Agent Zoo mark: warm terracotta tile, cream medallion, and the 4 agent dots. */
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#d4724b"/>
      <stop offset="100%" stop-color="#b5512e"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <circle cx="256" cy="256" r="168" fill="#faf9f7"/>
  <circle cx="204" cy="204" r="40" fill="#e07b55"/>
  <circle cx="308" cy="204" r="40" fill="#19c37d"/>
  <circle cx="204" cy="308" r="40" fill="#9b7bff"/>
  <circle cx="308" cy="308" r="40" fill="#4e8cff"/>
</svg>`;

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([head, tag, data, crc]);
}

const cache = new Map<number, Buffer>();

/** Renders the same original Agent Zoo icon at `size`x`size` as a real RGBA PNG (anti-aliased). */
export function iconPng(size: 192 | 512): Buffer {
  const hit = cache.get(size);
  if (hit) return hit;

  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const scale = 512 / size;
  const dots: [number, number, number, number, number][] = [
    [204, 204, 224, 123, 85],  // Claude coral
    [308, 204, 25, 195, 125],  // Codex emerald
    [204, 308, 155, 123, 255], // Grok violet
    [308, 308, 78, 140, 255],  // Gemini blue
  ];

  const blend = (r0: number, g0: number, b0: number, r1: number, g1: number, b1: number, a: number): [number, number, number] => [
    r0 + (r1 - r0) * a,
    g0 + (g1 - g0) * a,
    b0 + (b1 - b0) * a,
  ];
  const smooth = (edge: number, x: number) => Math.max(0, Math.min(1, 0.5 + (edge - x) / (scale * 1.4)));

  for (let y = 0; y < size; y++) {
    const row = y * stride;
    raw[row] = 0; // filter type: None
    const sy = (y + 0.5) * scale;
    for (let x = 0; x < size; x++) {
      const sx = (x + 0.5) * scale;
      // Full-bleed gradient background (maskable-safe for Android & iOS rounded icons)
      const t = (sx + sy) / 1024;
      let r = 212 + (181 - 212) * t;
      let g = 114 + (81 - 114) * t;
      let b = 75 + (46 - 75) * t;

      // Cream center medallion
      const dm = Math.hypot(sx - 256, sy - 256);
      const am = smooth(168, dm);
      if (am > 0) [r, g, b] = blend(r, g, b, 250, 249, 247, am);

      // Four agent circles
      for (const [cx, cy, cr, cg, cb] of dots) {
        const ad = smooth(40, Math.hypot(sx - cx, sy - cy));
        if (ad > 0) [r, g, b] = blend(r, g, b, cr, cg, cb, ad);
      }

      const off = row + 1 + x * 4;
      raw[off] = Math.round(r);
      raw[off + 1] = Math.round(g);
      raw[off + 2] = Math.round(b);
      raw[off + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  cache.set(size, png);
  return png;
}
