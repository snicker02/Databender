// Glitch effects, batch 3: codec / signal artifacts (pixel, BMP) and
// file-mangling transports (stream — these also work on JPEG scans).
// Pixel effects use art.js's display-order image bridge, so selections,
// live step editing, recipes and variations all work unchanged.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, cl, copyPx } from './art.js';

const pct = v => v + '%';
const px = v => v + ' px';

// ---------- YCbCr (full-range JPEG/JFIF) ----------
function toYCC(s) {
  const n = s.length / 3, Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
  for (let j = 0, i = 0; j < n; j++, i += 3) {
    const r = s[i], g = s[i + 1], b = s[i + 2];
    Y[j] = 0.299 * r + 0.587 * g + 0.114 * b;
    Cb[j] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    Cr[j] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  return [Y, Cb, Cr];
}
function fromYCC(Y, Cb, Cr) {
  const n = Y.length, d = new Uint8ClampedArray(n * 3);
  for (let j = 0, i = 0; j < n; j++, i += 3) {
    const y = Y[j], cb = Cb[j] - 128, cr = Cr[j] - 128;
    d[i] = y + 1.402 * cr; d[i + 1] = y - 0.344136 * cb - 0.714136 * cr; d[i + 2] = y + 1.772 * cb;
  }
  return d;
}
/** Horizontal box blur of one W×H plane, radius r (in place). */
function hBlur(P, W, H, r) {
  if (r < 1) return;
  const row = new Float32Array(W), inv = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const o = y * W; let s = 0;
    for (let k = -r; k <= r; k++) s += P[o + Math.min(W - 1, Math.max(0, k))];
    for (let x = 0; x < W; x++) { row[x] = s * inv; s += P[o + Math.min(W - 1, x + r + 1)] - P[o + Math.max(0, x - r)]; }
    P.set(row, o);
  }
}

// ---------- 8×8 DCT (orthonormal = JPEG's scaling, so standard quant tables apply) ----------
const COS = new Float32Array(64);
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos((2 * x + 1) * u * Math.PI / 16);
function fdct(inp, out, tmp) {
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += COS[u * 8 + x] * inp[y * 8 + x]; tmp[y * 8 + u] = s; }
  for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let s = 0; for (let y = 0; y < 8; y++) s += COS[v * 8 + y] * tmp[y * 8 + u]; out[v * 8 + u] = s; }
}
function idct(inp, out, tmp) {
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let v = 0; v < 8; v++) s += COS[v * 8 + y] * inp[v * 8 + u]; tmp[y * 8 + u] = s; }
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += COS[u * 8 + x] * tmp[y * 8 + u]; out[y * 8 + x] = s; }
}
export { fdct, idct };
const QL = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC = new Array(64).fill(99);
[[17, 18, 24, 47], [18, 21, 26, 66], [24, 26, 56, 99], [47, 66, 99, 99]].forEach((r, v) => r.forEach((q, u) => { QC[v * 8 + u] = q; }));
const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
/** IJG quality scaling. */
const scaleQ = (T, q) => { const s = q < 50 ? 5000 / q : 200 - 2 * q; return T.map(v => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100)))); };

function crushPlane(P, w, h, Q, r, err, drift) {
  const blk = new Float32Array(64), F = new Float32Array(64), tmp = new Float32Array(64);
  for (let by = 0; by < h; by += 8) for (let bx = 0; bx < w; bx += 8) {
    for (let y = 0; y < 8; y++) { const yy = Math.min(h - 1, by + y) * w; for (let x = 0; x < 8; x++) blk[y * 8 + x] = P[yy + Math.min(w - 1, bx + x)] - 128; }
    fdct(blk, F, tmp);
    for (let k = 0; k < 64; k++) F[k] = Math.round(F[k] / Q[k]) * Q[k];   // quantize → dequantize
    // Errors go in after dequantization, in absolute DCT units, so the damage reads the same at any quality
    // (adding them in quantized units scaled them by the quant step: ±6 steps at q≈3 is ±1500, pure confetti).
    if (r() < err) {                                         // a low-frequency AC coefficient (zigzag 1..20) → stripe/check pattern
      const z = ZZ[1 + Math.floor(r() * r() * 20)];
      F[z] += (r() < 0.5 ? -1 : 1) * (40 + r() * 160);       // basis amplitude ≈ value/4 → ±10..50 levels
    }
    if (drift > 0 && r() < drift) F[0] += (r() < 0.5 ? -1 : 1) * (24 + r() * 136);   // DC/8 → ±3..20 levels per block
    idct(F, blk, tmp);
    for (let y = 0; y < 8 && by + y < h; y++) for (let x = 0; x < 8 && bx + x < w; x++) P[(by + y) * w + bx + x] = blk[y * 8 + x] + 128;
  }
}

export const GLITCH_EFFECTS = [
  // ================= CODEC =================
  { id: 'jpegcrush', name: 'JPEG crush', group: 'codec', kind: 'pixel', hint: 'Real 8×8 DCT at very low quality, with corrupted coefficients — blocks, ringing, chroma smear.',
    params: [{ k: 'q', t: 'range', label: 'Quality', min: 1, max: 60, def: 6, rnd: [2, 20] },
      { k: 'err', t: 'range', label: 'Coef errors', min: 0, max: 100, def: 15, fmt: pct, rnd: [0, 50] },
      { k: 'drift', t: 'range', label: 'DC drift', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 30] },
      { k: 'sub', t: 'seg', label: 'Chroma', opts: [['420', '4:2:0'], ['444', '4:4:4']], def: '420' }],
    apply: art((s, p, c, W, H) => {
      const [Y, Cb, Cr] = toYCC(s), r = c.rng, err = p.err / 100, drift = p.drift / 100;
      const qL = scaleQ(QL, p.q), qC = scaleQ(QC, p.q);
      crushPlane(Y, W, H, qL, r, err, drift);
      if (p.sub === '444') { crushPlane(Cb, W, H, qC, r, err, drift); crushPlane(Cr, W, H, qC, r, err, drift); }
      else {
        const w2 = Math.ceil(W / 2), h2 = Math.ceil(H / 2);
        for (const P of [Cb, Cr]) {
          const S = new Float32Array(w2 * h2);
          for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
            const x0 = 2 * x, y0 = 2 * y, x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
            S[y * w2 + x] = (P[y0 * W + x0] + P[y0 * W + x1] + P[y1 * W + x0] + P[y1 * W + x1]) / 4;
          }
          crushPlane(S, w2, h2, qC, r, err, drift);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) P[y * W + x] = S[(y >> 1) * w2 + (x >> 1)];
        }
      }
      return fromYCC(Y, Cb, Cr);
    }) },
  { id: 'chromableed', name: 'Chroma bleed', group: 'codec', kind: 'pixel', hint: 'Color is stored at low resolution, smeared and delayed sideways — luma stays sharp.',
    params: [{ k: 'sub', t: 'range', label: 'Subsample', min: 1, max: 16, def: 4, rnd: [2, 12] },
      { k: 'shift', t: 'range', label: 'Delay', min: -40, max: 40, def: 6, fmt: px, rnd: [-15, 20] },
      { k: 'blur', t: 'range', label: 'Smear', min: 0, max: 20, def: 3, fmt: px, rnd: [0, 10] },
      { k: 'sat', t: 'range', label: 'Saturation', min: 0, max: 300, def: 140, fmt: pct, rnd: [100, 220] }],
    apply: art((s, p, c, W, H) => {
      const [Y, Cb, Cr] = toYCC(s), sub = Math.max(1, p.sub | 0), sh = p.shift | 0, k = p.sat / 100, row = new Float32Array(W);
      for (const P of [Cb, Cr]) {
        if (sub > 1) for (let y = 0; y < H; y++) {
          const o = y * W;
          for (let x0 = 0; x0 < W; x0 += sub) { const x1 = Math.min(W, x0 + sub); let a = 0; for (let x = x0; x < x1; x++) a += P[o + x]; a /= x1 - x0; for (let x = x0; x < x1; x++) P[o + x] = a; }
        }
        hBlur(P, W, H, p.blur | 0);
        for (let y = 0; y < H; y++) {
          const o = y * W;
          for (let x = 0; x < W; x++) row[x] = (P[o + cl(x - sh, W)] - 128) * k + 128;
          P.set(row, o);
        }
      }
      return fromYCC(Y, Cb, Cr);
    }) },
  { id: 'datamosh', name: 'Datamosh', group: 'codec', kind: 'pixel', hint: 'Fake P-frames: macroblocks keep reusing their motion vectors on stale pixels, so the image bleeds and drags.',
    params: [{ k: 'blk', t: 'range', label: 'Block', min: 8, max: 48, step: 8, def: 16, fmt: px },
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 48, def: 10, fmt: px, rnd: [3, 24] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 16, def: 6, rnd: [2, 12] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 60, fmt: pct, rnd: [30, 100] },
      { k: 'flow', t: 'seg', label: 'Vectors', opts: [['swirl', 'Coherent'], ['chaos', 'Chaotic']], def: 'swirl', rnd: [0, 0.3] }],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, M = p.motion;
      const VX = new Float32Array(n), VY = new Float32Array(n), on = new Uint8Array(n);
      const a1 = r() * 6.283, a2 = r() * 6.283, a3 = r() * 6.283, a4 = r() * 6.283;
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const k = by * bw + bx;
        if (p.flow === 'chaos') { VX[k] = Math.round((r() * 2 - 1) * M); VY[k] = Math.round((r() * 2 - 1) * M); }
        else { VX[k] = Math.round(M * (Math.sin(bx * 0.35 + a1) + 0.6 * Math.sin(by * 0.5 + a2)) / 1.6); VY[k] = Math.round(M * (Math.cos(by * 0.35 + a3) + 0.6 * Math.cos(bx * 0.45 + a4)) / 1.6); }
        on[k] = r() < p.cover / 100 ? 1 : 0;
      }
      let cur = s.slice();
      for (let f = 0; f < (p.frames | 0); f++) {
        const nxt = cur.slice();
        for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
          const k = by * bw + bx; if (!on[k]) continue;
          const vx = VX[k], vy = VY[k];
          for (let y = by * B; y < Math.min(H, by * B + B); y++) for (let x = bx * B; x < Math.min(W, bx * B + B); x++)
            copyPx(nxt, (y * W + x) * 3, cur, (mir(y - vy, H) * W + mir(x - vx, W)) * 3);
        }
        cur = nxt;
      }
      return cur;
    }) },
  { id: 'packetloss', name: 'Packet loss', group: 'codec', kind: 'pixel', hint: 'Streaming dropouts: bursts of lost macroblocks, filled the way broken decoders do (smear, green, gray, shifted).',
    params: [{ k: 'blk', t: 'range', label: 'Block', min: 8, max: 32, step: 8, def: 16, fmt: px },
      { k: 'loss', t: 'range', label: 'Loss', min: 0, max: 60, def: 10, fmt: pct, rnd: [3, 25] },
      { k: 'burst', t: 'range', label: 'Burst', min: 1, max: 40, def: 8, rnd: [2, 24] },
      { k: 'fill', t: 'seg', label: 'Fill', opts: [['smear', 'Smear'], ['green', 'Green'], ['gray', 'Gray'], ['shift', 'Shift']], def: 'smear' }],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, d = s.slice(), pStart = (p.loss / 100) / Math.max(1, p.burst);
      let lost = 0, dx = 0;
      for (let by = 0; by < H; by += B) for (let bx = 0; bx < W; bx += B) {
        if (lost <= 0) {
          if (r() >= pStart) continue;
          lost = Math.max(1, Math.round(p.burst * (0.5 + r()))); dx = Math.round((r() < 0.5 ? -1 : 1) * (B + r() * W * 0.25));
        }
        lost--;
        for (let y = by; y < Math.min(H, by + B); y++) for (let x = bx; x < Math.min(W, bx + B); x++) {
          const i = (y * W + x) * 3;
          if (p.fill === 'green') { d[i] = 0; d[i + 1] = 135; d[i + 2] = 0; }
          else if (p.fill === 'gray') { const g = 128 + ((x * 7 + y * 13) % 9) - 4; d[i] = d[i + 1] = d[i + 2] = g; }
          else if (p.fill === 'shift') copyPx(d, i, d, (y * W + mir(x - dx, W)) * 3);
          else if (by === 0) { d[i] = d[i + 1] = d[i + 2] = 128; }
          else copyPx(d, i, d, ((by - 1) * W + x) * 3);      // smear: repeat the last good row above the block
        }
      }
      return d;
    }) },
  { id: 'bayer', name: 'Bayer error', group: 'codec', kind: 'pixel', hint: 'Re-mosaics to a raw RGGB sensor image, then demosaics with the wrong pattern — zipper edges and color moiré.',
    params: [{ k: 'pat', t: 'select', label: 'Demosaic as', opts: [['rggb', 'RGGB (correct)'], ['grbg', 'GRBG'], ['gbrg', 'GBRG'], ['bggr', 'BGGR']], def: 'grbg' },
      { k: 'noise', t: 'range', label: 'Sensor noise', min: 0, max: 60, def: 0, rnd: [0, 25] },
      { k: 'mix', t: 'range', label: 'Mix', min: 0, max: 100, def: 100, fmt: pct, rnd: [60, 100] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, m = new Float32Array(W * H), CH = { r: 0, g: 1, b: 2 }, src = 'rggb', P = String(p.pat || 'grbg');
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const ch = CH[src[(y & 1) * 2 + (x & 1)]];
        m[y * W + x] = s[(y * W + x) * 3 + ch] + (p.noise ? (r() * 2 - 1) * p.noise : 0);
      }
      const at = (x, y) => CH[P[(y & 1) * 2 + (x & 1)]];
      const d = new Uint8ClampedArray(s.length), mix = p.mix / 100, sum = [0, 0, 0], cnt = [0, 0, 0];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        sum[0] = sum[1] = sum[2] = cnt[0] = cnt[1] = cnt[2] = 0;
        for (let oy = -1; oy <= 1; oy++) { const yy = y + oy; if (yy < 0 || yy >= H) continue;
          for (let ox = -1; ox <= 1; ox++) { const xx = x + ox; if (xx < 0 || xx >= W) continue;
            const ch = at(xx, yy); sum[ch] += m[yy * W + xx]; cnt[ch]++; } }
        const own = at(x, y), i = (y * W + x) * 3;
        for (let ch = 0; ch < 3; ch++) {
          const v = ch === own ? m[y * W + x] : cnt[ch] ? sum[ch] / cnt[ch] : 0;
          d[i + ch] = s[i + ch] + (v - s[i + ch]) * mix;
        }
      }
      return d;
    }) },
  { id: 'palette', name: 'Palette glitch', group: 'codec', kind: 'pixel', hint: 'Indexed color (k-means palette), then the indices or palette get corrupted — GIF-style.',
    params: [{ k: 'n', t: 'range', label: 'Colors', min: 2, max: 64, def: 12, rnd: [4, 32] },
      { k: 'mode', t: 'seg', label: 'Corrupt', opts: [['offset', 'Index shift'], ['shuffle', 'Shuffle'], ['cycle', 'Cycle'], ['none', 'None']], def: 'offset' },
      { k: 'amt', t: 'range', label: 'Amount', min: 0, max: 100, def: 40, fmt: pct, rnd: [15, 80] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = Math.max(2, p.n | 0), n = W * H;
      // k-means on a seeded sample
      const S = Math.min(n, 4096), samp = new Float32Array(S * 3);
      for (let k = 0; k < S; k++) { const j = Math.floor(r() * n) * 3; samp[k * 3] = s[j]; samp[k * 3 + 1] = s[j + 1]; samp[k * 3 + 2] = s[j + 2]; }
      let pal = new Float32Array(N * 3);
      for (let k = 0; k < N; k++) { const j = Math.floor(r() * S) * 3; pal[k * 3] = samp[j]; pal[k * 3 + 1] = samp[j + 1]; pal[k * 3 + 2] = samp[j + 2]; }
      const near = (R, G, B) => { let bi = 0, bd = Infinity; for (let k = 0; k < N; k++) { const dr = R - pal[k * 3], dg = G - pal[k * 3 + 1], db = B - pal[k * 3 + 2], dd = dr * dr + dg * dg + db * db; if (dd < bd) { bd = dd; bi = k; } } return bi; };
      for (let it = 0; it < 6; it++) {
        const acc = new Float64Array(N * 4);
        for (let k = 0; k < S; k++) { const q = near(samp[k * 3], samp[k * 3 + 1], samp[k * 3 + 2]) * 4; acc[q] += samp[k * 3]; acc[q + 1] += samp[k * 3 + 1]; acc[q + 2] += samp[k * 3 + 2]; acc[q + 3]++; }
        for (let k = 0; k < N; k++) if (acc[k * 4 + 3]) for (let ch = 0; ch < 3; ch++) pal[k * 3 + ch] = acc[k * 4 + ch] / acc[k * 4 + 3];
      }
      // sort palette by luminance so Cycle shifts tones
      const order = [...Array(N).keys()].sort((a, b) => lumAt(pal, a * 3) - lumAt(pal, b * 3));
      pal = Float32Array.from(order.flatMap(k => [pal[k * 3], pal[k * 3 + 1], pal[k * 3 + 2]]));
      const memo = new Int16Array(32768).fill(-1), idx = new Uint8Array(n);
      for (let j = 0; j < n; j++) { const i = j * 3, key = ((s[i] >> 3) << 10) | ((s[i + 1] >> 3) << 5) | (s[i + 2] >> 3); let v = memo[key]; if (v < 0) v = memo[key] = near(s[i], s[i + 1], s[i + 2]); idx[j] = v; }
      const a = p.amt / 100, map = [...Array(N).keys()];
      if (p.mode === 'shuffle') { for (let k = 0; k < N; k++) if (r() < a) { const o = Math.floor(r() * N); [map[k], map[o]] = [map[o], map[k]]; } }
      else if (p.mode === 'cycle') { const sh = Math.round(a * N); for (let k = 0; k < N; k++) map[k] = (k + sh) % N; }
      if (p.mode === 'offset') {                              // LZW-style: from a random pixel, indices run shifted for a span
        const runs = 1 + Math.floor(a * 8);
        for (let q = 0; q < runs; q++) {
          const st = Math.floor(r() * n), len = Math.floor(r() * a * n * 0.6), k = 1 + Math.floor(r() * (N - 1));
          for (let j = st; j < Math.min(n, st + len); j++) idx[j] = (idx[j] + k) % N;
        }
      }
      const d = new Uint8ClampedArray(s.length);
      for (let j = 0; j < n; j++) { const q = map[idx[j]] * 3, i = j * 3; d[i] = pal[q]; d[i + 1] = pal[q + 1]; d[i + 2] = pal[q + 2]; }
      return d;
    }) },

  // ================= SIGNAL =================
  { id: 'vhs', name: 'VHS', group: 'signal', kind: 'pixel', hint: 'Soft luma with sharpening halos, washed and delayed chroma with color-noise streaks, line jitter, a tracking band and head-switch skew.',
    params: [{ k: 'track', t: 'range', label: 'Tracking', min: 0, max: 100, def: 45, fmt: pct, rnd: [10, 85] },
      { k: 'noise', t: 'range', label: 'Noise', min: 0, max: 100, def: 35, fmt: pct, rnd: [10, 70] },
      { k: 'chroma', t: 'range', label: 'Chroma lag', min: 0, max: 20, def: 6, fmt: px, rnd: [2, 14] },
      { k: 'wobble', t: 'range', label: 'Jitter', min: 0, max: 12, step: 0.5, def: 2, fmt: px, rnd: [0.5, 6] },
      { k: 'head', t: 'range', label: 'Head skew', min: 0, max: 40, def: 14, fmt: px, rnd: [0, 28] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, [Y, Cb, Cr] = toYCC(s), cd = p.chroma | 0, g = p.noise / 100, row = new Float32Array(W);
      // luma: ~240-line softness, then the deck's sharpening overshoot → white/dark halos on edges
      hBlur(Y, W, H, 2);
      const Yb = Y.slice(); hBlur(Yb, W, H, 5);
      for (let j = 0; j < Y.length; j++) Y[j] += 0.9 * (Y[j] - Yb[j]) + (g > 0 ? (r() - 0.5) * 36 * g : 0);
      // chroma: low bandwidth, delayed, washed, with low-frequency color-noise streaks (independent random walks)
      for (const P of [Cb, Cr]) {
        hBlur(P, W, H, 3 + (cd >> 1));
        for (let y = 0; y < H; y++) {
          const o = y * W; let walk = 0;
          for (let x = 0; x < W; x++) { walk = walk * 0.985 + (r() - 0.5) * 9 * g; row[x] = (P[o + cl(x - cd, W)] - 128) * 0.85 + 128 + walk; }
          P.set(row, o);
        }
      }
      const t = fromYCC(Y, Cb, Cr), d = new Uint8ClampedArray(s.length);
      const ph1 = r() * 6.283, ph2 = r() * 6.283, head = p.head | 0, tr = p.track / 100;
      // tracking band: a soft-edged region whose lines tear sideways together and fill with noise
      const yb = H * (0.15 + 0.7 * r()), hb = Math.max(3, H * (0.03 + 0.12 * tr));
      let tearWalk = 0;
      for (let y = 0; y < H; y++) {
        let off = p.wobble * (0.6 * Math.sin(y * 0.045 + ph1) + 0.3 * Math.sin(y * 0.31 + ph2) + (r() - 0.5) * 0.8);
        const band = Math.max(0, 1 - Math.abs(y - yb) / hb);              // 0..1 inside the band
        if (band > 0) { tearWalk = tearWalk * 0.7 + (r() * 2 - 1) * tr * W * 0.06; off += tearWalk * band; }
        const inHead = head && y >= H - head;
        if (inHead) off += Math.pow(y - (H - head), 1.4) * 1.2;
        const o = Math.round(off), lift = band * tr * 40;
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 3, j = (y * W + mir(x - o, W)) * 3;
          if (band > 0 && r() < band * tr * 0.5) { const v = 120 + r() * 135; d[i] = d[i + 1] = d[i + 2] = v; continue; }   // band snow
          d[i] = t[j] + lift; d[i + 1] = t[j + 1] + lift; d[i + 2] = t[j + 2] + lift;
          if (inHead && r() < 0.12) { const v = r() * 255; d[i] = d[i + 1] = d[i + 2] = v; }
        }
        // white dropout streaks
        if (r() < g * 0.05 + band * tr * 0.3) {
          const x0 = Math.floor(r() * W), L = 4 + Math.floor(r() * W * 0.3), br = 190 + r() * 65;
          for (let x = x0; x < Math.min(W, x0 + L); x++) { const i = (y * W + x) * 3, f = 1 - (x - x0) / L; d[i] += (br - d[i]) * f; d[i + 1] += (br - d[i + 1]) * f; d[i + 2] += (br - d[i + 2]) * f; }
        }
      }
      return d;
    }) },
  { id: 'glitchbands', name: 'Glitch bands', group: 'signal', kind: 'pixel', hint: 'The classic digital glitch: horizontal bands torn sideways, with per-band RGB split and color hits.',
    params: [{ k: 'count', t: 'range', label: 'Bands', min: 1, max: 60, def: 14, rnd: [4, 30] },
      { k: 'shift', t: 'range', label: 'Max shift', min: 0, max: 50, def: 12, fmt: pct, rnd: [3, 30] },
      { k: 'height', t: 'range', label: 'Height', min: 2, max: 150, def: 40, fmt: px, rnd: [8, 90] },
      { k: 'split', t: 'range', label: 'RGB split', min: 0, max: 40, def: 8, fmt: px, rnd: [0, 20] },
      { k: 'hits', t: 'seg', label: 'Color hits', opts: [['on', 'On'], ['off', 'Off']], def: 'on' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = s.slice();
      for (let b = 0; b < (p.count | 0); b++) {
        const y0 = Math.floor(r() * H), h = 1 + Math.floor(r() * p.height), dx = Math.round((r() * 2 - 1) * p.shift / 100 * W);
        const sp = Math.round(r() * p.split), hit = p.hits === 'on' ? Math.floor(r() * 7) : 9;
        for (let y = y0; y < Math.min(H, y0 + h); y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 3, row = y * W;
          let R = s[(row + mir(x - dx + sp, W)) * 3], G = s[(row + mir(x - dx, W)) * 3 + 1], B = s[(row + mir(x - dx - sp, W)) * 3 + 2];
          if (hit === 0) { R = 255 - R; G = 255 - G; B = 255 - B; }
          else if (hit === 1) G = 0;
          else if (hit === 2) { R = R > 127 ? 255 : 0; G = G > 127 ? 255 : 0; B = B > 127 ? 255 : 0; }
          d[i] = R; d[i + 1] = G; d[i + 2] = B;
        }
      }
      return d;
    }) },
  { id: 'pixelstretch', name: 'Pixel stretch', group: 'signal', kind: 'pixel', hint: 'One line of pixels smeared across the frame. More slits = random streak segments.',
    params: [{ k: 'dir', t: 'seg', label: 'Direction', opts: [['down', 'Down'], ['up', 'Up'], ['right', 'Right'], ['left', 'Left']], def: 'down' },
      { k: 'pos', t: 'range', label: 'Start', min: 0, max: 100, def: 40, fmt: pct, rnd: [15, 75] },
      { k: 'len', t: 'range', label: 'Length', min: 0, max: 100, def: 60, fmt: pct, rnd: [20, 100] },
      { k: 'slits', t: 'range', label: 'Slits', min: 1, max: 30, def: 1, rnd: [1, 18] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = s.slice(), vert = p.dir === 'down' || p.dir === 'up', U = vert ? H : W, V = vert ? W : H;
      const ix = (u, v) => {                                   // (along, across) → pixel index
        if (p.dir === 'down') return v + u * W;
        if (p.dir === 'up') return v + (H - 1 - u) * W;
        if (p.dir === 'right') return u + v * W;
        return (W - 1 - u) + v * W;
      };
      const streak = (u0, L, v0, v1) => { for (let v = v0; v < v1; v++) { const src = ix(u0, v) * 3; for (let u = u0 + 1; u <= Math.min(U - 1, u0 + L); u++) copyPx(d, ix(u, v) * 3, s, src); } };
      if ((p.slits | 0) <= 1) { const u0 = Math.round(p.pos / 100 * (U - 1)); streak(u0, Math.round(p.len / 100 * (U - 1 - u0)), 0, V); }
      else for (let k = 0; k < (p.slits | 0); k++) {
        const v0 = Math.floor(r() * V), v1 = Math.min(V, v0 + Math.max(2, Math.floor(r() * V * 0.25)));
        const u0 = Math.max(0, Math.min(U - 1, Math.round((p.pos / 100 + (r() - 0.5) * 0.3) * (U - 1))));
        streak(u0, Math.round(p.len / 100 * (U - 1 - u0) * (0.4 + 0.6 * r())), v0, v1);
      }
      return d;
    }) },
  { id: 'bitplane', name: 'Bit-plane shift', group: 'signal', kind: 'pixel', hint: 'Moves (or XORs, drops, flips) one bit of every pixel. High bits = big posterized ghosts, low bits = fine grain.',
    params: [{ k: 'bit', t: 'range', label: 'Bit', min: 0, max: 7, def: 6, rnd: [3, 7] },
      { k: 'ch', t: 'seg', label: 'Channels', opts: [['all', 'All'], ['r', 'R'], ['g', 'G'], ['b', 'B']], def: 'all' },
      { k: 'op', t: 'seg', label: 'Op', opts: [['shift', 'Shift'], ['xor', 'XOR'], ['drop', 'Drop'], ['flip', 'Flip']], def: 'shift' },
      { k: 'dx', t: 'range', label: 'Offset X', min: -200, max: 200, def: 40, fmt: px, rnd: [-120, 120] },
      { k: 'dy', t: 'range', label: 'Offset Y', min: -200, max: 200, def: 0, fmt: px, rnd: [-60, 60] }],
    apply: art((s, p, c, W, H) => {
      const m = 1 << (p.bit | 0), nm = ~m & 255, d = new Uint8ClampedArray(s.length), chs = { all: [0, 1, 2], r: [0], g: [1], b: [2] }[p.ch] || [0, 1, 2];
      const sel = [false, false, false]; chs.forEach(k => { sel[k] = true; });
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3, j = (mir(y - p.dy, H) * W + mir(x - p.dx, W)) * 3;
        for (let ch = 0; ch < 3; ch++) {
          const v = s[i + ch];
          if (!sel[ch]) { d[i + ch] = v; continue; }
          const sb = s[j + ch] & m;
          d[i + ch] = p.op === 'xor' ? v ^ sb : p.op === 'drop' ? v & nm : p.op === 'flip' ? v ^ m : (v & nm) | sb;
        }
      }
      return d;
    }) },
  { id: 'slant', name: 'Slant tear', group: 'signal', kind: 'pixel', hint: 'Bands read with the wrong row length (stride), so they shear diagonally and wrap into neighboring rows.',
    params: [{ k: 'bands', t: 'range', label: 'Bands', min: 1, max: 12, def: 3, rnd: [1, 7] },
      { k: 'slant', t: 'range', label: 'Slant', min: 0.25, max: 8, step: 0.25, def: 1.5, fmt: v => (+v).toFixed(2) + '/row', rnd: [0.5, 4] },
      { k: 'height', t: 'range', label: 'Height', min: 5, max: 100, def: 30, fmt: pct, rnd: [10, 60] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = s.slice(), N = W * H;
      for (let b = 0; b < (p.bands | 0); b++) {
        const y0 = Math.floor(r() * H), h = Math.max(2, Math.floor(r() * p.height / 100 * H));
        let sl = (r() * 2 - 1) * p.slant; if (Math.abs(sl) < 0.25) sl = sl < 0 ? -0.25 : 0.25;
        for (let y = y0; y < Math.min(H, y0 + h); y++) {
          const shift = Math.round(sl * (y - y0));
          for (let x = 0; x < W; x++) { let lin = (y * W + x + shift) % N; if (lin < 0) lin += N; copyPx(d, (y * W + x) * 3, s, lin * 3); }
        }
      }
      return d;
    }) },

  // ================= FILE MANGLING (stream; JPEG-safe) =================
  { id: 'wordpad', name: 'WordPad effect', group: 'mangle', kind: 'stream', len: true, hint: 'Open the image in a text editor and save it: line endings become CRLF (and BEL → space). Every insert shears the rest.',
    params: [{ k: 'mode', t: 'seg', label: 'Rewrite', opts: [['full', 'LF + CR + BEL'], ['lf', 'LF only']], def: 'full' }],
    apply(b, p, c) {
      const full = p.mode !== 'lf';
      let extra = 0;
      for (let i = c.s; i < c.e; i++) { const v = b[i]; if (v === 0x0A && (i === c.s || b[i - 1] !== 0x0D)) extra++; else if (full && v === 0x0D && (i + 1 >= c.e || b[i + 1] !== 0x0A)) extra++; }
      const o = new Uint8Array(b.length + extra); o.set(b.subarray(0, c.s)); let w = c.s;
      for (let i = c.s; i < c.e; i++) {
        const v = b[i];
        if (v === 0x0A && (i === c.s || b[i - 1] !== 0x0D)) { o[w++] = 0x0D; o[w++] = 0x0A; }
        else if (full && v === 0x0D && (i + 1 >= c.e || b[i + 1] !== 0x0A)) { o[w++] = 0x0D; o[w++] = 0x0A; }
        else o[w++] = full && v === 0x07 ? 0x20 : v;
      }
      o.set(b.subarray(c.e), w);
      return o;
    } },
  { id: 'textmangle', name: 'Text re-encode', group: 'mangle', kind: 'stream', len: true, hint: 'Latin-1 → UTF-8 doubles high bytes; bad UTF-8 → U+FFFD (EF BF BD); 7-bit strips the top bit like an ASCII-mode transfer.',
    params: [{ k: 'mode', t: 'seg', label: 'Mode', opts: [['latin1', 'Latin-1 → UTF-8'], ['replace', 'Bad UTF-8 → �'], ['ascii7', '7-bit']], def: 'latin1' },
      { k: 'rate', t: 'range', label: 'Rate', min: 1, max: 100, def: 20, fmt: pct, rnd: [2, 25] }],
    apply(b, p, c) {
      const r = c.rng, rate = p.rate / 100;
      if (p.mode === 'ascii7') { const o = b.slice(); for (let i = c.s; i < c.e; i++) if (o[i] & 0x80 && r() < rate) o[i] &= 0x7F; return o; }
      const out = []; for (let i = 0; i < c.s; i++) out.push(b[i]);
      if (p.mode === 'replace') {
        let i = c.s;
        while (i < c.e) {
          const v = b[i]; let n = v < 0x80 ? 0 : (v >> 5) === 6 ? 1 : (v >> 4) === 14 ? 2 : (v >> 3) === 30 ? 3 : -1;
          let okSeq = n >= 0 && i + n < c.e;
          for (let k = 1; okSeq && k <= n; k++) if ((b[i + k] >> 6) !== 2) okSeq = false;
          if (okSeq) { for (let k = 0; k <= n; k++) out.push(b[i + k]); i += n + 1; }
          else { if (r() < rate) out.push(0xEF, 0xBF, 0xBD); else out.push(v); i++; }
        }
      } else {
        for (let i = c.s; i < c.e; i++) { const v = b[i]; if (v >= 0x80 && r() < rate) out.push(0xC0 | (v >> 6), 0x80 | (v & 0x3F)); else out.push(v); }
      }
      for (let i = c.e; i < b.length; i++) out.push(b[i]);
      return Uint8Array.from(out);
    } },
  { id: 'endian', name: 'Endian swap', group: 'mangle', kind: 'stream', hint: 'Reverses the byte order of 16/32/64-bit words — misread multi-byte data.',
    params: [{ k: 'word', t: 'seg', label: 'Word', opts: [[2, '16-bit'], [4, '32-bit'], [8, '64-bit']], def: 2 },
      { k: 'every', t: 'range', label: 'Every Nth', min: 1, max: 16, def: 1, rnd: [1, 8] },
      { k: 'align', t: 'range', label: 'Align', min: 0, max: 7, def: 0, rnd: [0, 7] }],
    apply(b, p, c) {
      const o = b.slice(), w = +p.word || 2, ev = Math.max(1, p.every | 0);
      for (let i = c.s + (p.align | 0), k = 0; i + w <= c.e; i += w, k++) if (k % ev === 0) for (let q = 0; q < w; q++) o[i + q] = b[i + w - 1 - q];
      return o;
    } },
  { id: 'deinterleave', name: 'Deinterleave', group: 'mangle', kind: 'stream', hint: 'Rewrites interleaved bytes as planes (RRR…GGG…BBB) per window — ghost copies side by side. Interleave is the inverse.',
    params: [{ k: 'k', t: 'range', label: 'Planes', min: 2, max: 8, def: 3, rnd: [2, 6] },
      { k: 'win', t: 'range', label: 'Window', min: 0, max: 64, def: 1, fmt: v => (+v ? v + ' rows' : 'whole'), rnd: [0, 24] },
      { k: 'mode', t: 'seg', label: 'Mode', opts: [['de', 'Planar split'], ['inter', 'Interleave']], def: 'de' }],
    apply(b, p, c) {
      const o = b.slice(), K = Math.max(2, p.k | 0), rowB = c.stride || c.W * 3 || 1;
      const L = (p.win | 0) > 0 ? (p.win | 0) * rowB : c.e - c.s;
      for (let a = c.s; a < c.e; a += L) {
        const n = Math.min(L, c.e - a), start = new Array(K);
        let acc = 0; for (let q = 0; q < K; q++) { start[q] = acc; acc += Math.floor((n - q + K - 1) / K); }
        if (p.mode === 'inter') for (let j = 0; j < n; j++) o[a + j] = b[a + start[j % K] + Math.floor(j / K)];
        else for (let j = 0; j < n; j++) o[a + start[j % K] + Math.floor(j / K)] = b[a + j];
      }
      return o;
    } },
  { id: 'burst', name: 'Burst errors', group: 'mangle', kind: 'stream', hint: 'Gilbert–Elliott channel: errors arrive in clustered bursts like a scratched disc or bad network link.',
    params: [{ k: 'rate', t: 'range', label: 'Bursts', min: 0, max: 100, def: 30, fmt: v => { const n = Math.pow(10, v / 25); return (n < 10 ? n.toFixed(1) : Math.round(n)) + '/MB'; }, rnd: [10, 50] },
      { k: 'len', t: 'range', label: 'Length', min: 1, max: 4000, def: 300, fmt: v => v + ' B', rnd: [20, 1500] },
      { k: 'dens', t: 'range', label: 'Hit density', min: 5, max: 100, def: 50, fmt: pct, rnd: [10, 80] },
      { k: 'type', t: 'seg', label: 'Error', opts: [['rand', 'Random'], ['flip', 'Bit flip'], ['zero', 'Zero'], ['stuck', 'Stuck']], def: 'rand' }],
    apply(b, p, c) {
      const o = b.slice(), r = c.rng, pE = Math.pow(10, -6 + p.rate / 25), dens = p.dens / 100, L = Math.max(1, p.len);
      let rem = 0;
      for (let i = c.s; i < c.e; i++) {
        if (rem <= 0) { if (r() >= pE) continue; rem = Math.max(1, Math.round(-L * Math.log(1 - r()))); }
        rem--;
        if (r() >= dens) continue;
        if (p.type === 'flip') o[i] ^= 1 << Math.floor(r() * 8);
        else if (p.type === 'zero') o[i] = 0;
        else if (p.type === 'stuck') o[i] = i > c.s ? o[i - 1] : o[i];
        else o[i] = (r() * 256) | 0;
      }
      return o;
    } },
];
