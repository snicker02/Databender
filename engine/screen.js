// Screen group (3.11.0): what a display does to an image — CRT tubes, LCD panels, and photographing a screen.
// Absorbs the panel-failure ideas of the unreleased Broken LCD Studio (dead/stuck pixels, driver lines,
// pressure cracks, backlight bleed, TN shift, tearing) and adds CRT, subpixel, moiré and burn-in looks.
// All are pixel kernels on display-order RGB via art(); pure and Node-testable.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, boxBlur } from './art.js?v=3.11.0';
import { sample, hueMatrix } from './physical.js?v=3.11.0';

const pct = v => v + '%';
const px = v => v + ' px';
const deg = v => v + '°';
const f1 = v => (+v).toFixed(1) + ' px';
const gauss = r => (r() + r() + r() - 1.5) * 2;

/** Smooth value noise on a gx×gy grid of random values (bilinear, smoothstep), sampled at 0..1 coords. */
function valueNoise(r, gx, gy) {
  const g = Float32Array.from({ length: (gx + 1) * (gy + 1) }, () => r());
  return (u, v) => {
    const x = Math.max(0, Math.min(gx - 1e-6, u * gx)), y = Math.max(0, Math.min(gy - 1e-6, v * gy)), ix = Math.floor(x), iy = Math.floor(y);
    let tx = x - ix, ty = y - iy; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const a = g[iy * (gx + 1) + ix], b = g[iy * (gx + 1) + ix + 1], c = g[(iy + 1) * (gx + 1) + ix], d = g[(iy + 1) * (gx + 1) + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
}
const hueRGB = h => { h = ((h % 360) + 360) % 360 / 60; const x = 1 - Math.abs((h % 2) - 1); return h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x]; };
/** Soft round spot blended into d (Float32 or Uint8Clamped), colour C, opacity a. */
function dab(d, W, H, x, y, rad, C, a) {
  const R = Math.ceil(rad + 1);
  for (let yy = Math.max(0, Math.floor(y - R)); yy <= Math.min(H - 1, Math.ceil(y + R)); yy++) for (let xx = Math.max(0, Math.floor(x - R)); xx <= Math.min(W - 1, Math.ceil(x + R)); xx++) {
    const t = Math.max(0, Math.min(1, rad + 0.5 - Math.hypot(xx - x, yy - y))) * a; if (t <= 0) continue;
    const o = (yy * W + xx) * 3; d[o] += (C[0] - d[o]) * t; d[o + 1] += (C[1] - d[o + 1]) * t; d[o + 2] += (C[2] - d[o + 2]) * t;
  }
}

export const SCREEN_EFFECTS = [
  { id: 'crtdisplay', name: 'CRT display', group: 'screen', kind: 'pixel', hint: 'The image on a curved tube: scanlines (bright lines swell wider, like a real beam), a shadow mask — aperture grille (Trinitron stripes), slot mask or dot triads — phosphor glow, rounded corners and a dark bezel.',
    params: [{ k: 'curve', t: 'range', label: 'Curvature', min: 0, max: 100, def: 35, fmt: pct, rnd: [0, 70] },
      { k: 'scan', t: 'range', label: 'Scanlines', min: 0, max: 100, def: 55, fmt: pct, rnd: [20, 90] },
      { k: 'lh', t: 'range', label: 'Lines', min: 2, max: 16, def: 3, fmt: px, rnd: [2, 8] },
      { k: 'mask', t: 'select', label: 'Mask', opts: [['grille', 'Aperture grille'], ['slot', 'Slot mask'], ['dots', 'Dot triads'], ['none', 'None']], def: 'grille' },
      { k: 'maskS', t: 'range', label: 'Strength', min: 0, max: 100, def: 40, fmt: pct, rnd: [15, 80] },
      { k: 'pitch', t: 'range', label: 'Pitch', min: 1, max: 8, def: 2, fmt: px, rnd: [1, 4] },
      { k: 'glow', t: 'range', label: 'Glow', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 70] },
      { k: 'corner', t: 'range', label: 'Corners', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 70] },
      { k: 'vignette', t: 'range', label: 'Vignette', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 70] }],
    apply: art((s, p, c, W, H) => {
      const N = W * H, d = new Uint8ClampedArray(s.length), k = p.curve / 100 * 0.3, sc = p.scan / 100, ms = p.maskS / 100, pitch = Math.max(1, p.pitch | 0);
      const rc = p.corner / 100 * 0.25, vg = p.vignette / 100 * 0.7, lh = Math.max(2, p.lh), tmp = new Float32Array(3);
      let G = null;
      if (p.glow > 0) {   // phosphor glow: a blurred copy of the bright parts, added back
        G = [0, 1, 2].map(ch => { const a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = s[i * 3 + ch]; boxBlur(a, W, H, Math.max(2, Math.round(Math.min(W, H) / 70))); boxBlur(a, W, H, Math.max(2, Math.round(Math.min(W, H) / 70))); return a; });
      }
      const comp = 1 + sc * 0.55 + (p.mask === 'none' ? 0 : ms * 0.6), gl = p.glow / 100 * 0.6;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3, u = W > 1 ? x / (W - 1) * 2 - 1 : 0, v = H > 1 ? y / (H - 1) * 2 - 1 : 0;
        const uu = u * (1 + k * v * v), vv = v * (1 + k * u * u);
        const ax = Math.abs(uu), ay = Math.abs(vv), cx = Math.max(0, ax - (1 - rc)), cy = Math.max(0, ay - (1 - rc));
        if (ax > 1 || ay > 1 || (rc > 0 && Math.hypot(cx, cy) > rc)) { d[o] = d[o + 1] = d[o + 2] = 0; continue; }   // bezel
        const sx = (uu + 1) / 2 * (W - 1), sy = (vv + 1) / 2 * (H - 1);
        sample(s, W, H, sx, sy, 'clamp', tmp, 0);
        if (G) { const gi = Math.min(N - 1, Math.round(sy) * W + Math.round(sx)); for (let q = 0; q < 3; q++) tmp[q] += G[q][gi] * gl; }
        const l = Math.min(1, (0.299 * tmp[0] + 0.587 * tmp[1] + 0.114 * tmp[2]) / 255);
        const ph = sy / lh, beam = 0.5 + 0.5 * Math.cos(ph * 6.2832);              // 1 on the line, 0 between
        const width = 1 + l * 1.5;                                                  // bright lines bloom wider
        const scanF = 1 - sc * (1 - Math.pow(beam, 1 / width));
        let m0 = 1, m1 = 1, m2 = 1;
        if (p.mask !== 'none' && ms > 0) {
          let col = Math.floor(x / pitch), row = Math.floor(y / pitch);
          if (p.mask === 'slot' && (Math.floor(row / 3) + Math.floor(col / 3)) % 2) row += 1;
          if (p.mask === 'dots') col += (row % 2) * 1.5 | 0;
          const lit = ((col % 3) + 3) % 3, off = p.mask === 'slot' && row % 3 === 0 ? 0.5 : 1, dim = 1 - ms * 0.75;
          m0 = lit === 0 ? off : dim; m1 = lit === 1 ? off : dim; m2 = lit === 2 ? off : dim;
        }
        const vgn = 1 - vg * (u * u + v * v) * 0.5, f = scanF * vgn * comp;
        d[o] = tmp[0] * f * m0; d[o + 1] = tmp[1] * f * m1; d[o + 2] = tmp[2] * f * m2;
      }
      return d;
    }) },

  { id: 'crtconv', name: 'CRT convergence', group: 'screen', kind: 'pixel', hint: 'A tired or magnetised tube: the red, green and blue beams stop landing together (worse toward the edges), the mask gets magnetised into rainbow purity patches, degaussing wobbles the picture, and a magnet held near the glass swirls it into rainbows.',
    params: [{ k: 'conv', t: 'range', label: 'Edge split', min: 0, max: 30, def: 5, fmt: px, rnd: [1, 15] },
      { k: 'shift', t: 'range', label: 'R/B shift', min: -12, max: 12, def: 2, fmt: px, rnd: [-5, 5] },
      { k: 'purity', t: 'range', label: 'Purity', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 80] },
      { k: 'wobble', t: 'range', label: 'Degauss', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 60] },
      { k: 'magnet', t: 'range', label: 'Magnet', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 80] },
      { k: 'mx', t: 'range', label: 'Magnet X', min: 0, max: 100, def: 70, fmt: pct, rnd: [15, 85] },
      { k: 'my', t: 'range', label: 'Magnet Y', min: 0, max: 100, def: 40, fmt: pct, rnd: [15, 85] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = new Uint8ClampedArray(s.length), cx = (W - 1) / 2, cy = (H - 1) / 2, tmp = new Float32Array(3);
      const noise = valueNoise(r, 5, 4), noise2 = valueNoise(r, 3, 3), ph = r() * 6.28, wob = p.wobble / 100, pu = p.purity / 100;
      const mx = p.mx / 100 * (W - 1), my = p.my / 100 * (H - 1), MR = Math.min(W, H) * 0.45, mg = p.magnet / 100;
      for (let y = 0; y < H; y++) {
        const env = Math.exp(-y / Math.max(1, H) * 2.5), wdx = wob * 14 * Math.sin(y / Math.max(8, H / 9) * 6.283 + ph) * env;
        for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 3, u = (x - cx) / (cx || 1), v = (y - cy) / (cy || 1);
          let bx = x - wdx, by = y, hueBias = 0, hueAmt = 0;
          if (mg > 0) {   // magnet: swirl around it, rainbow purity near it
            const dx = x - mx, dy = y - my, dd = Math.hypot(dx, dy), t = Math.max(0, 1 - dd / MR);
            if (t > 0) { const a = mg * 1.6 * t * t, ca = Math.cos(a), sa = Math.sin(a); bx = mx + dx * ca - dy * sa - wdx; by = my + dx * sa + dy * ca; hueBias = Math.atan2(dy, dx) * 180 / Math.PI * 2 + dd * 0.8; hueAmt = mg * t * 0.9; }
          }
          for (let k = 0; k < 3; k++) {
            if (k === 1) { sample(s, W, H, bx, by, 'clamp', tmp, 0); d[o + 1] = tmp[1]; continue; }
            const sg = k === 0 ? 1 : -1, ox = sg * (p.shift + p.conv * u * Math.abs(u)), oy = sg * p.conv * v * Math.abs(v) * 0.6;
            sample(s, W, H, bx - ox, by - oy, 'clamp', tmp, 0); d[o + k] = tmp[k];
          }
          const pa = pu * 0.45 * Math.max(0, noise(x / W, y / H) * 1.6 - 0.45) + hueAmt + wob * 0.3 * env;
          if (pa > 0) {
            const h = hueRGB(noise2(x / W, y / H) * 720 + hueBias + wob * y * 0.5);
            for (let k = 0; k < 3; k++) d[o + k] = d[o + k] * (1 + Math.min(1, pa) * (h[k] * 1.6 - 0.8));
          }
        }
      }
      return d;
    }) },

  { id: 'screenphoto', name: 'Screen photo', group: 'screen', kind: 'pixel', hint: 'A phone photo of a monitor: the camera’s pixels beat against the screen’s subpixel grid and throw up moiré rainbows, the screen is shot slightly off-square (keystone, angle), soft focus, glare from the room, and a dark band where the camera caught the refresh.',
    params: [{ k: 'pitch', t: 'range', label: 'Pitch', min: 1.5, max: 12, step: 0.1, def: 3.2, fmt: f1, rnd: [2, 6] },
      { k: 'angle', t: 'range', label: 'Angle', min: -15, max: 15, step: 0.1, def: 2, fmt: deg, rnd: [-6, 6] },
      { k: 'moire', t: 'range', label: 'Moiré', min: 0, max: 100, def: 65, fmt: pct, rnd: [30, 100] },
      { k: 'keystone', t: 'range', label: 'Keystone', min: -100, max: 100, def: 15, fmt: pct, rnd: [-40, 40] },
      { k: 'blur', t: 'range', label: 'Soft focus', min: 0, max: 100, def: 15, fmt: pct, rnd: [0, 50] },
      { k: 'glare', t: 'range', label: 'Glare', min: 0, max: 100, def: 25, fmt: pct, rnd: [0, 60] },
      { k: 'band', t: 'range', label: 'Refresh', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 60] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, pitch = Math.max(1.2, p.pitch), th = p.angle * Math.PI / 180, ca = Math.cos(th), sa = Math.sin(th);
      const ks = p.keystone / 100 * 0.18, mo = p.moire / 100, cx = (W - 1) / 2, cy = (H - 1) / 2, out = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
      const SS = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]], tmp = new Float32Array(3);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let acc0 = 0, acc1 = 0, acc2 = 0;
        for (const [jx, jy] of SS) {   // the camera pixel point-samples the screen a few times: aliasing → moiré
          const X = x - 0.5 + jx - cx, Y = y - 0.5 + jy - cy, pr = 1 + ks * (Y / (cy || 1));      // keystone: rows farther away shrink
          const ux = (X * ca + Y * sa) * pr + cx, uy = (-X * sa + Y * ca) * pr + cy;              // screen coordinates (image px)
          const gx = ux / pitch, gy = uy / pitch, cxp = Math.floor(gx), cyp = Math.floor(gy), fx = gx - cxp, fy = gy - cyp;
          sample(s, W, H, (cxp + 0.5) * pitch, (cyp + 0.5) * pitch, 'black', tmp, 0);              // the screen shows the image at its own resolution
          const sub = Math.min(2, Math.floor(fx * 3)), sfx = fx * 3 - sub, lit = (sfx > 0.12 && sfx < 0.88 && fy > 0.08 && fy < 0.92) ? 3 : 0;
          const m = (k, v) => v * (1 - mo) + (k === sub ? v * lit : 0) * mo;
          acc0 += m(0, tmp[0]); acc1 += m(1, tmp[1]); acc2 += m(2, tmp[2]);
        }
        const i = y * W + x; out[0][i] = acc0 / 4; out[1][i] = acc1 / 4; out[2][i] = acc2 / 4;
      }
      if (p.blur > 0) { const br = Math.max(1, Math.round(p.blur / 100 * Math.min(W, H) / 200)); for (const a of out) boxBlur(a, W, H, br); }
      const d = new Uint8ClampedArray(s.length), gl = p.glare / 100, gA = r() * 6.28, gx0 = W * (0.2 + r() * 0.6), gy0 = H * (0.2 + r() * 0.6), GR = Math.hypot(W, H) * 0.35;
      const bandY = r() * H, bandH = H * 0.12, bd = p.band / 100;
      for (let y = 0; y < H; y++) {
        const db = bd ? 1 - bd * 0.7 * Math.max(0, 1 - Math.abs(((y - bandY + H * 1.5) % H) - H / 2) / bandH) : 1;
        for (let x = 0; x < W; x++) {
          const i = y * W + x, o = i * 3;
          const u = ((x - gx0) * Math.cos(gA) + (y - gy0) * Math.sin(gA)) / GR, v = (-(x - gx0) * Math.sin(gA) + (y - gy0) * Math.cos(gA)) / (GR * 0.45);
          const g = gl ? gl * 0.55 * Math.max(0, 1 - u * u - v * v) : 0;
          for (let k = 0; k < 3; k++) { const a = out[k][i] * db; d[o + k] = 255 - (255 - a) * (1 - g); }
        }
      }
      return d;
    }) },

  { id: 'lcdsub', name: 'LCD subpixels', group: 'screen', kind: 'pixel', hint: 'The image as an LCD or OLED panel builds it, seen up close: each screen pixel is made of red, green and blue subpixels — RGB or BGR stripes, PenTile (shared R/B with doubled green) or a delta layout — with the black gaps between them (the screen-door effect).',
    params: [{ k: 'size', t: 'range', label: 'Pixel size', min: 3, max: 40, def: 9, fmt: px, rnd: [4, 18] },
      { k: 'layout', t: 'select', label: 'Layout', opts: [['rgb', 'RGB stripe'], ['bgr', 'BGR stripe'], ['pentile', 'PenTile'], ['delta', 'Delta']], def: 'rgb' },
      { k: 'gap', t: 'range', label: 'Screen door', min: 0, max: 100, def: 30, fmt: pct, rnd: [10, 60] },
      { k: 'boost', t: 'range', label: 'Brightness', min: 50, max: 400, def: 260, fmt: pct, rnd: [180, 320] },
      { k: 'glow', t: 'range', label: 'Glow', min: 0, max: 100, def: 15, fmt: pct, rnd: [0, 50] }],
    apply: art((s, p, c, W, H) => {
      const S = Math.max(3, p.size | 0), g = p.gap / 100, bo = p.boost / 100, N = W * H, cols = Math.ceil(W / S) + 1, rows = Math.ceil(H / S), tmp = new Float32Array(3);
      const C = new Float32Array(cols * rows * 3);   // each screen pixel's colour = the image averaged over it
      for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) { sample(s, W, H, (cx + 0.5) * S - 0.5, (cy + 0.5) * S - 0.5, 'clamp', tmp, 0); C.set(tmp, (cy * cols + cx) * 3); }
      const out = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const row = Math.floor(y / S), shift = p.layout === 'delta' && row % 2 ? S / 2 : 0, xx = x + shift, col = Math.floor(xx / S);
        const fx = (xx - col * S) / S, fy = (y - row * S) / S, ci = (Math.min(rows - 1, row) * cols + Math.min(cols - 1, col)) * 3, i = y * W + x;
        const inY = fy > g * 0.28 && fy < 1 - g * 0.28;
        if (p.layout === 'pentile') {   // left half: R or B (alternating), right half: G
          const half = fx < 0.5 ? 0 : 1, f = (half ? fx - 0.5 : fx) * 2, on = inY && f > g * 0.25 && f < 1 - g * 0.25;
          if (!on) continue;
          if (half) out[1][i] = C[ci + 1] * bo * 1.3; else { const ch = (row + col) % 2 ? 2 : 0; out[ch][i] = C[ci + ch] * bo * 1.6; }
          continue;
        }
        const sub = Math.min(2, Math.floor(fx * 3)), sf = fx * 3 - sub, on = inY && sf > g * 0.3 && sf < 1 - g * 0.3; if (!on) continue;
        const ch = p.layout === 'bgr' ? 2 - sub : sub;
        out[ch][i] = C[ci + ch] * bo;
      }
      if (p.glow > 0) for (const a of out) { const b = a.slice(); boxBlur(b, W, H, Math.max(1, Math.round(S / 3))); for (let i = 0; i < N; i++) a[i] += b[i] * p.glow / 100; }
      const d = new Uint8ClampedArray(s.length); for (let i = 0; i < N; i++) { d[i * 3] = out[0][i]; d[i * 3 + 1] = out[1][i]; d[i * 3 + 2] = out[2][i]; }
      return d;
    }) },

  { id: 'panelfaults', name: 'Panel faults', group: 'screen', kind: 'pixel', hint: 'A failing LCD: dead (black) and stuck (lit red, green, blue or white) pixels, clusters of them, driver line faults (single rows or columns stuck on a colour or dead), a failed column driver that repeats or shifts a band of the picture, and sync tearing.',
    params: [{ k: 'size', t: 'range', label: 'Pixel size', min: 1, max: 16, def: 2, fmt: px, rnd: [1, 6] },
      { k: 'dead', t: 'range', label: 'Dead', min: 0, max: 500, def: 30, rnd: [0, 200] },
      { k: 'stuck', t: 'range', label: 'Stuck', min: 0, max: 500, def: 30, rnd: [0, 200] },
      { k: 'clusters', t: 'range', label: 'Clusters', min: 0, max: 20, def: 2, rnd: [0, 8] },
      { k: 'lines', t: 'range', label: 'Line faults', min: 0, max: 30, def: 4, rnd: [0, 14] },
      { k: 'dir', t: 'seg', label: 'Lines', opts: [['v', 'Columns'], ['h', 'Rows'], ['both', 'Both']], def: 'v' },
      { k: 'bands', t: 'range', label: 'Driver bands', min: 0, max: 8, def: 1, rnd: [0, 4] },
      { k: 'tears', t: 'range', label: 'Tears', min: 0, max: 12, def: 0, rnd: [0, 5] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = s.slice(), S = Math.max(1, p.size | 0);
      const STUCK = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [255, 0, 255], [0, 255, 255]];
      const cell = (cx, cy, C) => { if (cx < 0 || cy < 0) return; for (let y = cy * S; y < Math.min(H, cy * S + S); y++) for (let x = cx * S; x < Math.min(W, cx * S + S); x++) d.set(C, (y * W + x) * 3); };
      const cw = Math.ceil(W / S), ch = Math.ceil(H / S);
      for (let t = 0; t < (p.tears | 0); t++) {   // sync tearing: everything below a line is from a shifted frame
        const y0 = Math.floor(r() * H), y1 = Math.min(H, y0 + Math.floor(H * (0.05 + r() * 0.3))), sh = Math.round((r() * 2 - 1) * W * 0.12);
        for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 3, q = (y * W + mir(x - sh, W)) * 3; d[o] = s[q]; d[o + 1] = s[q + 1]; d[o + 2] = s[q + 2]; }
      }
      for (let b = 0; b < (p.bands | 0); b++) {   // failed column driver: a band repeats its neighbour, or slips
        const bw = Math.max(2, Math.floor(W * (0.03 + r() * 0.12))), x0 = Math.floor(r() * (W - bw)), mode = r(), sh = Math.round((r() * 2 - 1) * H * 0.2), dim = 0.55 + r() * 0.3;
        for (let y = 0; y < H; y++) for (let x = x0; x < x0 + bw; x++) {
          const o = (y * W + x) * 3, q = mode < 0.4 ? (y * W + mir(x - bw, W)) * 3 : mode < 0.75 ? (mir(y - sh, H) * W + x) * 3 : o;
          d[o] = d[q] * (mode >= 0.75 ? dim : 1); d[o + 1] = d[q + 1] * (mode >= 0.75 ? dim * 0.9 : 1); d[o + 2] = d[q + 2] * (mode >= 0.75 ? dim * 1.1 : 1);
        }
      }
      for (let q = 0; q < (p.lines | 0); q++) {
        const vert = p.dir === 'v' || (p.dir === 'both' && r() < 0.5), w = 1 + Math.floor(r() * r() * 3) * S, C = r() < 0.35 ? [0, 0, 0] : STUCK[Math.floor(r() * STUCK.length)];
        const part = r() < 0.3, a0 = part ? r() * 0.7 : 0, a1 = part ? a0 + 0.2 + r() * 0.3 : 1;
        if (vert) { const x0 = Math.floor(r() * W); for (let y = Math.floor(a0 * H); y < Math.min(H, a1 * H); y++) for (let x = x0; x < Math.min(W, x0 + w); x++) d.set(C, (y * W + x) * 3); }
        else { const y0 = Math.floor(r() * H); for (let y = y0; y < Math.min(H, y0 + w); y++) for (let x = Math.floor(a0 * W); x < Math.min(W, a1 * W); x++) d.set(C, (y * W + x) * 3); }
      }
      for (let q = 0; q < (p.clusters | 0); q++) {
        const x0 = r() * cw, y0 = r() * ch, n = 4 + Math.floor(r() * 30), C = r() < 0.6 ? [0, 0, 0] : STUCK[Math.floor(r() * STUCK.length)];
        for (let k = 0; k < n; k++) cell(Math.floor(x0 + gauss(r) * 2.5), Math.floor(y0 + gauss(r) * 2.5), C);
      }
      for (let q = 0; q < (p.dead | 0); q++) cell(Math.floor(r() * cw), Math.floor(r() * ch), [0, 0, 0]);
      for (let q = 0; q < (p.stuck | 0); q++) cell(Math.floor(r() * cw), Math.floor(r() * ch), STUCK[Math.floor(r() * STUCK.length)]);
      return d;
    }) },

  { id: 'screencrack', name: 'Cracked screen', group: 'screen', kind: 'pixel', hint: 'A dropped panel: cracks branch out from the impact, the glass pieces shift slightly, liquid crystal leaks into a black ink blot with a rainbow rim, and broken drivers throw coloured lines down the screen.',
    params: [{ k: 'impacts', t: 'range', label: 'Impacts', min: 1, max: 6, def: 1, rnd: [1, 3] },
      { k: 'ix', t: 'range', label: 'Impact X', min: 0, max: 100, def: 62, fmt: pct, rnd: [15, 85] },
      { k: 'iy', t: 'range', label: 'Impact Y', min: 0, max: 100, def: 38, fmt: pct, rnd: [15, 85] },
      { k: 'cracks', t: 'range', label: 'Cracks', min: 3, max: 40, def: 14, rnd: [6, 28] },
      { k: 'branch', t: 'range', label: 'Branching', min: 0, max: 100, def: 40, fmt: pct, rnd: [10, 80] },
      { k: 'bleed', t: 'range', label: 'Ink bleed', min: 0, max: 100, def: 35, fmt: pct, rnd: [0, 80] },
      { k: 'rainbow', t: 'range', label: 'Rainbow', min: 0, max: 100, def: 50, fmt: pct, rnd: [10, 90] },
      { k: 'shift', t: 'range', label: 'Shards', min: 0, max: 12, def: 2, fmt: px, rnd: [0, 6] },
      { k: 'lines', t: 'range', label: 'Driver lines', min: 0, max: 20, def: 4, rnd: [0, 10] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, D = Math.hypot(W, H), sz = Math.max(1, Math.min(W, H) / 500);
      const hits = [[p.ix / 100 * (W - 1), p.iy / 100 * (H - 1)]]; for (let k = 1; k < (p.impacts | 0); k++) hits.push([r() * W, r() * H]);
      // 1) shards: around each impact, sectors between the main crack angles slide a little
      const sectors = hits.map(() => { const n = Math.max(3, p.cracks | 0), a = Array.from({ length: n }, () => r() * 6.2832).sort((x, y) => x - y); return { a, v: a.map(() => [gauss(r) * p.shift, gauss(r) * p.shift]) }; });
      const d = new Float32Array(s.length), tmp = new Float32Array(3), reach = D * 0.55;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let bi = 0, bd = Infinity; hits.forEach(([hx, hy], k) => { const dd = Math.hypot(x - hx, y - hy); if (dd < bd) { bd = dd; bi = k; } });
        const [hx, hy] = hits[bi], { a, v } = sectors[bi], ang = (Math.atan2(y - hy, x - hx) + 6.2832) % 6.2832;
        let si = a.findIndex(t => t > ang); si = si < 0 ? 0 : si;
        const fade = Math.max(0, 1 - bd / reach), sx = v[si][0] * fade, sy = v[si][1] * fade;
        sample(s, W, H, x - sx, y - sy, 'clamp', tmp, 0); const o = (y * W + x) * 3; d[o] = tmp[0]; d[o + 1] = tmp[1]; d[o + 2] = tmp[2];
      }
      // 2) ink bleed: black blot with a liquid-crystal rainbow rim
      if (p.bleed > 0) hits.forEach(([hx, hy], k) => {
        const R0 = p.bleed / 100 * Math.min(W, H) * (k ? 0.12 : 0.22), wb = [r(), r(), r()].map(t => t * 6.28), rb = p.rainbow / 100;
        const x0 = Math.max(0, Math.floor(hx - R0 * 2)), x1 = Math.min(W - 1, Math.ceil(hx + R0 * 2)), y0 = Math.max(0, Math.floor(hy - R0 * 2)), y1 = Math.min(H - 1, Math.ceil(hy + R0 * 2));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const an = Math.atan2(y - hy, x - hx), rr = R0 * (1 + 0.25 * Math.sin(3 * an + wb[0]) + 0.15 * Math.sin(5 * an + wb[1]) + 0.08 * Math.sin(11 * an + wb[2])), t = Math.hypot(x - hx, y - hy) / Math.max(1, rr), o = (y * W + x) * 3;
          if (t < 1) { const m = Math.min(1, (1 - t) * 4); for (let q = 0; q < 3; q++) d[o + q] *= 1 - m * 0.97; }
          if (t > 0.7 && t < 1.6 && rb) { const h = hueRGB(t * 540 + an * 60), m = rb * 0.7 * Math.max(0, 1 - Math.abs(t - 1.05) / 0.45); for (let q = 0; q < 3; q++) d[o + q] += (h[q] * 255 - d[o + q]) * m; }
        }
      });
      // 3) cracks: branching random walks drawn as bright hairlines with a dark edge
      const rb = p.rainbow / 100, walk = (x, y, a, len, depth) => {
        let t = 0;
        while (t < len && x >= 0 && y >= 0 && x < W && y < H) {
          a += gauss(r) * 0.025 + (r() < 0.025 ? gauss(r) * 0.45 : 0); const st = 2.2 * sz; x += Math.cos(a) * st; y += Math.sin(a) * st; t += st;   // glass: nearly straight runs with sudden kinks
          dab(d, W, H, x + 0.7 * sz, y + 0.7 * sz, 0.9 * sz, [10, 10, 12], 0.5);
          const h = hueRGB(t * 3 + depth * 90), lc = [225 + (h[0] - 0.5) * 60 * rb, 228 + (h[1] - 0.5) * 60 * rb, 235 + (h[2] - 0.5) * 60 * rb];
          dab(d, W, H, x, y, (depth ? 0.45 : 0.7) * sz, lc, 0.85);
          if (depth < 3 && r() < p.branch / 100 * 0.03) walk(x, y, a + (r() < 0.5 ? 1 : -1) * (0.5 + r() * 0.9), (len - t) * (0.25 + r() * 0.45), depth + 1);
        }
      };
      hits.forEach(([hx, hy], k) => { for (const an of sectors[k].a) walk(hx, hy, an, D * (k ? 0.25 : 0.45) * (0.35 + r() * 0.65), 0); dab(d, W, H, hx, hy, 3 * sz, [235, 238, 242], 0.9); });
      // 4) broken drivers: full-height coloured lines near the damage
      const LC = [[255, 0, 255], [0, 255, 0], [255, 255, 255], [0, 255, 255], [255, 255, 0]];
      for (let q = 0; q < (p.lines | 0); q++) {
        const [hx] = hits[Math.floor(r() * hits.length)], x0 = Math.max(0, Math.min(W - 1, Math.round(hx + gauss(r) * W * 0.12))), w = 1 + Math.floor(r() * 3) * Math.ceil(sz), C = LC[Math.floor(r() * LC.length)];
        for (let y = 0; y < H; y++) for (let x = x0; x < Math.min(W, x0 + w); x++) { const o = (y * W + x) * 3; d[o] = C[0]; d[o + 1] = C[1]; d[o + 2] = C[2]; }
      }
      return Uint8ClampedArray.from(d);
    }) },

  { id: 'backlight', name: 'Backlight', group: 'screen', kind: 'pixel', hint: 'An uneven panel: light bleeding in from the edges and IPS glow in the corners (most visible in the dark parts), mura — blotchy unevenness — a TN panel seen off-axis (top or bottom darkens and inverts), and a dead dimming zone.',
    params: [{ k: 'bleed', t: 'range', label: 'Edge bleed', min: 0, max: 100, def: 40, fmt: pct, rnd: [10, 80] },
      { k: 'glow', t: 'range', label: 'IPS glow', min: 0, max: 100, def: 20, fmt: pct, rnd: [0, 60] },
      { k: 'mura', t: 'range', label: 'Mura', min: 0, max: 100, def: 20, fmt: pct, rnd: [0, 60] },
      { k: 'tn', t: 'range', label: 'TN angle', min: -100, max: 100, def: 0, fmt: pct, rnd: [-70, 70] },
      { k: 'dim', t: 'range', label: 'Dead zone', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 70] },
      { k: 'zone', t: 'select', label: 'Zone', opts: [['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom'], ['patch', 'Patch']], def: 'bottom' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = new Uint8ClampedArray(s.length), mn = Math.min(W, H);
      const spots = []; for (let k = 0; k < 6 + Math.floor(r() * 5); k++) { const e = Math.floor(r() * 4), t = r(); spots.push([e === 0 ? 0 : e === 1 ? W - 1 : t * W, e === 2 ? 0 : e === 3 ? H - 1 : t * H, mn * (0.06 + r() * 0.14), 0.5 + r() * 0.5]); }
      const mura = valueNoise(r, 7, 5), mura2 = valueNoise(r, 17, 11), px0 = r() * 0.6 + 0.2, py0 = r() * 0.6 + 0.2;
      const bl = p.bleed / 100, gl = p.glow / 100, mu = p.mura / 100, tn = p.tn / 100, dm = p.dim / 100;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3, l = lumAt(s, o) / 255, dark = 1 - l;
        let add = 0;
        if (bl) for (const [sx, sy, sr, a] of spots) { const q = Math.hypot(x - sx, y - sy) / sr; if (q < 3) add += bl * a * Math.exp(-q * q) * 120; }
        if (gl) { const u = x / (W - 1 || 1), v = y / (H - 1 || 1); for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const q = Math.hypot(u - cx, (v - cy) * H / W) * 3.2; add += gl * Math.exp(-q * q) * 90; } }
        const mf = 1 + mu * ((mura(x / W, y / H) - 0.5) * 0.5 + (mura2(x / W, y / H) - 0.5) * 0.18);
        let z = 1;
        if (dm) { const u = x / W, v = y / H, t = p.zone === 'left' ? 0.3 - u : p.zone === 'right' ? u - 0.7 : p.zone === 'top' ? 0.3 - v : p.zone === 'bottom' ? v - 0.7 : 0.18 - Math.hypot(u - px0, v - py0); z = 1 - dm * 0.85 * Math.max(0, Math.min(1, t * 12 + 0.5)); }
        const ang = tn * (H > 1 ? (y / (H - 1)) * 2 - 1 : 0);
        for (let k = 0; k < 3; k++) {
          let v = s[o + k] / 255;
          if (ang > 0) { v = Math.pow(v, 1 + ang * 1.6); if (ang > 0.55) v = v + (1 - v - v) * Math.min(1, (ang - 0.55) * 2.2); }   // looking from below: darkens, then inverts
          else if (ang < 0) v = 1 - Math.pow(1 - v, 1 - ang * 1.4);                                                                 // from above: washes out
          d[o + k] = (v * 255 * mf + add * dark * (k === 2 ? 1.08 : 1)) * z;
        }
      }
      return d;
    }) },

  { id: 'burnin', name: 'Burn-in', group: 'screen', kind: 'pixel', hint: 'Something stayed on screen too long and left a ghost: a status bar, taskbar and logo, the shapes of Image B, or an older frame of this picture. OLED burn-in wears the blue first, so the ghost goes yellowish; Grey is plain dimming; Magenta mimics plasma.',
    usesB: p => p.source === 'b',
    params: [{ k: 'source', t: 'select', label: 'Burned in', opts: [['ui', 'Status bar & taskbar'], ['b', 'Image B'], ['self', 'Older frame']], def: 'ui' },
      { k: 'amt', t: 'range', label: 'Strength', min: 0, max: 100, def: 35, fmt: pct, rnd: [15, 70] },
      { k: 'tint', t: 'select', label: 'Wear', opts: [['oled', 'OLED (yellow)'], ['grey', 'Grey'], ['magenta', 'Plasma (magenta)']], def: 'oled' },
      { k: 'dx', t: 'range', label: 'Offset X', min: -300, max: 300, def: 40, fmt: px, rnd: [-120, 120] },
      { k: 'dy', t: 'range', label: 'Offset Y', min: -300, max: 300, def: 20, fmt: px, rnd: [-80, 80] }],
    apply: art((s, p, c, W, H) => {
      const N = W * H, P = new Float32Array(N);
      if (p.source === 'ui') {   // a generic phone/desktop chrome: top bar, bottom bar with icons, a logo, a clock
        const tb = Math.max(2, Math.round(H * 0.045)), bb = Math.max(3, Math.round(H * 0.075)), ic = Math.max(2, Math.round(bb * 0.6));
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          let v = 0;
          if (y < tb) v = 0.55;
          if (y >= H - bb) { v = 0.4; const slot = Math.floor(x / (ic * 1.8)), fx = x - slot * ic * 1.8, cy = y - (H - bb + (bb - ic) / 2); if (slot > 0 && slot < 9 && fx < ic && cy >= 0 && cy < ic) v = 1; }
          if (y < tb && x > W - tb * 6 && x < W - tb * 0.6) v = 1;                                                   // clock / battery
          const lx = W * 0.88, ly = H * 0.14, lr = Math.min(W, H) * 0.045; if (Math.hypot(x - lx, y - ly) < lr) v = 0.9; // channel logo
          P[y * W + x] = v;
        }
      } else {
        const src = p.source === 'b' && c.partner && c.partner.length === s.length ? c.partner : s;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = Math.round(x - p.dx), sy = Math.round(y - p.dy); P[y * W + x] = sx < 0 || sy < 0 || sx >= W || sy >= H ? 0 : lumAt(src, (sy * W + sx) * 3) / 255; }
      }
      const wear = { oled: [0.35, 0.55, 1], grey: [1, 1, 1], magenta: [0.55, 1, 0.6] }[p.tint] || [1, 1, 1], a = p.amt / 100 * 0.9, d = new Uint8ClampedArray(s.length);
      for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) d[i * 3 + k] = s[i * 3 + k] * (1 - a * P[i] * wear[k]);
      return d;
    }) },
];
