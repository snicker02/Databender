// Two-image effects (A = the image being bent, B = "Image B"), plus fitting B to A's size.
// B reaches effects as ctx.partner: display-order RGB, same W×H as A. With no B loaded, effects
// fall back to a mirrored copy of A so a recipe never breaks (the UI says so when you apply one).
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, copyPx, boxBlur } from './art.js?v=3.11.0';

const pct = v => v + '%';
const px = v => v + ' px';
const deg = v => v + '°';

// ---------- Image B ----------
export const FIT_MODES = ['cover', 'stretch', 'contain', 'tile'];

/** RGBA image {width,height,data} → display RGB (W×H×3) fitted to W×H. Bilinear when scaled. */
export function fitPartner(img, W, H, mode = 'cover') {
  const sw = img.width, sh = img.height, sd = img.data, out = new Uint8ClampedArray(W * H * 3);
  if (!sw || !sh) return out;
  if (mode === 'tile') {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const j = ((y % sh) * sw + (x % sw)) * 4, i = (y * W + x) * 3; out[i] = sd[j]; out[i + 1] = sd[j + 1]; out[i + 2] = sd[j + 2]; }
    return out;
  }
  let sx = sw / W, sy = sh / H, ox = 0, oy = 0;                   // stretch: source px per output px
  if (mode === 'cover' || mode === 'contain') {
    const s = mode === 'cover' ? Math.min(sw / W, sh / H) : Math.max(sw / W, sh / H);
    sx = sy = s; ox = (sw - W * s) / 2; oy = (sh - H * s) / 2;
  }
  for (let y = 0; y < H; y++) {
    const fy = oy + (y + 0.5) * sy - 0.5;
    for (let x = 0; x < W; x++) {
      const fx = ox + (x + 0.5) * sx - 0.5, i = (y * W + x) * 3;
      if (mode === 'contain' && (fx < -0.5 || fy < -0.5 || fx > sw - 0.5 || fy > sh - 0.5)) continue;   // letterbox stays black
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1), ax = Math.min(1, Math.max(0, fx - x0)), ay = Math.min(1, Math.max(0, fy - y0));
      for (let c = 0; c < 3; c++) {
        const a = sd[(y0 * sw + x0) * 4 + c], b = sd[(y0 * sw + x1) * 4 + c], d = sd[(y1 * sw + x0) * 4 + c], e = sd[(y1 * sw + x1) * 4 + c];
        out[i + c] = (a * (1 - ax) + b * ax) * (1 - ay) + (d * (1 - ax) + e * ax) * ay;
      }
    }
  }
  return out;
}

/** B for this effect: the loaded Image B, or a mirrored copy of A as a fallback. */
export function partnerOf(s, c, W, H) {
  if (c.partner && c.partner.length === s.length) return c.partner;
  const P = new Uint8ClampedArray(s.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) copyPx(P, (y * W + x) * 3, s, (y * W + W - 1 - x) * 3);
  return P;
}

// ---------- color helpers ----------
function rgb2hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0; if (d) { h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; if (h < 0) h += 1; }
  return [h, mx ? d / mx : 0, mx / 255];
}
function hsv2rgb(h, s, v) {
  const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
  return [r * 255, g * 255, b * 255];
}
const L = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const SOURCES = [['ar', 'A red'], ['ag', 'A green'], ['ab', 'A blue'], ['al', 'A luma'], ['br', 'B red'], ['bg', 'B green'], ['bb', 'B blue'], ['bl', 'B luma']];

function blendCh(mode, a, b) {                     // a, b in 0..255 (one channel)
  const x = a / 255, y = b / 255;
  switch (mode) {
    case 'multiply': return a * y;
    case 'screen': return 255 * (1 - (1 - x) * (1 - y));
    case 'overlay': return 255 * (x < 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y));
    case 'difference': return Math.abs(a - b);
    case 'exclusion': return 255 * (x + y - 2 * x * y);
    case 'add': return (a + b) & 255;
    case 'sub': return (a - b) & 255;
    case 'lighten': return Math.max(a, b);
    case 'darken': return Math.min(a, b);
    case 'xor': return (a ^ b) & 255;
    default: return b;                              // normal
  }
}

export const COMBINE_EFFECTS = [
  { id: 'blendab', name: 'Blend', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Image B over A with a blend mode. Add / Subtract / XOR wrap around like byte math.',
    params: [{ k: 'mode', t: 'select', label: 'Mode', opts: [['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['difference', 'Difference'], ['exclusion', 'Exclusion'], ['add', 'Add (wrap)'], ['sub', 'Subtract (wrap)'], ['xor', 'XOR'], ['lighten', 'Lighten'], ['darken', 'Darken'], ['hue', 'Hue'], ['color', 'Color'], ['lum', 'Luminosity']], def: 'difference' },
      { k: 'op', t: 'range', label: 'Opacity', min: 0, max: 100, def: 100, fmt: pct }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), d = new Uint8ClampedArray(s.length), o = p.op / 100, m = p.mode;
      for (let i = 0; i < s.length; i += 3) {
        let r, g, b;
        if (m === 'hue' || m === 'color' || m === 'lum') {
          if (m === 'lum') { const k = L(B[i], B[i + 1], B[i + 2]) - L(s[i], s[i + 1], s[i + 2]); r = s[i] + k; g = s[i + 1] + k; b = s[i + 2] + k; }
          else if (m === 'color') { const k = L(s[i], s[i + 1], s[i + 2]) - L(B[i], B[i + 1], B[i + 2]); r = B[i] + k; g = B[i + 1] + k; b = B[i + 2] + k; }
          else { const ha = rgb2hsv(s[i], s[i + 1], s[i + 2]), hb = rgb2hsv(B[i], B[i + 1], B[i + 2]); [r, g, b] = hsv2rgb(hb[0], ha[1], ha[2]); }
        } else { r = blendCh(m, s[i], B[i]); g = blendCh(m, s[i + 1], B[i + 1]); b = blendCh(m, s[i + 2], B[i + 2]); }
        d[i] = s[i] + (r - s[i]) * o; d[i + 1] = s[i + 1] + (g - s[i + 1]) * o; d[i + 2] = s[i + 2] + (b - s[i + 2]) * o;
      }
      return d;
    }) },

  { id: 'datamix', name: 'Data mix', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Mixes the raw bytes of A and B: interleaved chunks (an odd chunk size shears color), XOR / add, A’s high bits with B’s low bits. Shift B misaligns B’s stream.',
    params: [{ k: 'mode', t: 'select', label: 'Mode', opts: [['interleave', 'Interleave chunks'], ['xor', 'XOR bytes'], ['add', 'Add bytes (wrap)'], ['bits', 'A high bits + B low bits']], def: 'interleave' },
      { k: 'chunk', t: 'range', label: 'Chunk', min: 1, max: 4096, def: 61, fmt: v => v + ' B' },
      { k: 'share', t: 'range', label: 'B share', min: 0, max: 100, def: 50, fmt: pct },
      { k: 'bits', t: 'range', label: 'Bits from B', min: 1, max: 7, def: 4 },
      { k: 'shift', t: 'range', label: 'Shift B', min: -2000, max: 2000, def: 0, fmt: v => v + ' B' }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), n = s.length, d = s.slice(), r = c.rng, sh = p.shift | 0, share = p.share / 100;
      const at = i => B[((i + sh) % n + n) % n];
      if (p.mode === 'interleave') {
        const ch = Math.max(1, p.chunk | 0);
        for (let a = 0; a < n; a += ch) if (r() < share) for (let i = a; i < Math.min(n, a + ch); i++) d[i] = at(i);
      } else if (p.mode === 'xor') { for (let i = 0; i < n; i++) d[i] = s[i] ^ (r() < share ? at(i) : 0); }
      else if (p.mode === 'add') { for (let i = 0; i < n; i++) d[i] = (s[i] + (r() < share ? at(i) : 0)) & 255; }
      else { const lo = (1 << (p.bits | 0)) - 1, hi = 255 ^ lo; for (let i = 0; i < n; i++) d[i] = r() < share ? (s[i] & hi) | (at(i) & lo) : s[i]; }
      return d;
    }) },

  { id: 'chanmix', name: 'Channel mix', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Builds each output channel from any channel (or luma) of A or B.',
    params: [{ k: 'r', t: 'select', label: 'Red', opts: SOURCES, def: 'ar' },
      { k: 'g', t: 'select', label: 'Green', opts: SOURCES, def: 'bg' },
      { k: 'b', t: 'select', label: 'Blue', opts: SOURCES, def: 'ab' }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), d = new Uint8ClampedArray(s.length);
      const pick = (k, i) => { const img = k[0] === 'a' ? s : B, ch = k[1]; return ch === 'l' ? L(img[i], img[i + 1], img[i + 2]) : img[i + ({ r: 0, g: 1, b: 2 })[ch]]; };
      for (let i = 0; i < s.length; i += 3) { d[i] = pick(p.r, i); d[i + 1] = pick(p.g, i); d[i + 2] = pick(p.b, i); }
      return d;
    }) },

  { id: 'displaceb', name: 'Displace by B', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Image B is a displacement map: its brightness (or a channel) pushes A’s pixels. Polar pushes outward from the centre.',
    params: [{ k: 'amt', t: 'range', label: 'Amount', min: -300, max: 300, def: 40, fmt: px },
      { k: 'axis', t: 'seg', label: 'Axis', opts: [['h', 'Horiz'], ['v', 'Vert'], ['both', 'Both'], ['polar', 'Polar']], def: 'both' },
      { k: 'src', t: 'seg', label: 'Driver', opts: [['lum', 'Luma'], ['r', 'R'], ['g', 'G'], ['b', 'B']], def: 'lum' },
      { k: 'blur', t: 'range', label: 'Map blur', min: 0, max: 20, def: 2, fmt: px }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), N = W * H, M = new Float32Array(N), M2 = new Float32Array(N), ch = { r: 0, g: 1, b: 2 }[p.src];
      for (let j = 0; j < N; j++) { const i = j * 3; M[j] = (ch === undefined ? lumAt(B, i) : B[i + ch]) / 255 - 0.5; M2[j] = B[i + 2] / 255 - 0.5; }
      const rb = p.blur | 0; if (rb) { boxBlur(M, W, H, rb); boxBlur(M2, W, H, rb); }
      const d = new Uint8ClampedArray(s.length), a = p.amt * 2, cx = W / 2, cy = H / 2;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const j = y * W + x; let sx = x, sy = y;
        if (p.axis === 'polar') { const dx = x - cx, dy = y - cy, r0 = Math.hypot(dx, dy) || 1, k = M[j] * a / r0; sx = x - dx * k; sy = y - dy * k; }
        else { if (p.axis !== 'v') sx = x + M[j] * a; if (p.axis !== 'h') sy = y + (p.axis === 'both' ? M2[j] : M[j]) * a; }
        copyPx(d, j * 3, s, (mir(sy, H) * W + mir(sx, W)) * 3);
      }
      return d;
    }) },

  { id: 'sortbyb', name: 'Sort A into B', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Pixel sort driven by B: within each run where B’s brightness is in range, A’s pixels are re-ordered to follow B’s brightness — A’s colors arranged in B’s shapes.',
    params: [{ k: 'dir', t: 'seg', label: 'Direction', opts: [['h', 'Rows'], ['v', 'Columns']], def: 'h' },
      { k: 'lo', t: 'range', label: 'From', min: 0, max: 100, def: 0, fmt: pct },
      { k: 'hi', t: 'range', label: 'To', min: 0, max: 100, def: 100, fmt: pct },
      { k: 'span', t: 'range', label: 'Max run', min: 2, max: 2000, def: 2000, fmt: px }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), d = s.slice(), lo = Math.min(p.lo, p.hi) * 2.55, hi = Math.max(p.lo, p.hi) * 2.55, maxRun = Math.max(2, p.span | 0);
      const vert = p.dir === 'v', lines = vert ? W : H, len = vert ? H : W, idx = (l, k) => (vert ? k * W + l : l * W + k) * 3;
      const sortRun = (l, a, z) => {
        const pos = [], col = [];
        for (let k = a; k < z; k++) { const i = idx(l, k); pos.push([lumAt(B, i), i]); col.push([lumAt(s, i), s[i], s[i + 1], s[i + 2]]); }
        pos.sort((u, v) => u[0] - v[0]); col.sort((u, v) => u[0] - v[0]);
        for (let q = 0; q < pos.length; q++) { const i = pos[q][1]; d[i] = col[q][1]; d[i + 1] = col[q][2]; d[i + 2] = col[q][3]; }
      };
      for (let l = 0; l < lines; l++) {
        let a = -1;
        for (let k = 0; k <= len; k++) {
          const inR = k < len && (() => { const v = lumAt(B, idx(l, k)); return v >= lo && v <= hi; })();
          if (inR && a < 0) a = k;
          if (a >= 0 && (!inR || k - a >= maxRun)) { if (k - a > 1) sortRun(l, a, k); a = inR ? k : -1; }
        }
      }
      return d;
    }) },

  { id: 'blockmix', name: 'Block mix', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Swaps regions of A for B — random blocks (like a stream switching sources), checker, row / column interlace or diagonal stripes. Jitter takes each B block from a slightly wrong place.',
    params: [{ k: 'pat', t: 'select', label: 'Pattern', opts: [['random', 'Random blocks'], ['checker', 'Checker'], ['rows', 'Row interlace'], ['cols', 'Column interlace'], ['diag', 'Diagonal stripes']], def: 'random' },
      { k: 'size', t: 'range', label: 'Size', min: 1, max: 128, def: 16, fmt: px },
      { k: 'amt', t: 'range', label: 'Amount', min: 0, max: 100, def: 40, fmt: pct },
      { k: 'jit', t: 'range', label: 'Jitter', min: 0, max: 100, def: 0, fmt: pct }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), d = s.slice(), r = c.rng, S = Math.max(1, p.size | 0), bw = Math.ceil(W / S), bh = Math.ceil(H / S);
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        let take;
        if (p.pat === 'checker') take = (bx + by) % 2 === 0;
        else if (p.pat === 'rows') take = by % 2 === 0;
        else if (p.pat === 'cols') take = bx % 2 === 0;
        else if (p.pat === 'diag') take = (bx + by) % 4 < 2;
        else take = r() < p.amt / 100;
        const jx = Math.round((r() * 2 - 1) * p.jit / 100 * S * 2), jy = Math.round((r() * 2 - 1) * p.jit / 100 * S * 2);
        if (!take) continue;
        for (let y = by * S; y < Math.min(H, by * S + S); y++) for (let x = bx * S; x < Math.min(W, bx * S + S); x++)
          copyPx(d, (y * W + x) * 3, B, (mir(y + jy, H) * W + mir(x + jx, W)) * 3);
      }
      return d;
    }) },

  { id: 'wipe', name: 'Glitch wipe', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'A transition frame from A to B whose edge is torn into jagged bands. Animate Position for a full glitch transition.',
    params: [{ k: 'pos', t: 'range', label: 'Position', min: 0, max: 100, def: 50, fmt: pct },
      { k: 'angle', t: 'range', label: 'Angle', min: 0, max: 360, def: 0, fmt: deg },
      { k: 'jag', t: 'range', label: 'Jaggedness', min: 0, max: 100, def: 30, fmt: pct },
      { k: 'band', t: 'range', label: 'Band', min: 1, max: 64, def: 8, fmt: px },
      { k: 'soft', t: 'range', label: 'Edge', min: 0, max: 100, def: 0, fmt: px }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), d = new Uint8ClampedArray(s.length), r = c.rng, a = p.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
      const ext = Math.abs(W * ca) + Math.abs(H * sa), cx = W / 2, cy = H / 2, band = Math.max(1, p.band | 0);
      const span = Math.abs(W * sa) + Math.abs(H * ca), nb = Math.ceil(span / band) + 2, J = new Float32Array(nb);
      for (let k = 0; k < nb; k++) J[k] = (r() * 2 - 1) * p.jag / 100 * ext * 0.25;
      // 0 % puts the edge past every pixel (plus the jag and softness margins) → all A; 100 % → all B
      const soft = Math.max(1e-6, p.soft), jm = p.jag / 100 * ext * 0.25, edge = -ext / 2 - jm - soft + p.pos / 100 * (ext + 2 * jm + 2 * soft);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const xc = x + 0.5 - cx, yc = y + 0.5 - cy, u = xc * ca + yc * sa, v = -xc * sa + yc * ca, k = Math.min(nb - 1, Math.max(0, Math.floor((v + span / 2) / band)));
        const t = Math.min(1, Math.max(0, (edge - (u + J[k])) / soft + 0.5)), i = (y * W + x) * 3;   // t = 1 → B (behind the edge)
        d[i] = s[i] + (B[i] - s[i]) * t; d[i + 1] = s[i + 1] + (B[i + 1] - s[i + 1]) * t; d[i + 2] = s[i + 2] + (B[i + 2] - s[i + 2]) * t;
      }
      return d;
    }) },

  { id: 'colortransfer', name: 'Color transfer', group: 'combine', kind: 'pixel', random: false, usesB: true, hint: 'Recolors A with B’s colors: by brightness rank (A’s tones, B’s palette), per-channel histogram match, or mean / spread match.',
    params: [{ k: 'mode', t: 'select', label: 'Method', opts: [['rank', 'Brightness rank'], ['hist', 'Histogram match'], ['stats', 'Mean / spread']], def: 'rank' },
      { k: 'mix', t: 'range', label: 'Mix', min: 0, max: 100, def: 100, fmt: pct }],
    apply: art((s, p, c, W, H) => {
      const B = partnerOf(s, c, W, H), N = W * H, d = new Uint8ClampedArray(s.length), m = p.mix / 100;
      const put = (i, r, g, b) => { d[i] = s[i] + (r - s[i]) * m; d[i + 1] = s[i + 1] + (g - s[i + 1]) * m; d[i + 2] = s[i + 2] + (b - s[i + 2]) * m; };
      if (p.mode === 'stats') {
        const st = img => { const mu = [0, 0, 0], sd = [0, 0, 0]; for (let i = 0; i < img.length; i += 3) for (let q = 0; q < 3; q++) mu[q] += img[i + q]; for (let q = 0; q < 3; q++) mu[q] /= N;
          for (let i = 0; i < img.length; i += 3) for (let q = 0; q < 3; q++) sd[q] += (img[i + q] - mu[q]) ** 2; return [mu, sd.map(v => Math.sqrt(v / N) || 1)]; };
        const [ma, sa] = st(s), [mb, sb] = st(B);
        for (let i = 0; i < s.length; i += 3) put(i, (s[i] - ma[0]) / sa[0] * sb[0] + mb[0], (s[i + 1] - ma[1]) / sa[1] * sb[1] + mb[1], (s[i + 2] - ma[2]) / sa[2] * sb[2] + mb[2]);
        return d;
      }
      if (p.mode === 'hist') {
        const lut = [0, 1, 2].map(q => {
          const ha = new Float64Array(256), hb = new Float64Array(256);
          for (let i = q; i < s.length; i += 3) { ha[s[i]]++; hb[B[i]]++; }
          for (let v = 1; v < 256; v++) { ha[v] += ha[v - 1]; hb[v] += hb[v - 1]; }
          const t = new Uint8Array(256); let k = 0;
          for (let v = 0; v < 256; v++) { while (k < 255 && hb[k] < ha[v]) k++; t[v] = k; }
          return t;
        });
        for (let i = 0; i < s.length; i += 3) put(i, lut[0][s[i]], lut[1][s[i + 1]], lut[2][s[i + 2]]);
        return d;
      }
      // rank: A's luminance percentile → the B color at the same luminance percentile
      // B's pixels ordered by brightness — counting sort over 256 levels (linear time, ~1 M px)
      const lb = new Uint8Array(N), cnt = new Uint32Array(257);
      for (let j = 0; j < N; j++) { lb[j] = Math.round(lumAt(B, j * 3)); cnt[lb[j] + 1]++; }
      for (let v = 1; v <= 256; v++) cnt[v] += cnt[v - 1];
      const order = new Uint32Array(N); for (let j = 0; j < N; j++) order[cnt[lb[j]]++] = j;
      const ha = new Float64Array(256); for (let i = 0; i < s.length; i += 3) ha[Math.round(lumAt(s, i))]++;
      for (let v = 1; v < 256; v++) ha[v] += ha[v - 1];
      for (let i = 0; i < s.length; i += 3) {
        const pc = ha[Math.round(lumAt(s, i))] / N, j = order[Math.min(N - 1, Math.floor(pc * (N - 1)))] * 3;
        put(i, B[j], B[j + 1], B[j + 2]);
      }
      return d;
    }) },
];
