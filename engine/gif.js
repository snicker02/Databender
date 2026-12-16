// Streaming animated-GIF writer (GIF89a), no dependencies.
// Each frame gets its own 256-color palette: exact when the frame has ≤ 256 colors (lossless — common for
// glitch art), otherwise median cut over a 15-bit histogram. LZW code-size handling follows omggif.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)

class Bytes {
  constructor() { this.chunks = []; this.cur = new Uint8Array(1 << 16); this.n = 0; this.total = 0; }
  byte(v) { if (this.n === this.cur.length) this.flush(); this.cur[this.n++] = v; this.total++; }
  bytes(a) { for (let i = 0; i < a.length; i++) this.byte(a[i]); }
  u16(v) { this.byte(v & 255); this.byte((v >> 8) & 255); }
  flush() { if (this.n) { this.chunks.push(this.cur.slice(0, this.n)); this.n = 0; } }
  result() { this.flush(); const o = new Uint8Array(this.total); let p = 0; for (const c of this.chunks) { o.set(c, p); p += c.length; } return o; }
}

/** RGBA → { palette: Uint8Array (n×3), index: Uint8Array (per pixel), n } */
export function quantize(rgba) {
  const N = rgba.length >> 2, exact = new Map();
  for (let j = 0; j < N && exact.size <= 256; j++) { const i = j * 4, k = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]; if (!exact.has(k)) exact.set(k, exact.size); }
  const index = new Uint8Array(N);
  if (exact.size <= 256) {                                  // lossless
    const palette = new Uint8Array(exact.size * 3);
    for (const [k, v] of exact) { palette[v * 3] = k >> 16; palette[v * 3 + 1] = (k >> 8) & 255; palette[v * 3 + 2] = k & 255; }
    for (let j = 0; j < N; j++) { const i = j * 4; index[j] = exact.get((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]); }
    return { palette, index, n: exact.size };
  }
  // median cut over 5-bit bins, palette entries = true averages of the pixels in each box
  const cnt = new Uint32Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  for (let j = 0; j < N; j++) { const i = j * 4, k = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3); cnt[k]++; sr[k] += rgba[i]; sg[k] += rgba[i + 1]; sb[k] += rgba[i + 2]; }
  const bins = []; for (let k = 0; k < 32768; k++) if (cnt[k]) bins.push(k);
  const ch = (k, c) => (c === 0 ? k >> 10 : c === 1 ? (k >> 5) & 31 : k & 31);
  const boxInfo = arr => { let lo = [31, 31, 31], hi = [0, 0, 0], tot = 0; for (const k of arr) { for (let c = 0; c < 3; c++) { const v = ch(k, c); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; } tot += cnt[k]; }
    const r = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], c = r[0] >= r[1] && r[0] >= r[2] ? 0 : r[1] >= r[2] ? 1 : 2; return { arr, c, range: r[c], tot }; };
  let boxes = [boxInfo(bins)];
  while (boxes.length < 256) {
    let bi = -1, best = 0;
    for (let q = 0; q < boxes.length; q++) { const b = boxes[q], score = b.range * b.tot; if (b.arr.length > 1 && b.range > 0 && score > best) { best = score; bi = q; } }
    if (bi < 0) break;
    const b = boxes[bi]; b.arr.sort((u, v) => ch(u, b.c) - ch(v, b.c));
    let acc = 0, cut = 1; for (let q = 0; q < b.arr.length - 1; q++) { acc += cnt[b.arr[q]]; if (acc >= b.tot / 2) { cut = q + 1; break; } cut = q + 1; }
    boxes.splice(bi, 1, boxInfo(b.arr.slice(0, cut)), boxInfo(b.arr.slice(cut)));
  }
  const palette = new Uint8Array(boxes.length * 3), binTo = new Int16Array(32768).fill(-1);
  boxes.forEach((b, q) => { let r = 0, g = 0, bb = 0, t = 0; for (const k of b.arr) { r += sr[k]; g += sg[k]; bb += sb[k]; t += cnt[k]; }
    palette[q * 3] = Math.round(r / t); palette[q * 3 + 1] = Math.round(g / t); palette[q * 3 + 2] = Math.round(bb / t); });
  const nearest = k => { const r = sr[k] / cnt[k], g = sg[k] / cnt[k], b = sb[k] / cnt[k]; let bi = 0, bd = Infinity;
    for (let q = 0; q < boxes.length; q++) { const dr = r - palette[q * 3], dg = g - palette[q * 3 + 1], db = b - palette[q * 3 + 2], d = dr * dr + dg * dg + db * db; if (d < bd) { bd = d; bi = q; } } return bi; };
  for (let j = 0; j < N; j++) { const i = j * 4, k = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3); let v = binTo[k]; if (v < 0) v = binTo[k] = nearest(k); index[j] = v; }
  return { palette, index, n: boxes.length };
}

/** GIF LZW: indices → data sub-blocks (≤ 255 bytes each) written to `out`. */
function lzw(out, index, minCode) {
  const clear = 1 << minCode, eoi = clear + 1;
  let size = minCode + 1, next = eoi + 1, table = new Map(), acc = 0, nbits = 0;
  const block = new Uint8Array(255); let bn = 0;
  const pushByte = v => { block[bn++] = v; if (bn === 255) { out.byte(255); out.bytes(block); bn = 0; } };
  const emit = code => { acc |= code << nbits; nbits += size; while (nbits >= 8) { pushByte(acc & 255); acc >>>= 8; nbits -= 8; } };
  emit(clear);
  let prefix = index[0];
  for (let i = 1; i < index.length; i++) {
    const k = index[i], key = (prefix << 8) | k, hit = table.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) { emit(clear); next = eoi + 1; size = minCode + 1; table = new Map(); }
    else { if (next >= (1 << size)) size++; table.set(key, next++); }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (nbits > 0) pushByte(acc & 255);
  if (bn) { out.byte(bn); out.bytes(block.subarray(0, bn)); }
  out.byte(0);                                               // block terminator
}

export class GifWriter {
  /** loop: 0 = forever, n = repeat count, null = play once */
  constructor(w, h, { loop = 0 } = {}) {
    this.w = w; this.h = h; this.out = new Bytes(); this.frames = 0;
    const o = this.out;
    o.bytes([71, 73, 70, 56, 57, 97]);                      // GIF89a
    o.u16(w); o.u16(h); o.byte(0x70); o.byte(0); o.byte(0); // no global table; color resolution 8 bits
    if (loop !== null) { o.bytes([0x21, 0xFF, 0x0B]); o.bytes([...'NETSCAPE2.0'].map(c => c.charCodeAt(0))); o.bytes([3, 1]); o.u16(loop); o.byte(0); }
  }
  /** rgba: Uint8ClampedArray / Uint8Array of w×h×4; delay in 1/100 s */
  addFrame(rgba, delayCs = 8) {
    const { palette, index, n } = quantize(rgba), o = this.out;
    let bits = 1; while ((1 << bits) < n) bits++;
    o.bytes([0x21, 0xF9, 4, 0x04]); o.u16(Math.max(2, Math.round(delayCs))); o.byte(0); o.byte(0);   // GCE: disposal "leave", no transparency
    o.byte(0x2C); o.u16(0); o.u16(0); o.u16(this.w); o.u16(this.h); o.byte(0x80 | (bits - 1));      // local color table
    for (let q = 0; q < (1 << bits); q++) { o.byte(palette[q * 3] || 0); o.byte(palette[q * 3 + 1] || 0); o.byte(palette[q * 3 + 2] || 0); }
    const minCode = Math.max(2, bits); o.byte(minCode);
    lzw(o, index, minCode);
    this.frames++;
  }
  finish() { this.out.byte(0x3B); return this.out.result(); }
}
