// Glitch batch 4 (3.9.0): effects that break the image in a space the others don't touch —
// a space-filling path, the raw pixel format / memory layout, the frequency spectrum,
// the wavelet pyramid, and an NTSC composite signal.
// All are pixel kernels on display-order RGB via art(); pure and Node-testable.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, copyPx } from './art.js?v=3.13.0';

const pct = v => v + '%';
const px = v => v + ' px';
const deg = v => v + '°';

// ===================================================================== paths
/** Pixel indices of a W×H image in the order a space-filling path visits them. */
export function pathOrder(kind, W, H) {
  const N = W * H, ord = new Int32Array(N);
  let k = 0;
  if (kind === 'hilbert' || kind === 'morton') {
    let P = 1; while (P < Math.max(W, H)) P <<= 1;
    const PP = P * P;
    for (let d = 0; d < PP && k < N; d++) {
      let x = 0, y = 0;
      if (kind === 'morton') {
        for (let b = 0, t = d; t; b++, t >>>= 2) { x |= (t & 1) << b; y |= ((t >>> 1) & 1) << b; }
      } else {
        for (let s = 1, t = d; s < P; s <<= 1, t = Math.floor(t / 4)) {
          const rx = 1 & (t >> 1), ry = 1 & (t ^ rx);
          if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } const tmp = x; x = y; y = tmp; }
          x += s * rx; y += s * ry;
        }
      }
      if (x < W && y < H) ord[k++] = y * W + x;
    }
  } else if (kind === 'spiral') {
    let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
    while (x0 <= x1 && y0 <= y1) {
      for (let x = x0; x <= x1; x++) ord[k++] = y0 * W + x;
      for (let y = y0 + 1; y <= y1; y++) ord[k++] = y * W + x1;
      if (y0 < y1) for (let x = x1 - 1; x >= x0; x--) ord[k++] = y1 * W + x;
      if (x0 < x1) for (let y = y1 - 1; y > y0; y--) ord[k++] = y * W + x0;
      x0++; y0++; x1--; y1--;
    }
  } else if (kind === 'zigzag') {   // the JPEG coefficient scan, over the whole image
    for (let s = 0; s < W + H - 1; s++) {
      const lo = Math.max(0, s - W + 1), hi = Math.min(s, H - 1);
      if (s & 1) for (let y = lo; y <= hi; y++) ord[k++] = y * W + (s - y);
      else for (let y = hi; y >= lo; y--) ord[k++] = y * W + (s - y);
    }
  } else {   // snake: rows, every other one reversed
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ord[k++] = y * W + ((y & 1) ? W - 1 - x : x);
  }
  return ord;
}

// ===================================================================== raw formats
const FORMATS = { rgb: 3, rgba: 4, rgb565: 2, yuyv: 2, gray: 1, nib4: 0.5 };
/** Pixel number that output (x, y) reads from, for a memory layout with row width Wr. */
function layoutIndex(layout, x, y, Wr) {
  if (layout === 'tiled') { const tw = Math.ceil(Wr / 8); return ((y >> 3) * tw + (x >> 3)) * 64 + (y & 7) * 8 + (x & 7); }
  if (layout === 'swizzle') {   // GPU-style: 32×32 tiles, Morton order inside each
    const tw = Math.ceil(Wr / 32); let m = 0;
    for (let b = 0; b < 5; b++) m |= (((x >> b) & 1) << (2 * b)) | (((y >> b) & 1) << (2 * b + 1));
    return ((y >> 5) * tw + (x >> 5)) * 1024 + m;
  }
  return y * Wr + x;
}

// ===================================================================== FFT
function fft1(re, im, n, inv) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const p = i + k, q = p + h, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
/** In-place 2D FFT of P×Q (both powers of two) arrays. */
export function fft2(re, im, P, Q, inv) {
  const r = new Float64Array(Math.max(P, Q)), i = new Float64Array(Math.max(P, Q));
  for (let y = 0; y < Q; y++) { const o = y * P; fft1(re.subarray(o, o + P), im.subarray(o, o + P), P, inv); }
  for (let x = 0; x < P; x++) {
    for (let y = 0; y < Q; y++) { r[y] = re[y * P + x]; i[y] = im[y * P + x]; }
    fft1(r, i, Q, inv);
    for (let y = 0; y < Q; y++) { re[y * P + x] = r[y]; im[y * P + x] = i[y]; }
  }
}
const pow2 = n => { let p = 1; while (p < n) p <<= 1; return p; };

// ===================================================================== wavelets
// Lifting on a strided line of n samples (n even). 'haar' or '53' (CDF 5/3, as in lossless JPEG 2000).
function liftF(a, o, st, n, kind, t) {
  const h = n >> 1;
  for (let i = 0; i < h; i++) { t[i] = a[o + 2 * i * st]; t[h + i] = a[o + (2 * i + 1) * st]; }
  if (kind === 'haar') for (let i = 0; i < h; i++) { t[h + i] -= t[i]; t[i] += t[h + i] / 2; }
  else {
    for (let i = 0; i < h; i++) t[h + i] -= (t[i] + t[Math.min(h - 1, i + 1)]) / 2;
    for (let i = 0; i < h; i++) t[i] += (t[h + Math.max(0, i - 1)] + t[h + i]) / 4;
  }
  for (let i = 0; i < n; i++) a[o + i * st] = t[i];
}
function liftI(a, o, st, n, kind, t) {
  const h = n >> 1;
  for (let i = 0; i < n; i++) t[i] = a[o + i * st];
  if (kind === 'haar') for (let i = 0; i < h; i++) { t[i] -= t[h + i] / 2; t[h + i] += t[i]; }
  else {
    for (let i = 0; i < h; i++) t[i] -= (t[h + Math.max(0, i - 1)] + t[h + i]) / 4;
    for (let i = 0; i < h; i++) t[h + i] += (t[i] + t[Math.min(h - 1, i + 1)]) / 2;
  }
  for (let i = 0; i < h; i++) { a[o + 2 * i * st] = t[i]; a[o + (2 * i + 1) * st] = t[h + i]; }
}
/** Multi-level 2D wavelet transform of a P×Q plane (Mallat layout), forward or inverse. */
export function dwt2(a, P, Q, levels, kind, inv) {
  const t = new Float64Array(Math.max(P, Q));
  const sizes = []; let w = P, h = Q;
  for (let l = 0; l < levels && w >= 2 && h >= 2; l++) { sizes.push([w, h]); w >>= 1; h >>= 1; }
  if (!inv) for (const [w, h] of sizes) { for (let y = 0; y < h; y++) liftF(a, y * P, 1, w, kind, t); for (let x = 0; x < w; x++) liftF(a, x, P, h, kind, t); }
  else for (const [w, h] of sizes.slice().reverse()) { for (let x = 0; x < w; x++) liftI(a, x, P, h, kind, t); for (let y = 0; y < h; y++) liftI(a, y * P, 1, w, kind, t); }
  return sizes.length;
}

// ===================================================================== NTSC
const toYIQ = (R, G, B) => [0.299 * R + 0.587 * G + 0.114 * B, 0.5959 * R - 0.2746 * G - 0.3213 * B, 0.2115 * R - 0.5227 * G + 0.3112 * B];
function boxH(src, dst, n, r) {   // running mean of radius r (r=0 copies)
  if (r < 1) { dst.set(src); return; }
  let acc = 0; const w = 2 * r + 1, at = i => src[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let i = -r; i <= r; i++) acc += at(i);
  for (let i = 0; i < n; i++) { dst[i] = acc / w; acc += at(i + r + 1) - at(i - r); }
}

// ===================================================================== effects
export const MORE_EFFECTS = [
  { id: 'pathscramble', name: 'Path scramble', group: 'displace', kind: 'pixel', hint: 'Lays the pixels out along a space-filling path — Hilbert curve, Z-order, spiral, snake or zigzag — and glitches runs of that path: shifting, reversing, sorting or smearing them. The damage follows the path, so it comes out as recursive mazes, nested squares or rings instead of rows.',
    params: [{ k: 'path', t: 'select', label: 'Path', opts: [['hilbert', 'Hilbert curve'], ['morton', 'Z-order'], ['spiral', 'Spiral'], ['zigzag', 'Zigzag'], ['snake', 'Snake']], def: 'hilbert' },
      { k: 'op', t: 'select', label: 'Glitch', opts: [['shift', 'Shift runs'], ['reverse', 'Reverse runs'], ['sort', 'Sort runs'], ['smear', 'Smear'], ['swap', 'Swap runs']], def: 'shift' },
      { k: 'runs', t: 'range', label: 'Runs', min: 1, max: 80, def: 14, rnd: [3, 40] },
      { k: 'len', t: 'range', label: 'Run length', min: 0.1, max: 50, step: 0.1, def: 4, fmt: pct, rnd: [0.5, 15] },
      { k: 'amt', t: 'range', label: 'Amount', min: 1, max: 20000, def: 900, rnd: [40, 6000] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, ord = pathOrder(p.path, W, H), d = s.slice();
      const L = Math.max(2, Math.round(N * p.len / 100)), amt = Math.max(1, p.amt | 0);
      const buf = new Uint8ClampedArray(Math.min(L, N) * 3), buf2 = new Uint8ClampedArray(buf.length), key = new Uint8Array(Math.min(L, N)), cnt = new Uint32Array(257);
      // runs apply one after another to the current image, so overlapping runs keep moving pixels instead of duplicating them
      const grab = (st, n, into) => { for (let k = 0; k < n; k++) copyPx(into, k * 3, d, ord[st + k] * 3); };
      for (let q = 0; q < (p.runs | 0); q++) {
        const st = Math.floor(r() * N), n = Math.min(L, N - st); if (n < 2) continue;
        if (p.op === 'swap') {   // with a non-overlapping run elsewhere on the path
          if (N < 2 * n) continue;
          let o = Math.floor(r() * (N - 2 * n + 1)); if (o + n > st) o += n + Math.max(0, st - o);   // skip past this run
          if (o + n > N || (o < st + n && st < o + n)) continue;
          grab(st, n, buf); grab(o, n, buf2);
          for (let k = 0; k < n; k++) { copyPx(d, ord[st + k] * 3, buf2, k * 3); copyPx(d, ord[o + k] * 3, buf, k * 3); }
          continue;
        }
        grab(st, n, buf);
        if (p.op === 'shift') { const sh = amt % n; for (let k = 0; k < n; k++) copyPx(d, ord[st + k] * 3, buf, ((k + sh) % n) * 3); }
        else if (p.op === 'reverse') for (let k = 0; k < n; k++) copyPx(d, ord[st + k] * 3, buf, (n - 1 - k) * 3);
        else if (p.op === 'sort') {   // stable counting sort on 8-bit luma: O(n), fine for runs of a million pixels
          cnt.fill(0);
          for (let k = 0; k < n; k++) { key[k] = Math.round(lumAt(buf, k * 3)); cnt[key[k] + 1]++; }
          for (let v = 0; v < 256; v++) cnt[v + 1] += cnt[v];
          for (let k = 0; k < n; k++) copyPx(d, ord[st + cnt[key[k]]++] * 3, buf, k * 3);
        } else { const hold = Math.max(2, Math.min(n, amt)); for (let k = 0; k < n; k++) copyPx(d, ord[st + k] * 3, buf, (k - (k % hold)) * 3); }
      }
      return d;
    }) },

  { id: 'rawmisread', name: 'Raw misread', group: 'mangle', kind: 'pixel', hint: 'The pixel bytes read back as the wrong raw format — 16-bit RGB565, RGBA, YUV 4:2:2, 8-bit grey, 4-bit — and/or the wrong memory layout: 8×8 tiles or GPU swizzle (Morton order in 32×32 tiles). Row width and byte offset throw it out of line further. RGB + Linear + 0 + 0 is the untouched image.',
    params: [{ k: 'format', t: 'select', label: 'Read as', opts: [['rgb565', 'RGB565 (16-bit)'], ['rgba', 'RGBA (32-bit)'], ['yuyv', 'YUV 4:2:2'], ['gray', 'Grey 8-bit'], ['nib4', 'Grey 4-bit'], ['rgb', 'RGB (24-bit)']], def: 'rgb565' },
      { k: 'layout', t: 'select', label: 'Layout', opts: [['linear', 'Linear rows'], ['tiled', '8×8 tiles'], ['swizzle', 'GPU swizzle']], def: 'linear' },
      { k: 'dw', t: 'range', label: 'Row width', min: -64, max: 64, def: 0, fmt: v => (v > 0 ? '+' : '') + v + ' px', rnd: [-12, 12] },
      { k: 'offset', t: 'range', label: 'Byte offset', min: 0, max: 15, def: 0, rnd: [0, 7] }],
    apply: art((s, p, c, W, H) => {
      const L = s.length, bpp = FORMATS[p.format] || 3, Wr = Math.max(1, W + (p.dw | 0)), off = p.offset | 0, d = new Uint8ClampedArray(L);
      const at = i => s[((i % L) + L) % L];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const k = layoutIndex(p.layout, x, y, Wr), o = (y * W + x) * 3;
        if (p.format === 'nib4') { const b = at(off + (k >> 1)), v = ((k & 1) ? b & 15 : b >> 4) * 17; d[o] = d[o + 1] = d[o + 2] = v; continue; }
        const i = off + k * bpp;
        if (p.format === 'rgb565') { const v = at(i) | (at(i + 1) << 8); d[o] = ((v >> 11) & 31) * 255 / 31; d[o + 1] = ((v >> 5) & 63) * 255 / 63; d[o + 2] = (v & 31) * 255 / 31; }
        else if (p.format === 'yuyv') {   // Y0 U Y1 V — two pixels share one U/V pair
          const pr = off + (k >> 1) * 4, Y = at(pr + ((k & 1) ? 2 : 0)), U = at(pr + 1) - 128, V = at(pr + 3) - 128;
          d[o] = Y + 1.402 * V; d[o + 1] = Y - 0.344 * U - 0.714 * V; d[o + 2] = Y + 1.772 * U;
        } else if (p.format === 'gray') { d[o] = d[o + 1] = d[o + 2] = at(i); }
        else { d[o] = at(i); d[o + 1] = at(i + 1); d[o + 2] = at(i + 2); }   // rgb / rgba (alpha skipped)
      }
      return d;
    }) },

  { id: 'fftglitch', name: 'Spectrum glitch', group: 'signal', kind: 'pixel', hint: 'Breaks the image in the frequency domain (2D FFT): scramble phases (shapes dissolve into their own texture), shift the spectrum (moiré waves), notch a band (ringing halos), posterize magnitudes (structured noise), or keep A’s magnitudes with Image B’s phases — B’s shapes rebuilt from A’s textures.',
    usesB: p => p.mode === 'phaseb',
    params: [{ k: 'mode', t: 'select', label: 'Glitch', opts: [['phase', 'Scramble phase'], ['shift', 'Shift spectrum'], ['notch', 'Notch band'], ['quant', 'Posterize magnitude'], ['phaseb', 'Phase from Image B']], def: 'phase' },
      { k: 'amt', t: 'range', label: 'Amount', min: 0, max: 100, def: 35, fmt: pct, rnd: [10, 80] },
      { k: 'band', t: 'range', label: 'Frequency', min: 0, max: 100, def: 30, fmt: pct, rnd: [3, 70] },
      { k: 'chan', t: 'seg', label: 'Channels', opts: [['same', 'Together'], ['split', 'Separately']], def: 'split' }],
    apply: art((s, p, c, W, H) => {
      const P = pow2(W), Q = pow2(H), M = P * Q, r = c.rng, amt = p.amt / 100, band = p.band / 100;
      const B = p.mode === 'phaseb' && c.partner && c.partner.length === s.length ? c.partner : null;
      const d = new Uint8ClampedArray(s.length);
      const re = new Float64Array(M), im = new Float64Array(M), bre = new Float64Array(B ? M : 0), bim = new Float64Array(B ? M : 0);
      const load = (src, ch, R, I) => { R.fill(0); I.fill(0); for (let y = 0; y < Q; y++) for (let x = 0; x < P; x++) R[y * P + x] = src[(mir(y, H) * W + mir(x, W)) * 3 + ch]; };
      const rnd = [r(), r(), r(), r()];
      let shared = null;
      for (let ch = 0; ch < 3; ch++) {
        load(s, ch, re, im); fft2(re, im, P, Q, false);
        const seed = p.chan === 'same' ? 0 : ch;
        if (p.mode === 'phase') {
          // random phase offsets, odd-symmetric (φ(−f) = −φ(f)) so the spectrum stays Hermitian and the image stays real
          if (!shared || p.chan !== 'same') {
            shared = { c: new Float32Array(M), s: new Float32Array(M) };
            let z = (Math.floor(rnd[0] * 1e9) + seed * 7919) >>> 0;
            for (let y = 0; y < Q; y++) for (let x = 0; x < P; x++) {
              const k = y * P + x, j = ((Q - y) % Q) * P + (P - x) % P;
              if (j < k) continue;
              let ph = 0; if (j !== k) { z = (z * 1664525 + 1013904223) >>> 0; ph = (z / 4294967296 * 2 - 1) * Math.PI * amt; }
              shared.c[k] = shared.c[j] = Math.cos(ph); shared.s[k] = Math.sin(ph); shared.s[j] = -shared.s[k];
            }
          }
          for (let k = 1; k < M; k++) { const cr = shared.c[k], si = shared.s[k], a = re[k], b = im[k]; re[k] = a * cr - b * si; im[k] = a * si + b * cr; }
        } else if (p.mode === 'shift') {
          const sx = Math.round((rnd[1] * 2 - 1) * amt * P * 0.08) + (p.chan === 'split' && amt > 0 ? ch * 2 : 0), sy = Math.round((rnd[2] * 2 - 1) * amt * Q * 0.08);
          const R = re.slice(), I = im.slice();
          for (let y = 0; y < Q; y++) for (let x = 0; x < P; x++) { if (!x && !y) continue; const j = ((y - sy + Q) % Q) * P + ((x - sx + P) % P); if (!j) continue; re[y * P + x] = R[j]; im[y * P + x] = I[j]; }
        } else if (p.mode === 'notch' || p.mode === 'quant') {
          const f0 = band * (p.chan === 'split' ? 1 + (ch - 1) * 0.08 : 1), w = 0.02 + amt * 0.2;
          let mx = 0; if (p.mode === 'quant') { for (let k = 1; k < M; k++) { const v = re[k] * re[k] + im[k] * im[k]; if (v > mx) mx = v; } mx = Math.sqrt(mx); }
          const step = mx * (0.0005 + amt * amt * 0.05);
          for (let y = 0; y < Q; y++) for (let x = 0; x < P; x++) {
            const k = y * P + x; if (!k) continue;
            if (p.mode === 'notch') {
              const fx = (x <= P / 2 ? x : P - x) / (P / 2), fy = (y <= Q / 2 ? y : Q - y) / (Q / 2), f = Math.hypot(fx, fy) / Math.SQRT2;
              if (Math.abs(f - f0) < w) { re[k] = 0; im[k] = 0; }
            } else { const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); if (m > 0) { const q = Math.round(m / step) * step; re[k] *= q / m; im[k] *= q / m; } }
          }
        } else if (B) {
          load(B, ch, bre, bim); fft2(bre, bim, P, Q, false);
          for (let k = 1; k < M; k++) {
            const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]), a0 = Math.atan2(im[k], re[k]), a1 = Math.atan2(bim[k], bre[k]);
            const a = a0 + amt * Math.atan2(Math.sin(a1 - a0), Math.cos(a1 - a0));
            re[k] = m * Math.cos(a); im[k] = m * Math.sin(a);
          }
        }
        fft2(re, im, P, Q, true);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[(y * W + x) * 3 + ch] = re[y * P + x];
      }
      return d;
    }) },

  { id: 'wavelet', name: 'Wavelet glitch', group: 'codec', kind: 'pixel', hint: 'JPEG 2000-style breakage: a multi-level wavelet transform whose detail bands get crushed, dropped, shifted out of place, swapped (horizontal ↔ vertical detail) or hit by bit errors — staircase blocks and misplaced edges at every scale at once. Haar is blocky; 5/3 (the JPEG 2000 wavelet) is smoother.',
    params: [{ k: 'mode', t: 'select', label: 'Glitch', opts: [['quant', 'Crush details'], ['drop', 'Drop fine levels'], ['shift', 'Shift bands'], ['swap', 'Swap H ↔ V'], ['noise', 'Bit errors']], def: 'shift' },
      { k: 'amt', t: 'range', label: 'Amount', min: 0, max: 100, def: 40, fmt: pct, rnd: [15, 90] },
      { k: 'levels', t: 'range', label: 'Levels', min: 1, max: 7, def: 5, rnd: [3, 7] },
      { k: 'wave', t: 'seg', label: 'Wavelet', opts: [['haar', 'Haar'], ['53', '5/3']], def: 'haar' }],
    apply: art((s, p, c, W, H) => {
      const lv = Math.max(1, p.levels | 0), m = 1 << lv, P = Math.ceil(W / m) * m, Q = Math.ceil(H / m) * m, r = c.rng, amt = p.amt / 100;
      const a = new Float64Array(P * Q), d = new Uint8ClampedArray(s.length);
      const plan = [];   // random choices shared by the three channels, so colour stays together
      for (let l = 0; l < lv; l++) plan.push({ dx: Math.round((r() * 2 - 1) * 8), dy: Math.round((r() * 2 - 1) * 8), swap: r() < amt, seed: (r() * 4294967296) >>> 0 });
      for (let ch = 0; ch < 3; ch++) {
        for (let y = 0; y < Q; y++) for (let x = 0; x < P; x++) a[y * P + x] = s[(mir(y, H) * W + mir(x, W)) * 3 + ch];
        const n = dwt2(a, P, Q, lv, p.wave, false);
        let w = P, h = Q;
        for (let l = 0; l < n; l++) {
          const hw = w >> 1, hh = h >> 1, pl = plan[l];
          const bands = [[hw, 0], [0, hh], [hw, hh]];   // HL, LH, HH at this level
          if (p.mode === 'swap' && pl.swap) for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) { const i = y * P + hw + x, j = (hh + y) * P + x, t = a[i]; a[i] = a[j]; a[j] = t; }
          for (const [bx, by] of bands) {
            if (p.mode === 'quant' && amt > 0) { const st = 1 + amt * amt * 90 * (l + 1); for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) { const i = (by + y) * P + bx + x; a[i] = Math.round(a[i] / st) * st; } }
            else if (p.mode === 'drop') { if (l < Math.round(amt * n)) for (let y = 0; y < hh; y++) a.fill(0, (by + y) * P + bx, (by + y) * P + bx + hw); }
            else if (p.mode === 'shift' && amt > 0) {
              const sx = Math.round(pl.dx * amt * (hw / 16 + 1)), sy = Math.round(pl.dy * amt * (hh / 16 + 1)), tmp = new Float64Array(hw * hh);
              for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) tmp[y * hw + x] = a[(by + y) * P + bx + x];
              for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) a[(by + y) * P + bx + x] = tmp[(((y - sy) % hh + hh) % hh) * hw + (((x - sx) % hw + hw) % hw)];
            } else if (p.mode === 'noise' && amt > 0) {
              let z = (pl.seed + bx * 31 + by * 17) >>> 0;
              for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) { z = (z * 1664525 + 1013904223) >>> 0; if (z / 4294967296 < amt * 0.03) { z = (z * 1664525 + 1013904223) >>> 0; a[(by + y) * P + bx + x] += (z / 4294967296 * 2 - 1) * 255 * (0.5 + amt); } }
            }
          }
          w = hw; h = hh;
        }
        dwt2(a, P, Q, n, p.wave, true);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[(y * W + x) * 3 + ch] = Math.round(a[y * P + x]);
      }
      return d;
    }) },

  { id: 'ntsc', name: 'NTSC composite', group: 'signal', kind: 'pixel', hint: 'A real composite-video round trip: brightness and colour are mixed onto one signal with a colour subcarrier, then separated again. Fine detail leaks into colour as rainbows (cross-colour), colour edges crawl with dots, colour smears with a narrow chroma band. Notch = cheap set, Comb = better TV (dot crawl on colour edges), Raw = no separation at all.',
    params: [{ k: 'res', t: 'range', label: 'Width', min: 160, max: 1600, step: 10, def: 640, fmt: px, rnd: [240, 900] },
      { k: 'filter', t: 'select', label: 'Decoder', opts: [['notch', 'Notch filter'], ['comb', 'Comb filter'], ['raw', 'Raw (no filter)']], def: 'notch' },
      { k: 'cbw', t: 'range', label: 'Chroma', min: 1, max: 40, def: 6, fmt: px, rnd: [2, 20] },
      { k: 'sat', t: 'range', label: 'Saturation', min: 0, max: 250, def: 120, fmt: pct, rnd: [80, 200] },
      { k: 'hue', t: 'range', label: 'Hue error', min: -180, max: 180, def: 0, fmt: deg, rnd: [-30, 30] },
      { k: 'noise', t: 'range', label: 'Noise', min: 0, max: 100, def: 8, fmt: pct, rnd: [0, 40] },
      { k: 'ghost', t: 'range', label: 'Ghost', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 50] }],
    apply: art((s, p, c, W, H) => {
      const Ws = Math.max(16, p.res | 0), r = c.rng, d = new Uint8ClampedArray(s.length), cbw = Math.max(1, p.cbw | 0);
      const sat = p.sat / 100, he = p.hue * Math.PI / 180, nz = p.noise / 100 * 0.12, gh = p.ghost / 100 * 0.6, gd = Math.max(2, Math.round(Ws / 40));
      const cs = new Float64Array(Ws), prev = new Float64Array(Ws), Yd = new Float64Array(Ws), C = new Float64Array(Ws);
      const iD = new Float64Array(Ws), qD = new Float64Array(Ws), iF = new Float64Array(Ws), qF = new Float64Array(Ws);
      const cosT = new Float64Array(Ws * 2), sinT = new Float64Array(Ws * 2);   // per line parity: subcarrier at 4 samples / cycle, 180° per line
      for (let par = 0; par < 2; par++) for (let x = 0; x < Ws; x++) { const ph = Math.PI / 2 * x + par * Math.PI; cosT[par * Ws + x] = Math.cos(ph); sinT[par * Ws + x] = Math.sin(ph); }
      const line = new Float64Array(Ws * 3);
      for (let y = 0; y < H; y++) {
        const par = y & 1, co = par * Ws;
        // encode: resample the row to Ws samples, YIQ → composite
        for (let x = 0; x < Ws; x++) {
          const fx = (x + 0.5) * W / Ws - 0.5, x0 = Math.max(0, Math.min(W - 1, Math.floor(fx))), x1 = Math.min(W - 1, x0 + 1), t = Math.max(0, Math.min(1, fx - x0));
          const a = (y * W + x0) * 3, b = (y * W + x1) * 3;
          const [Y, I, Q] = toYIQ((s[a] + (s[b] - s[a]) * t) / 255, (s[a + 1] + (s[b + 1] - s[a + 1]) * t) / 255, (s[a + 2] + (s[b + 2] - s[a + 2]) * t) / 255);
          cs[x] = Y + I * cosT[co + x] + Q * sinT[co + x] + (nz ? (r() * 2 - 1) * nz : 0);
        }
        if (gh) for (let x = Ws - 1; x >= gd; x--) cs[x] += gh * (cs[x - gd] - 0.3);
        // decode: separate luma and chroma
        if (p.filter === 'comb' && y > 0) for (let x = 0; x < Ws; x++) { Yd[x] = (cs[x] + prev[x]) / 2; C[x] = (cs[x] - prev[x]) / 2; }
        else {
          for (let x = 0; x < Ws; x++) { const g = i => cs[i < 0 ? 0 : i >= Ws ? Ws - 1 : i]; Yd[x] = (g(x - 2) / 2 + g(x - 1) + g(x) + g(x + 1) + g(x + 2) / 2) / 4; }
          for (let x = 0; x < Ws; x++) C[x] = cs[x] - Yd[x];
          if (p.filter === 'raw') Yd.set(cs);
        }
        prev.set(cs);
        const ch = Math.cos(he), sh = Math.sin(he);
        for (let x = 0; x < Ws; x++) { iD[x] = 2 * C[x] * cosT[co + x]; qD[x] = 2 * C[x] * sinT[co + x]; }
        boxH(iD, iF, Ws, cbw); boxH(qD, qF, Ws, cbw);
        for (let x = 0; x < Ws; x++) {
          const I = (iF[x] * ch - qF[x] * sh) * sat, Q = (iF[x] * sh + qF[x] * ch) * sat, Y = Yd[x];
          line[x * 3] = (Y + 0.956 * I + 0.619 * Q) * 255; line[x * 3 + 1] = (Y - 0.272 * I - 0.647 * Q) * 255; line[x * 3 + 2] = (Y - 1.106 * I + 1.703 * Q) * 255;
        }
        // back to the image's width
        for (let x = 0; x < W; x++) {
          const fx = (x + 0.5) * Ws / W - 0.5, x0 = Math.max(0, Math.min(Ws - 1, Math.floor(fx))), x1 = Math.min(Ws - 1, x0 + 1), t = Math.max(0, Math.min(1, fx - x0)), o = (y * W + x) * 3;
          for (let k = 0; k < 3; k++) d[o + k] = line[x0 * 3 + k] + (line[x1 * 3 + k] - line[x0 * 3 + k]) * t;
        }
      }
      return d;
    }) },
];
