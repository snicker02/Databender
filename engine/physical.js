// Physical glitches (3.10.0): what happens to an image before it is a file or after it leaves the screen.
//   Sensor   — rolling shutter, CCD smear & blooming, sensor noise & hot pixels, lens aberration
//   Analog   — film damage, light leaks, photocopy generations, risograph misregistration, fax
//   Feedback — video feedback loops, Droste recursion (straight or Escher spiral)
// All are pixel kernels on display-order RGB via art(); pure and Node-testable.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, boxBlur } from './art.js?v=3.11.0';

const pct = v => v + '%';
const px = v => v + ' px';
const deg = v => v + '°';
const hex = h => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
const gauss = r => (r() + r() + r() - 1.5) * 2;   // ~N(0, 1), cheap and seedable

/** Bilinear sample into d[o..o+2]; edge: 'black' | 'mirror' | 'wrap' (anything else clamps). Allocation-free. */
export function sample(s, W, H, x, y, edge, d, o) {
  if (edge === 'black' && (x < -0.5 || y < -0.5 || x > W - 0.5 || y > H - 0.5)) { d[o] = d[o + 1] = d[o + 2] = 0; return; }
  const fx = Math.floor(x), fy = Math.floor(y), tx = x - fx, ty = y - fy;
  let x0, x1, y0, y1;
  if (edge === 'wrap') { x0 = ((fx % W) + W) % W; x1 = (x0 + 1) % W; y0 = ((fy % H) + H) % H; y1 = (y0 + 1) % H; }
  else if (edge === 'mirror') { x0 = mir(fx, W); x1 = mir(fx + 1, W); y0 = mir(fy, H); y1 = mir(fy + 1, H); }
  else { x0 = fx < 0 ? 0 : fx > W - 1 ? W - 1 : fx; x1 = fx + 1 < 0 ? 0 : fx + 1 > W - 1 ? W - 1 : fx + 1; y0 = fy < 0 ? 0 : fy > H - 1 ? H - 1 : fy; y1 = fy + 1 < 0 ? 0 : fy + 1 > H - 1 ? H - 1 : fy + 1; }
  const a = (y0 * W + x0) * 3, b = (y0 * W + x1) * 3, c = (y1 * W + x0) * 3, e = (y1 * W + x1) * 3, u = 1 - tx, v = 1 - ty;
  d[o] = (s[a] * u + s[b] * tx) * v + (s[c] * u + s[e] * tx) * ty;
  d[o + 1] = (s[a + 1] * u + s[b + 1] * tx) * v + (s[c + 1] * u + s[e + 1] * tx) * ty;
  d[o + 2] = (s[a + 2] * u + s[b + 2] * tx) * v + (s[c + 2] * u + s[e + 2] * tx) * ty;
}
/** The standard luminance-preserving hue-rotate matrix (as CSS / SVG feColorMatrix). */
export function hueMatrix(degs) {
  const a = degs * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072];
}
const INKS = {
  pinkteal: ['ff48b0', '00838a'], blueorange: ['3255a4', 'ff6c2f'], redblue: ['ff665e', '0078bf'],
  cmy: ['ff48b0', 'ffe800', '0078bf'], greenpurple: ['00a95c', '765ba7'], mono: ['1a1a1a'],
};
const PAPER = { cream: 'f4efe1', white: 'fbfbf8', kraft: 'c9ac82', pink: 'f6d8dc' };

export const PHYSICAL_EFFECTS = [
  // ================================================================ SENSOR
  { id: 'rollshutter', name: 'Rolling shutter', group: 'sensor', kind: 'pixel', hint: 'A CMOS sensor reads rows one after another, so anything that moves during the read bends: skew leans the frame (a fast pan), wobble is the jello of a shaky camera, stretch squashes or stretches it vertically, and a flash band is a flash that only caught part of the read.',
    params: [{ k: 'skew', t: 'range', label: 'Skew', min: -400, max: 400, def: 120, fmt: px, rnd: [-250, 250] },
      { k: 'wobble', t: 'range', label: 'Wobble', min: 0, max: 60, def: 6, fmt: px, rnd: [0, 25] },
      { k: 'period', t: 'range', label: 'Period', min: 10, max: 600, def: 120, fmt: px, rnd: [30, 300] },
      { k: 'stretch', t: 'range', label: 'Stretch', min: -50, max: 50, def: 0, fmt: pct, rnd: [-20, 20] },
      { k: 'flash', t: 'range', label: 'Flash band', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 60] },
      { k: 'band', t: 'range', label: 'Band at', min: 0, max: 100, def: 40, fmt: pct, rnd: [0, 85] }],
    apply: art((s, p, c, W, H) => {
      const d = new Uint8ClampedArray(s.length), ph = c.rng() * 6.283, st = p.stretch / 100, fl = p.flash / 100;
      const b0 = p.band / 100 * H, bh = H * 0.18, tmp = new Float32Array(3);
      for (let y = 0; y < H; y++) {
        const t = H > 1 ? y / (H - 1) : 0, dx = p.skew * (t - 0.5) + p.wobble * Math.sin(y / p.period * 6.283 + ph);
        const sy = (y - H / 2) * (1 + st) + H / 2;
        const lit = fl ? fl * Math.max(0, Math.min(1, Math.min(y - b0, b0 + bh - y) / (bh * 0.15))) : 0;
        for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 3; sample(s, W, H, x - dx, sy, 'mirror', tmp, 0);
          for (let k = 0; k < 3; k++) d[o + k] = tmp[k] + (255 - tmp[k]) * lit * 0.85;
        }
      }
      return d;
    }) },

  { id: 'ccdsmear', name: 'CCD smear', group: 'sensor', kind: 'pixel', hint: 'An old CCD sensor overloaded by bright light: highlights bleed into a streak down their whole column (smear) and charge spills over to neighbouring pixels (blooming). Threshold sets what counts as too bright.',
    params: [{ k: 'thresh', t: 'range', label: 'Threshold', min: 100, max: 254, def: 225, rnd: [170, 245] },
      { k: 'smear', t: 'range', label: 'Smear', min: 0, max: 100, def: 60, fmt: pct, rnd: [20, 100] },
      { k: 'bloom', t: 'range', label: 'Bloom', min: 0, max: 300, def: 40, fmt: px, rnd: [5, 160] },
      { k: 'dir', t: 'seg', label: 'Direction', opts: [['v', 'Vertical'], ['h', 'Horizontal']], def: 'v' },
      { k: 'tint', t: 'select', label: 'Colour', opts: [['white', 'White'], ['magenta', 'Magenta'], ['source', 'Source colour']], def: 'white' }],
    apply: art((s, p, c, W, H) => {
      const v = p.dir !== 'h', A = v ? W : H, B = v ? H : W, th = p.thresh, span = Math.max(1, 255 - th), N = W * H;
      const ex = new Float32Array(N), d = new Uint8ClampedArray(s.length);
      for (let i = 0; i < N; i++) ex[i] = Math.max(0, lumAt(s, i * 3) - th) / span;
      const at = (a, b) => (v ? b * W + a : a * W + b);   // a: column (vertical) / row (horizontal), b: along the streak
      const add = new Float32Array(N), k = p.bloom > 0 ? Math.exp(-1 / p.bloom) : 0, line = new Float32Array(B);
      const col = new Float32Array(N * 3);   // weighted colour of the overload, for 'source'
      for (let a = 0; a < A; a++) {
        let tot = 0, r = 0, g = 0, bl = 0;
        for (let b = 0; b < B; b++) { const i = at(a, b), e = ex[i]; tot += e; r += s[i * 3] * e; g += s[i * 3 + 1] * e; bl += s[i * 3 + 2] * e; }
        const sm = p.smear / 100 * Math.min(0.85, tot / B * 6);   // smear grows with the charge overflowing this column
        let f = 0; for (let b = 0; b < B; b++) { f = ex[at(a, b)] + f * k; line[b] = f; }
        f = 0; for (let b = B - 1; b >= 0; b--) { f = f * k; line[b] += f; f += ex[at(a, b)]; }
        const n = tot > 0 ? 1 / tot : 0;
        for (let b = 0; b < B; b++) { const i = at(a, b); add[i] = Math.min(1, sm + (k ? Math.min(0.8, line[b] * (1 - k) * 0.9) : 0)); col[i * 3] = r * n; col[i * 3 + 1] = g * n; col[i * 3 + 2] = bl * n; }
      }
      const T = p.tint === 'magenta' ? [255, 90, 230] : [255, 255, 255];
      for (let i = 0; i < N; i++) for (let ch = 0; ch < 3; ch++) {
        const t = p.tint === 'source' ? (col[i * 3 + ch] || 255) : T[ch], a = s[i * 3 + ch];
        d[i * 3 + ch] = a + (t - a) * Math.min(1, add[i]);
      }
      return d;
    }) },

  { id: 'sensornoise', name: 'Sensor noise', group: 'sensor', kind: 'pixel', hint: 'A cheap or overheated sensor: ISO grain that is stronger in the shadows, coloured chroma noise, fixed-pattern banding (some columns and rows always read a bit high or low), and hot, dead and stuck pixels.',
    params: [{ k: 'iso', t: 'range', label: 'ISO grain', min: 0, max: 100, def: 30, fmt: pct, rnd: [10, 80] },
      { k: 'chroma', t: 'range', label: 'Chroma', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 80] },
      { k: 'banding', t: 'range', label: 'Banding', min: 0, max: 100, def: 20, fmt: pct, rnd: [0, 70] },
      { k: 'hot', t: 'range', label: 'Hot pixels', min: 0, max: 600, def: 40, rnd: [0, 300] },
      { k: 'dead', t: 'range', label: 'Dead pixels', min: 0, max: 600, def: 10, rnd: [0, 150] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = new Uint8ClampedArray(s.length), N = W * H;
      const cols = new Float32Array(W), rows = new Float32Array(H), bd = p.banding / 100;
      for (let x = 0; x < W; x++) cols[x] = gauss(r) * bd * 12 + (r() < 0.02 ? gauss(r) * bd * 40 : 0);
      for (let y = 0; y < H; y++) rows[y] = gauss(r) * bd * 6;
      const iso = p.iso / 100 * 55, ch = p.chroma / 100 * 40;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3, l = lumAt(s, o) / 255, shot = gauss(r) * iso * Math.sqrt(1.05 - l), fp = cols[x] + rows[y];
        for (let k = 0; k < 3; k++) d[o + k] = s[o + k] + shot + fp + (ch ? gauss(r) * ch * (1.1 - l) : 0);
      }
      const HOT = [[255, 255, 255], [255, 60, 40], [60, 255, 80], [80, 120, 255], [255, 255, 80]];
      for (let q = 0; q < (p.hot | 0); q++) { const i = Math.floor(r() * N) * 3, h = HOT[Math.floor(r() * HOT.length)], m = 0.6 + r() * 0.4; for (let k = 0; k < 3; k++) d[i + k] = d[i + k] + (h[k] - d[i + k]) * m; }
      for (let q = 0; q < (p.dead | 0); q++) { const i = Math.floor(r() * N) * 3; d[i] = d[i + 1] = d[i + 2] = 0; }
      return d;
    }) },

  { id: 'lensca', name: 'Lens aberration', group: 'sensor', kind: 'pixel', hint: 'A cheap lens: red and blue focus at different sizes so colour edges split toward the corners (lateral chromatic aberration), purple fringes glow around bright edges, the picture bulges (barrel) or pinches (pincushion), and the corners darken.',
    params: [{ k: 'lateral', t: 'range', label: 'Split', min: 0, max: 100, def: 30, fmt: pct, rnd: [10, 90] },
      { k: 'fringe', t: 'range', label: 'Fringe', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 80] },
      { k: 'distort', t: 'range', label: 'Distortion', min: -100, max: 100, def: 0, fmt: pct, rnd: [-50, 50] },
      { k: 'vignette', t: 'range', label: 'Vignette', min: 0, max: 100, def: 25, fmt: pct, rnd: [0, 70] }],
    apply: art((s, p, c, W, H) => {
      const d = new Uint8ClampedArray(s.length), N = W * H, cx = (W - 1) / 2, cy = (H - 1) / 2, R = Math.hypot(cx, cy) || 1;
      const kd = p.distort / 100 * 0.35, la = p.lateral / 100 * 0.012, vg = p.vignette / 100 * 0.85, tmp = new Float32Array(3);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const dx = (x - cx) / R, dy = (y - cy) / R, r2 = dx * dx + dy * dy, g = 1 + kd * r2, o = (y * W + x) * 3;
        for (let k = 0; k < 3; k++) {
          const sc = g * (1 + (1 - k) * la);   // red larger, blue smaller
          sample(s, W, H, cx + dx * sc * R, cy + dy * sc * R, 'mirror', tmp, 0);
          d[o + k] = tmp[k] * (1 - vg * r2 * 0.5);
        }
      }
      if (p.fringe > 0) {   // purple fringing: edges next to near-white highlights
        const L = new Float32Array(N), Bm = new Float32Array(N);
        for (let i = 0; i < N; i++) { L[i] = lumAt(d, i * 3); Bm[i] = Math.max(0, L[i] - 200) / 55; }
        boxBlur(Bm, W, H, Math.max(1, Math.round(Math.min(W, H) / 250)));
        const f = p.fringe / 100 * 2.5;
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
          const i = y * W + x, e = Math.min(1, Math.hypot(L[i + 1] - L[i - 1], L[i + W] - L[i - W]) / 160), a = Math.min(0.9, Bm[i] * e * f);
          if (a > 0) { const o = i * 3; d[o] += (190 - d[o]) * a; d[o + 1] += (40 - d[o + 1]) * a; d[o + 2] += (255 - d[o + 2]) * a; }
        }
      }
      return d;
    }) },

  // ================================================================ ANALOG
  { id: 'filmdamage', name: 'Film damage', group: 'analog', kind: 'pixel', hint: 'Old projected film: vertical scratches that wander, dust and hairs caught in the gate, grain, a burn hole where the frame stuck in front of the lamp, and the faded colour of an old print.',
    params: [{ k: 'scratch', t: 'range', label: 'Scratches', min: 0, max: 30, def: 6, rnd: [0, 16] },
      { k: 'dust', t: 'range', label: 'Dust', min: 0, max: 400, def: 60, rnd: [10, 250] },
      { k: 'hair', t: 'range', label: 'Hairs', min: 0, max: 20, def: 3, rnd: [0, 8] },
      { k: 'grain', t: 'range', label: 'Grain', min: 0, max: 100, def: 25, fmt: pct, rnd: [10, 60] },
      { k: 'burn', t: 'range', label: 'Burn', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 60] },
      { k: 'fade', t: 'range', label: 'Fade', min: 0, max: 100, def: 25, fmt: pct, rnd: [0, 80] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = new Uint8ClampedArray(s.length), N = W * H, sz = Math.max(1, Math.min(W, H) / 500);
      const fade = p.fade / 100, gr = p.grain / 100 * 38;
      for (let i = 0; i < N; i++) {   // faded print + grain
        const o = i * 3, l = lumAt(s, o), sep = [l * 1.07 + 18, l * 0.93 + 10, l * 0.72 + 4], n = gr ? gauss(r) * gr : 0;
        for (let k = 0; k < 3; k++) d[o + k] = (s[o + k] + (sep[k] - s[o + k]) * fade * 0.8) * (1 - fade * 0.18) + fade * 22 + n;
      }
      const dab = (x, y, rad, v, a) => {   // soft round spot of value v
        const R = Math.ceil(rad + 1);
        for (let yy = Math.max(0, Math.floor(y - R)); yy <= Math.min(H - 1, y + R); yy++) for (let xx = Math.max(0, Math.floor(x - R)); xx <= Math.min(W - 1, x + R); xx++) {
          const t = Math.max(0, Math.min(1, rad + 0.5 - Math.hypot(xx - x, yy - y))) * a; if (t <= 0) continue;
          const o = (yy * W + xx) * 3; for (let k = 0; k < 3; k++) d[o + k] += (v - d[o + k]) * t;
        }
      };
      for (let q = 0; q < (p.scratch | 0); q++) {
        const x0 = r() * W, light = r() < 0.7, y0 = r() < 0.5 ? 0 : r() * H * 0.6, y1 = Math.min(H, y0 + H * (0.3 + r() * 0.9)), amp = r() * 6 * sz, fr = 0.002 + r() * 0.01, ph = r() * 6.28, a = 0.35 + r() * 0.5, w = (r() < 0.3 ? 1.2 : 0.6) * sz;
        for (let y = Math.floor(y0); y < y1; y++) if (r() > 0.04) dab(x0 + amp * Math.sin(y * fr + ph), y, w, light ? 245 : 15, a);
      }
      for (let q = 0; q < (p.dust | 0); q++) dab(r() * W, r() * H, (0.6 + r() * r() * 3.5) * sz, r() < 0.8 ? 10 : 240, 0.6 + r() * 0.4);
      for (let q = 0; q < (p.hair | 0); q++) {
        let x = r() * W, y = r() * H, a = r() * 6.28; const len = (60 + r() * 220) * sz;
        for (let t = 0; t < len; t += 0.7) { a += gauss(r) * 0.08; x += Math.cos(a) * 0.7; y += Math.sin(a) * 0.7; dab(x, y, 0.55 * sz, 12, 0.8); }
      }
      if (p.burn > 0) {   // irregular hole: white core, orange then brown rim
        const bx = W * (0.25 + r() * 0.5), by = H * (0.25 + r() * 0.5), R0 = p.burn / 100 * Math.min(W, H) * 0.35, wob = [r(), r(), r(), r()].map(v => v * 6.28);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const a = Math.atan2(y - by, x - bx), rr = R0 * (1 + 0.18 * Math.sin(3 * a + wob[0]) + 0.1 * Math.sin(7 * a + wob[1]) + 0.05 * Math.sin(13 * a + wob[2]));
          const t = Math.hypot(x - bx, y - by) / Math.max(1, rr); if (t > 1.5) continue;
          const o = (y * W + x) * 3, C = t < 0.75 ? [255, 250, 235] : t < 1 ? [255, 160 - (t - 0.75) * 300, 40] : [70, 30, 10], m = t < 1 ? 1 : Math.max(0, 1 - (t - 1) * 2);
          for (let k = 0; k < 3; k++) d[o + k] += (C[k] - d[o + k]) * m;
        }
      }
      return d;
    }) },

  { id: 'lightleak', name: 'Light leak', group: 'analog', kind: 'pixel', hint: 'Light sneaking into a film camera: warm glows bleeding in from the edges of the frame (screen-blended, so they lighten). Tone picks the colours; Edge picks where they come from.',
    params: [{ k: 'amount', t: 'range', label: 'Amount', min: 0, max: 100, def: 60, fmt: pct, rnd: [30, 100] },
      { k: 'size', t: 'range', label: 'Size', min: 10, max: 100, def: 50, fmt: pct, rnd: [20, 90] },
      { k: 'count', t: 'range', label: 'Leaks', min: 1, max: 5, def: 2, rnd: [1, 4] },
      { k: 'edge', t: 'select', label: 'Edge', opts: [['random', 'Random'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']], def: 'random' },
      { k: 'tone', t: 'select', label: 'Tone', opts: [['warm', 'Warm'], ['red', 'Red'], ['rainbow', 'Rainbow'], ['cool', 'Cool']], def: 'warm' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = Float32Array.from(s), D = Math.hypot(W, H), amt = p.amount / 100;
      const TONES = { warm: [[255, 60, 20], [255, 140, 30], [255, 230, 120]], red: [[200, 0, 20], [255, 40, 40], [255, 120, 90]], cool: [[40, 60, 255], [80, 200, 255], [200, 255, 240]], rainbow: [[255, 40, 60], [255, 200, 40], [60, 220, 255]] };
      const T = TONES[p.tone] || TONES.warm;
      for (let q = 0; q < (p.count | 0); q++) {
        const e = p.edge === 'random' ? ['left', 'right', 'top', 'bottom'][Math.floor(r() * 4)] : p.edge, u = r();
        const lx = e === 'left' ? -W * 0.05 : e === 'right' ? W * 1.05 : u * W, ly = e === 'top' ? -H * 0.05 : e === 'bottom' ? H * 1.05 : u * H;
        const R = p.size / 100 * D * (0.5 + r() * 0.5), stretch = 0.6 + r() * 0.8;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const vx = (x - lx) * (e === 'left' || e === 'right' ? 1 : stretch), vy = (y - ly) * (e === 'top' || e === 'bottom' ? 1 : stretch);
          const t = Math.hypot(vx, vy) / R; if (t >= 1) continue;
          const f = (1 - t) * (1 - t) * amt, z = Math.min(1.999, t * 2), C0 = T[Math.floor(z)], C1 = T[Math.floor(z) + 1], m = z - Math.floor(z), o = (y * W + x) * 3;
          for (let k = 0; k < 3; k++) { const cc = (C0[k] + (C1[k] - C0[k]) * m) / 255; d[o + k] = 255 - (255 - d[o + k]) * (1 - cc * f); }
        }
      }
      return Uint8ClampedArray.from(d);
    }) },

  { id: 'photocopy', name: 'Photocopy', group: 'analog', kind: 'pixel', hint: 'A copy of a copy of a copy: every generation blurs, pushes the contrast, adds toner speckle and drifts on the glass, and the drum leaves streaks. Greys die first, until only hard black shapes are left.',
    params: [{ k: 'gens', t: 'range', label: 'Generations', min: 1, max: 20, def: 4, rnd: [2, 12] },
      { k: 'contrast', t: 'range', label: 'Contrast', min: 0, max: 100, def: 55, fmt: pct, rnd: [25, 85] },
      { k: 'toner', t: 'range', label: 'Toner noise', min: 0, max: 100, def: 30, fmt: pct, rnd: [5, 70] },
      { k: 'drift', t: 'range', label: 'Drift', min: 0, max: 10, step: 0.5, def: 1, fmt: px, rnd: [0, 4] },
      { k: 'streaks', t: 'range', label: 'Streaks', min: 0, max: 20, def: 2, rnd: [0, 8] },
      { k: 'toner_c', t: 'select', label: 'Toner', opts: [['black', 'Black'], ['blue', 'Blue'], ['sepia', 'Sepia']], def: 'black' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, d = new Uint8ClampedArray(s.length);
      let L = new Float32Array(N); for (let i = 0; i < N; i++) L[i] = lumAt(s, i * 3) / 255;
      const slope = 1.25 + p.contrast / 100 * 3, tn = p.toner / 100, br = Math.max(1, Math.round(Math.min(W, H) / 600));
      const streak = Array.from({ length: p.streaks | 0 }, () => [Math.floor(r() * W), 1 + Math.floor(r() * 3), 0.15 + r() * 0.35]);
      const ang = (r() * 2 - 1) * 0.004;
      for (let g = 0; g < (p.gens | 0); g++) {
        boxBlur(L, W, H, br);
        const dx = (r() * 2 - 1) * p.drift, dy = (r() * 2 - 1) * p.drift, nxt = new Float32Array(N), cx = W / 2, cy = H / 2;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const sx = Math.round(cx + (x - cx) - (y - cy) * ang - dx), sy = Math.round(cy + (y - cy) + (x - cx) * ang - dy);
          let v = sx < 0 || sy < 0 || sx >= W || sy >= H ? 1 : L[sy * W + sx];
          v = 1 / (1 + Math.exp(-(v - 0.5) * slope * 1.6));   // toner curve: greys pushed to paper or black
          if (tn && r() < tn * 0.012) v *= r() < 0.8 ? 0.2 : 1.4;
          nxt[y * W + x] = v;
        }
        for (const [sx, w, a] of streak) for (let y = 0; y < H; y++) for (let x = sx; x < Math.min(W, sx + w); x++) nxt[y * W + x] *= 1 - a / Math.max(1, p.gens / 2);
        L = nxt;
      }
      const ink = { black: [24, 24, 26], blue: [30, 50, 140], sepia: [70, 45, 25] }[p.toner_c] || [24, 24, 26], paper = [246, 244, 238];
      for (let i = 0; i < N; i++) { const v = Math.max(0, Math.min(1, L[i])); for (let k = 0; k < 3; k++) d[i * 3 + k] = ink[k] + (paper[k] - ink[k]) * v; }
      return d;
    }) },

  { id: 'riso', name: 'Riso misprint', group: 'analog', kind: 'pixel', hint: 'A risograph print: the image split into two or three spot-colour inks, each printed in its own pass with grainy coverage — and each pass lands a little off register, so colours slip apart at the edges.',
    params: [{ k: 'inks', t: 'select', label: 'Inks', opts: [['pinkteal', 'Pink + teal'], ['blueorange', 'Blue + orange'], ['redblue', 'Red + blue'], ['greenpurple', 'Green + purple'], ['cmy', 'Pink, yellow, blue'], ['mono', 'Black']], def: 'pinkteal' },
      { k: 'misreg', t: 'range', label: 'Offset', min: 0, max: 40, def: 6, fmt: px, rnd: [2, 20] },
      { k: 'grain', t: 'range', label: 'Grain', min: 0, max: 100, def: 45, fmt: pct, rnd: [15, 80] },
      { k: 'density', t: 'range', label: 'Ink', min: 20, max: 200, def: 80, fmt: pct, rnd: [55, 130] },
      { k: 'paper', t: 'select', label: 'Paper', opts: [['cream', 'Cream'], ['white', 'White'], ['kraft', 'Kraft'], ['pink', 'Pink']], def: 'cream' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, inks = (INKS[p.inks] || INKS.pinkteal).map(hex), paper = hex(PAPER[p.paper] || PAPER.cream);
      // separation: each ink's density from how much of its complementary light the pixel lacks
      const ab = inks.map(k => k.map(v => 1 - v / 255)), dens = inks.map(() => new Float32Array(N)), gain = p.density / 100;
      for (let i = 0; i < N; i++) {
        const dk = [1 - s[i * 3] / 255, 1 - s[i * 3 + 1] / 255, 1 - s[i * 3 + 2] / 255];
        ab.forEach((a, j) => { const n2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2] || 1; dens[j][i] = Math.max(0, Math.min(1, (dk[0] * a[0] + dk[1] * a[1] + dk[2] * a[2]) / n2 * gain * (inks.length > 1 ? 0.85 : 1))); });
      }
      const d = new Uint8ClampedArray(s.length); for (let i = 0; i < N; i++) d.set(paper, i * 3);
      const gr = p.grain / 100;
      inks.forEach((ink, j) => {
        const ox = Math.round((r() * 2 - 1) * p.misreg), oy = Math.round((r() * 2 - 1) * p.misreg), D = dens[j];
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const sx = x - ox, sy = y - oy; if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
          let a = D[sy * W + sx]; if (gr) a = Math.max(0, Math.min(1, a + (r() - 0.5) * gr * 0.9 * (1 - Math.abs(a - 0.5))));
          const o = (y * W + x) * 3; for (let k = 0; k < 3; k++) d[o + k] = d[o + k] * (1 - a * (1 - ink[k] / 255));   // inks multiply
        }
      });
      return d;
    }) },

  { id: 'fax', name: 'Fax', group: 'analog', kind: 'pixel', hint: 'Sent by fax: down to black and white at fax resolution (hard threshold or dithered), and a noisy phone line corrupts some scan lines — dropped, repeated, shifted, or turned into garbage runs to the end of the line, the way a broken run-length code breaks.',
    params: [{ k: 'lines', t: 'range', label: 'Lines', min: 40, max: 800, step: 10, def: 200, rnd: [90, 360] },
      { k: 'mode', t: 'seg', label: 'Halftone', opts: [['thresh', 'Threshold'], ['dither', 'Dither']], def: 'dither' },
      { k: 'level', t: 'range', label: 'Threshold', min: 10, max: 245, def: 128, rnd: [90, 170] },
      { k: 'errors', t: 'range', label: 'Line errors', min: 0, max: 100, def: 20, fmt: pct, rnd: [5, 60] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, rows = Math.max(8, Math.min(H, p.lines | 0)), cell = H / rows, cols = Math.max(8, Math.round(W / cell));
      const G = new Float32Array(rows * cols);
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) G[y * cols + x] = lumAt(s, (Math.min(H - 1, Math.floor((y + 0.5) * cell)) * W + Math.min(W - 1, Math.floor((x + 0.5) * W / cols))) * 3);
      const bit = new Uint8Array(rows * cols);   // 1 = black
      if (p.mode === 'dither') for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {   // Floyd–Steinberg
        const i = y * cols + x, v = G[i], b = v < p.level ? 1 : 0, e = v - (b ? 0 : 255); bit[i] = b;
        if (x + 1 < cols) G[i + 1] += e * 7 / 16;
        if (y + 1 < rows) { if (x > 0) G[i + cols - 1] += e * 3 / 16; G[i + cols] += e * 5 / 16; if (x + 1 < cols) G[i + cols + 1] += e / 16; }
      } else for (let i = 0; i < rows * cols; i++) bit[i] = G[i] < p.level ? 1 : 0;
      const pe = p.errors / 100 * 0.12;
      for (let y = 1; y < rows; y++) {
        if (r() >= pe) continue;
        const row = bit.subarray(y * cols, (y + 1) * cols), kind = r();
        if (kind < 0.25) row.fill(0);                                         // dropped: white line
        else if (kind < 0.5) row.set(bit.subarray((y - 1) * cols, y * cols)); // repeated
        else if (kind < 0.75) { const sh = Math.floor((r() * 2 - 1) * cols * 0.3), cp = row.slice(); for (let x = 0; x < cols; x++) row[x] = cp[((x - sh) % cols + cols) % cols]; }
        else { let x = Math.floor(r() * cols), b = r() < 0.5 ? 1 : 0; while (x < cols) { const run = 1 + Math.floor(r() * r() * cols * 0.2); row.fill(b, x, Math.min(cols, x + run)); x += run; b ^= 1; } }
      }
      const d = new Uint8ClampedArray(s.length), ink = [22, 22, 24], paper = [243, 241, 233];
      for (let y = 0; y < H; y++) { const gy = Math.min(rows - 1, Math.floor(y / cell)); for (let x = 0; x < W; x++) { const b = bit[gy * cols + Math.min(cols - 1, Math.floor(x * cols / W))]; d.set(b ? ink : paper, (y * W + x) * 3); } }
      return d;
    }) },

  // ================================================================ FEEDBACK
  { id: 'vfeedback', name: 'Video feedback', group: 'feedback', kind: 'pixel', hint: 'A camera pointed at its own monitor: each pass, the last frame is zoomed, rotated and shifted, then laid back over the image — tunnels, spirals and smeared echoes. Key loops only the bright (or dark) parts, like an analog video mixer; Hue drifts the colour every pass.',
    params: [{ k: 'iter', t: 'range', label: 'Passes', min: 1, max: 60, def: 14, rnd: [4, 40] },
      { k: 'zoom', t: 'range', label: 'Zoom', min: 50, max: 150, def: 94, fmt: pct, rnd: [80, 110] },
      { k: 'rot', t: 'range', label: 'Rotate', min: -45, max: 45, step: 0.5, def: 4, fmt: deg, rnd: [-12, 12] },
      { k: 'sx', t: 'range', label: 'Shift X', min: -80, max: 80, def: 0, fmt: px, rnd: [-15, 15] },
      { k: 'sy', t: 'range', label: 'Shift Y', min: -80, max: 80, def: 0, fmt: px, rnd: [-15, 15] },
      { k: 'mix', t: 'range', label: 'Feedback', min: 0, max: 100, def: 80, fmt: pct, rnd: [50, 95] },
      { k: 'hue', t: 'range', label: 'Hue / pass', min: -60, max: 60, def: 0, fmt: deg, rnd: [-25, 25] },
      { k: 'blend', t: 'select', label: 'Blend', opts: [['mix', 'Mix'], ['lighten', 'Lighten'], ['screen', 'Screen'], ['diff', 'Difference']], def: 'mix' },
      { k: 'key', t: 'select', label: 'Key', opts: [['none', 'None'], ['bright', 'Loop the bright'], ['dark', 'Loop the dark']], def: 'none' },
      { k: 'edge', t: 'seg', label: 'Outside', opts: [['black', 'Black'], ['mirror', 'Mirror'], ['wrap', 'Wrap']], def: 'black' }],
    apply: art((s, p, c, W, H) => {
      const N = W * H, cx = (W - 1) / 2, cy = (H - 1) / 2, z = Math.max(0.05, p.zoom / 100), th = p.rot * Math.PI / 180;
      const ca = Math.cos(th) / z, sa = Math.sin(th) / z, f = p.mix / 100, tmp = new Float32Array(3), hm = p.hue ? hueMatrix(p.hue) : null;
      const key = new Float32Array(N); for (let i = 0; i < N; i++) { const l = lumAt(s, i * 3) / 255; key[i] = p.key === 'bright' ? Math.min(1, Math.max(0, (l - 0.35) * 3)) : p.key === 'dark' ? Math.min(1, Math.max(0, (0.65 - l) * 3)) : 1; }
      let cur = Float32Array.from(s);
      for (let it = 0; it < (p.iter | 0); it++) {
        const nxt = new Float32Array(cur.length);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const dx = x - cx - p.sx, dy = y - cy - p.sy, o = (y * W + x) * 3;   // inverse transform: where this pixel came from last pass
          sample(cur, W, H, cx + dx * ca + dy * sa, cy - dx * sa + dy * ca, p.edge, tmp, 0);
          if (hm) { const r0 = tmp[0], g0 = tmp[1], b0 = tmp[2]; tmp[0] = hm[0] * r0 + hm[1] * g0 + hm[2] * b0; tmp[1] = hm[3] * r0 + hm[4] * g0 + hm[5] * b0; tmp[2] = hm[6] * r0 + hm[7] * g0 + hm[8] * b0; }
          const kf = f * key[y * W + x];
          for (let k = 0; k < 3; k++) {
            const a = s[o + k], b = tmp[k];
            const m = p.blend === 'lighten' ? Math.max(a, b) : p.blend === 'screen' ? 255 - (255 - a) * (255 - b) / 255 : p.blend === 'diff' ? Math.abs(a - b) : b;
            nxt[o + k] = a + (m - a) * kf;
          }
        }
        cur = nxt;
      }
      return Uint8ClampedArray.from(cur);
    }) },

  { id: 'droste', name: 'Droste', group: 'feedback', kind: 'pixel', hint: 'The picture contains itself, which contains itself… Frame nests shrinking copies around a centre (each can turn a little more); Spiral is the Escher version — the copies flow into one another along a log spiral with no seams between levels.',
    params: [{ k: 'mode', t: 'seg', label: 'Shape', opts: [['frame', 'Frame'], ['spiral', 'Spiral']], def: 'frame' },
      { k: 'scale', t: 'range', label: 'Scale', min: 20, max: 90, def: 50, fmt: pct, rnd: [30, 75] },
      { k: 'levels', t: 'range', label: 'Levels', min: 1, max: 16, def: 8, rnd: [3, 12] },
      { k: 'turn', t: 'range', label: 'Turn', min: -90, max: 90, def: 0, fmt: deg, rnd: [-25, 25] },
      { k: 'cx', t: 'range', label: 'Centre X', min: 0, max: 100, def: 50, fmt: pct, rnd: [30, 70] },
      { k: 'cy', t: 'range', label: 'Centre Y', min: 0, max: 100, def: 50, fmt: pct, rnd: [30, 70] }],
    apply: art((s, p, c, W, H) => {
      const d = new Uint8ClampedArray(s.length), sc = Math.max(0.05, Math.min(0.95, p.scale / 100)), cx = p.cx / 100 * (W - 1), cy = p.cy / 100 * (H - 1);
      const th = p.turn * Math.PI / 180, ct = Math.cos(th), st = Math.sin(th), lv = p.levels | 0, tmp = new Float32Array(3);
      if (p.mode === 'spiral') {
        // Escher/Lenstra: the straight Droste repeats under w → w − L in log space (L = −ln scale) and under
        // w → w + 2πi. Sampling at exp(α·log z) with α = (2πi + L) / 2πi = 1 − iL/2π makes one full turn
        // equal one level, so the angle wrap lands on a lattice point: a seamless spiral.
        const L = -Math.log(sc), ar = 1, ai = -L / (2 * Math.PI);
        const Rn = Math.min(Math.max(cx, W - 1 - cx), Math.max(cy, H - 1 - cy)) || 1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const zx = (x - cx) / Rn, zy = (y - cy) / Rn, o = (y * W + x) * 3, rr = Math.hypot(zx, zy);
          if (rr < 1e-9) { sample(s, W, H, cx, cy, 'mirror', tmp, 0); d[o] = tmp[0]; d[o + 1] = tmp[1]; d[o + 2] = tmp[2]; continue; }
          const lr = Math.log(rr), an = Math.atan2(zy, zx) + th;
          let u = lr * ar - an * ai, v = lr * ai + an * ar;      // α · log z
          u = ((u % L) + L) % L - L;                             // into one level: s ≤ r < 1
          const R = Math.exp(u);
          sample(s, W, H, cx + R * Math.cos(v) * Rn, cy + R * Math.sin(v) * Rn, 'mirror', tmp, 0);
          d[o] = tmp[0]; d[o + 1] = tmp[1]; d[o + 2] = tmp[2];
        }
        return d;
      }
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let qx = x, qy = y;
        for (let k = 0; k < lv; k++) {   // inside the inner copy? map out to the level above
          const dx = (qx - cx) / sc, dy = (qy - cy) / sc, nx = cx + dx * ct + dy * st, ny = cy - dx * st + dy * ct;
          if (nx < 0 || ny < 0 || nx > W - 1 || ny > H - 1) break;
          qx = nx; qy = ny;
        }
        const o = (y * W + x) * 3; sample(s, W, H, qx, qy, 'mirror', tmp, 0); d[o] = tmp[0]; d[o + 1] = tmp[1]; d[o + 2] = tmp[2];
      }
      return d;
    }) },
];
