// The header mark is the owner-selected Cut I SVG, rasterised unmodified.
// Decodes the PNG (no dependencies) and checks its coverage against the
// selected SVG path, so a redrawn or substitute logo fails.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

const SVG = new URL("../../sketches/002-professional/iris-cut-proposal.svg", import.meta.url);
const PNG = new URL("../assets/cut-i-mark.png", import.meta.url);
const SELECTED_SVG_SHA256 = "bddd09aaf577f56693186a48d1af365cd2076b1ac66402abee3455b9e6b5862a";

function decode(buf: Buffer) {
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
  let off = 8, w = 0, h = 0; const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString("latin1", off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); assert.deepEqual([data[8], data[9], data[12]], [8, 6, 0], "8-bit RGBA, not interlaced"); }
    if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = w * 4, out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= 4 && y ? out[(y - 1) * stride + x - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * stride + x] = (row[x] + pred) & 255;
    }
  }
  return { w, h, px: (x: number, y: number) => out.subarray((y * w + x) * 4, (y * w + x) * 4 + 4) };
}
/** Absolute polygon from the SVG's M/h/H/v/V/l/z path. */
function polygon(d: string): [number, number][] {
  const pts: [number, number][] = []; let x = 0, y = 0;
  for (const [, cmd, args] of d.matchAll(/([MhHvVlz])([^MhHvVlz]*)/g)) {
    const n = (args.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (cmd === "M") [x, y] = n; else if (cmd === "h") x += n[0]; else if (cmd === "H") x = n[0]; else if (cmd === "v") y += n[0]; else if (cmd === "V") y = n[0]; else if (cmd === "l") { x += n[0]; y += n[1]; } else continue;
    pts.push([x, y]);
  }
  return pts;
}
const inside = (p: [number, number][], x: number, y: number) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
const edgeDistance = (p: [number, number][], x: number, y: number) => Math.min(...p.map((a, i) => { const b = p[(i + 1) % p.length], dx = b[0] - a[0], dy = b[1] - a[1]; const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); }));

test("the selected Cut I SVG is the bound source", () => {
  assert.equal(createHash("sha256").update(readFileSync(SVG)).digest("hex"), SELECTED_SVG_SHA256);
});

test("the raster is that SVG's path, unmodified colour, at 4x the 48-unit viewBox", () => {
  const svg = readFileSync(SVG, "utf8");
  const d = /<path d="([^"]+)"/.exec(svg)![1];
  const poly = polygon(d);
  assert.deepEqual(poly, [[13, 8], [39, 8], [34, 16], [28, 16], [28, 32], [39, 32], [34, 40], [8, 40], [13, 32], [20, 32], [20, 16], [8, 16]]);
  const img = decode(readFileSync(PNG));
  assert.deepEqual([img.w, img.h], [192, 192]);
  let checked = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const ux = (x + 0.5) / 4, uy = (y + 0.5) / 4;
    if (edgeDistance(poly, ux, uy) < 0.5) continue; // anti-aliased edge band
    const [r, g, b, a] = img.px(x, y);
    if (inside(poly, ux, uy)) { assert.ok(a >= 250, `opaque inside at ${x},${y}`); assert.deepEqual([r, g, b], [0x91, 0xba, 0xff], "the SVG's own colour; tinted at runtime"); }
    else assert.ok(a <= 5, `transparent outside at ${x},${y}`);
    checked++;
  }
  assert.ok(checked > 30_000);
});
