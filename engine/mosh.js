// Mosh family: motion-vector glitches. Datamosh (macroblocks reusing motion vectors over stale
// frames), Flow melt (the same idea per pixel, along a smooth field) and Block trails (a block
// stamped along a path, like a dragged window on a frozen desktop).
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, copyPx, boxBlur } from './art.js';

const pct = v => v + '%';
const px = v => v + ' px';
const deg = v => v + '°';

/** Rotate (x, y) by `a` radians in place on two arrays at index k. */
function rot(VX, VY, k, ca, sa) { const x = VX[k], y = VY[k]; VX[k] = x * ca - y * sa; VY[k] = x * sa + y * ca; }

/** Mean luminance per B×B block (bw×bh grid). */
function blockLum(s, W, H, B, bw, bh) {
  const L = new Float32Array(bw * bh), N = new Float32Array(bw * bh);
  for (let y = 0; y < H; y++) { const by = (y / B) | 0; for (let x = 0; x < W; x++) { const k = by * bw + ((x / B) | 0); L[k] += lumAt(s, (y * W + x) * 3); N[k]++; } }
  for (let k = 0; k < L.length; k++) L[k] /= N[k] || 1;
  return L;
}

// ---------- Flow melt fields: unit-scale vectors (max |v| = 1) per pixel ----------
function curlField(W, H, scale, r, VX, VY) {
  const waves = [];
  for (let k = 0; k < 6; k++) {
    const th = r() * Math.PI, f = 2 * Math.PI / scale * (0.6 + 0.8 * r());
    waves.push([f * Math.cos(th), f * Math.sin(th), r() * 6.283, 1 / (1 + k * 0.35)]);
  }
  // psi = Σ a·sin(kx·x + ky·y + ph);  v = (∂psi/∂y, −∂psi/∂x) is divergence-free (curl noise)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let vx = 0, vy = 0;
    for (const [kx, ky, ph, a] of waves) { const c = a * Math.cos(kx * x + ky * y + ph); vx += ky * c; vy -= kx * c; }
    const i = y * W + x; VX[i] = vx; VY[i] = vy;
  }
}
function gradField(s, W, H, scale, bloom, VX, VY) {
  const L = new Float32Array(W * H);
  for (let j = 0, i = 0; j < L.length; j++, i += 3) L[j] = lumAt(s, i);
  const rad = Math.max(1, Math.round(scale / 10));
  boxBlur(L, W, H, rad); boxBlur(L, W, H, rad);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const gx = L[y * W + Math.min(W - 1, x + 1)] - L[y * W + Math.max(0, x - 1)];
    const gy = L[Math.min(H - 1, y + 1) * W + x] - L[Math.max(0, y - 1) * W + x], i = y * W + x;
    if (bloom) { VX[i] = -gx; VY[i] = -gy; } else { VX[i] = -gy; VY[i] = gx; }   // bloom: down the gradient; contour: along it
  }
}
function normalize(VX, VY) {
  let m = 0; for (let i = 0; i < VX.length; i++) m = Math.max(m, VX[i] * VX[i] + VY[i] * VY[i]);
  m = Math.sqrt(m) || 1; for (let i = 0; i < VX.length; i++) { VX[i] /= m; VY[i] /= m; }
}

export const MOSH_EFFECTS = [
  { id: 'datamosh', name: 'Datamosh', group: 'mosh', kind: 'pixel', hint: 'Fake P-frames: macroblocks keep reusing their motion vectors on stale pixels, so the image bleeds and drags. Bloom pushes out of bright areas, Contour flows along edges, Radial + Angle makes spirals.',
    params: [{ k: 'blk', t: 'range', label: 'Block', min: 8, max: 48, step: 8, def: 16, fmt: px },
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 10, fmt: px, rnd: [3, 32] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 6, rnd: [2, 14] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 60, fmt: pct, rnd: [30, 100] },
      { k: 'flow', t: 'select', label: 'Vectors', opts: [['swirl', 'Coherent'], ['chaos', 'Chaotic'], ['bloom', 'Bloom (brightness)'], ['contour', 'Contour (edges)'], ['radial', 'Radial / spiral'], ['dir', 'Directional']], def: 'swirl' },
      { k: 'angle', t: 'range', label: 'Angle', min: 0, max: 360, def: 0, fmt: deg, rnd: [0, 360] },
      { k: 'refresh', t: 'range', label: 'Refresh', min: 0, max: 60, def: 0, fmt: pct, rnd: [0, 12] },
      { k: 'resid', t: 'range', label: 'Residual', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 50] },
      { k: 'interp', t: 'seg', label: 'Motion field', opts: [['block', 'Blocky'], ['smooth', 'Smooth']], def: 'block', rnd: [0, 0.3] }],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, M = p.motion;
      const FX = new Float32Array(n), FY = new Float32Array(n), on = new Uint8Array(n);
      // The RNG draw order for Coherent/Chaotic is unchanged from 3.1, so old recipes render identically.
      const a1 = r() * 6.283, a2 = r() * 6.283, a3 = r() * 6.283, a4 = r() * 6.283;
      const flow = p.flow || 'swirl', ang = (p.angle || 0) * Math.PI / 180;
      let Lb = null, gmax = 1;
      if (flow === 'bloom' || flow === 'contour') {
        Lb = blockLum(s, W, H, B, bw, bh); gmax = 0;
        const g = (bx, by) => Lb[Math.min(bh - 1, Math.max(0, by)) * bw + Math.min(bw - 1, Math.max(0, bx))];
        for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) gmax = Math.max(gmax, Math.hypot(g(bx + 1, by) - g(bx - 1, by), g(bx, by + 1) - g(bx, by - 1)));
        gmax = gmax || 1;
        Lb.g = g;
      }
      const cx0 = W / 2, cy0 = H / 2;
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const k = by * bw + bx;
        if (flow === 'chaos') { FX[k] = (r() * 2 - 1) * M; FY[k] = (r() * 2 - 1) * M; }
        else if (flow === 'bloom' || flow === 'contour') {
          const gx = Lb.g(bx + 1, by) - Lb.g(bx - 1, by), gy = Lb.g(bx, by + 1) - Lb.g(bx, by - 1);
          if (flow === 'bloom') { FX[k] = -gx / gmax * M; FY[k] = -gy / gmax * M; } else { FX[k] = -gy / gmax * M; FY[k] = gx / gmax * M; }
        } else if (flow === 'radial') {
          const dx = (bx + 0.5) * B - cx0, dy = (by + 0.5) * B - cy0, d = Math.hypot(dx, dy) || 1;
          FX[k] = dx / d * M; FY[k] = dy / d * M;
        } else if (flow === 'dir') { FX[k] = M; FY[k] = 0; }
        else { FX[k] = M * (Math.sin(bx * 0.35 + a1) + 0.6 * Math.sin(by * 0.5 + a2)) / 1.6; FY[k] = M * (Math.cos(by * 0.35 + a3) + 0.6 * Math.cos(bx * 0.45 + a4)) / 1.6; }
        if (ang) rot(FX, FY, k, Math.cos(ang), Math.sin(ang));
        on[k] = r() < p.cover / 100 ? 1 : 0;
      }
      // residual is re-added every frame and compounds, so the slider maps to 0–30 % per frame (100 % ≈ strong outlines, not a full restore)
      const frames = p.frames | 0, refresh = (p.refresh || 0) / 100, resid = (p.resid || 0) / 100 * 0.3;
      // Gather map: pixel i takes pixel src[i] of the previous frame (identity outside moving blocks).
      const src = new Int32Array(W * H);
      if (p.interp === 'smooth') {
        // per-pixel vectors: bilinear blend of the block vectors (masked by coverage) → liquid, no block edges
        const VX = new Float32Array(n), VY = new Float32Array(n);
        for (let k = 0; k < n; k++) { VX[k] = on[k] ? FX[k] : 0; VY[k] = on[k] ? FY[k] : 0; }
        for (let y = 0; y < H; y++) {
          let gy = (y + 0.5) / B - 0.5; gy = gy < 0 ? 0 : gy > bh - 1 ? bh - 1 : gy; const y0 = gy | 0, y1 = Math.min(bh - 1, y0 + 1), fy = gy - y0;
          for (let x = 0; x < W; x++) {
            let gx = (x + 0.5) / B - 0.5; gx = gx < 0 ? 0 : gx > bw - 1 ? bw - 1 : gx; const x0 = gx | 0, x1 = Math.min(bw - 1, x0 + 1), fx = gx - x0;
            const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            const vx = VX[y0 * bw + x0] * w00 + VX[y0 * bw + x1] * w10 + VX[y1 * bw + x0] * w01 + VX[y1 * bw + x1] * w11;
            const vy = VY[y0 * bw + x0] * w00 + VY[y0 * bw + x1] * w10 + VY[y1 * bw + x0] * w01 + VY[y1 * bw + x1] * w11;
            src[y * W + x] = mir(y - vy, H) * W + mir(x - vx, W);
          }
        }
      } else {
        for (let i = 0; i < src.length; i++) src[i] = i;
        for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
          const k = by * bw + bx; if (!on[k]) continue;
          const vx = Math.round(FX[k]), vy = Math.round(FY[k]);
          for (let y = by * B; y < Math.min(H, by * B + B); y++) for (let x = bx * B; x < Math.min(W, bx * B + B); x++) src[y * W + x] = mir(y - vy, H) * W + mir(x - vx, W);
        }
      }
      let cur = s.slice();
      for (let f = 0; f < frames; f++) {
        const nxt = new Uint8ClampedArray(cur.length);
        for (let i = 0, N = W * H; i < N; i++) copyPx(nxt, i * 3, cur, src[i] * 3);
        if (resid > 0) {          // the new frame's residual (detail the vectors can't explain) leaks in → ghost outlines
          for (let i = 0, N = W * H; i < N; i++) { const a = i * 3, b = src[i] * 3; if (a === b) continue;
            nxt[a] += resid * (s[a] - s[b]); nxt[a + 1] += resid * (s[a + 1] - s[b + 1]); nxt[a + 2] += resid * (s[a + 2] - s[b + 2]); }
        }
        if (refresh > 0) {        // intra-refresh: some moving blocks get a clean I-block this frame
          for (let k = 0; k < n; k++) {
            if (!on[k] || r() >= refresh) continue;
            const bx = k % bw, by = (k / bw) | 0;
            for (let y = by * B; y < Math.min(H, by * B + B); y++) { const a = (y * W + bx * B) * 3, z = (y * W + Math.min(W, bx * B + B)) * 3; nxt.set(s.subarray(a, z), a); }
          }
        }
        cur = nxt;
      }
      return cur;
    }) },

  { id: 'flowmelt', name: 'Flow melt', group: 'mosh', kind: 'pixel', hint: 'Datamosh per pixel: every pixel is dragged along a smooth flow field for N steps. Sharp keeps hard smears; Soft melts.',
    params: [{ k: 'field', t: 'select', label: 'Field', opts: [['curl', 'Curl noise'], ['contour', 'Along edges'], ['bloom', 'Brightness bloom'], ['vortex', 'Vortex'], ['wind', 'Wind']], def: 'curl' },
      { k: 'speed', t: 'range', label: 'Speed', min: 0, max: 8, step: 0.5, def: 2, fmt: px, rnd: [1, 5] },
      { k: 'steps', t: 'range', label: 'Steps', min: 1, max: 40, def: 12, rnd: [4, 30] },
      { k: 'scale', t: 'range', label: 'Scale', min: 10, max: 400, def: 120, fmt: px, rnd: [40, 300] },
      { k: 'angle', t: 'range', label: 'Angle', min: 0, max: 360, def: 0, fmt: deg, rnd: [0, 360] },
      { k: 'interp', t: 'seg', label: 'Sampling', opts: [['sharp', 'Sharp'], ['soft', 'Soft']], def: 'sharp', rnd: [0, 0.35] }],
    apply: art((s, p, c, W, H) => {
      const N = W * H, VX = new Float32Array(N), VY = new Float32Array(N), r = c.rng, sc = Math.max(4, p.scale);
      if (p.field === 'contour' || p.field === 'bloom') gradField(s, W, H, sc, p.field === 'bloom', VX, VY);
      else if (p.field === 'vortex') {
        const cx = W / 2, cy = H / 2, R = sc * 1.5;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1, q = d / R, m = q * Math.exp(0.5 - 0.5 * q * q);
          VX[y * W + x] = -dy / d * m; VY[y * W + x] = dx / d * m;
        }
      } else {
        curlField(W, H, sc, r, VX, VY);
        if (p.field === 'wind') { normalize(VX, VY); for (let i = 0; i < N; i++) { VX[i] = 1 + 0.4 * VX[i]; VY[i] *= 0.4; } }
      }
      normalize(VX, VY);
      const ang = (p.angle || 0) * Math.PI / 180;
      if (ang) { const ca = Math.cos(ang), sa = Math.sin(ang); for (let i = 0; i < N; i++) rot(VX, VY, i, ca, sa); }
      const sp = p.speed, steps = p.steps | 0;
      if (!sp || !steps) return s.slice();
      let cur = s.slice();
      if (p.interp === 'soft') {
        // semi-Lagrangian advection with bilinear sampling: 4 taps + weights precomputed (static field)
        const I = new Int32Array(N * 4), Wt = new Float32Array(N * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x; let sx = x - VX[i] * sp, sy = y - VY[i] * sp;
          sx = sx < 0 ? 0 : sx > W - 1 ? W - 1 : sx; sy = sy < 0 ? 0 : sy > H - 1 ? H - 1 : sy;
          const x0 = sx | 0, y0 = sy | 0, x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), fx = sx - x0, fy = sy - y0, q = i * 4;
          I[q] = y0 * W + x0; I[q + 1] = y0 * W + x1; I[q + 2] = y1 * W + x0; I[q + 3] = y1 * W + x1;
          Wt[q] = (1 - fx) * (1 - fy); Wt[q + 1] = fx * (1 - fy); Wt[q + 2] = (1 - fx) * fy; Wt[q + 3] = fx * fy;
        }
        for (let t = 0; t < steps; t++) {
          const nxt = new Uint8ClampedArray(cur.length);
          for (let i = 0; i < N; i++) { const q = i * 4, a = I[q] * 3, b = I[q + 1] * 3, c2 = I[q + 2] * 3, d = I[q + 3] * 3, w0 = Wt[q], w1 = Wt[q + 1], w2 = Wt[q + 2], w3 = Wt[q + 3], o = i * 3;
            nxt[o] = cur[a] * w0 + cur[b] * w1 + cur[c2] * w2 + cur[d] * w3;
            nxt[o + 1] = cur[a + 1] * w0 + cur[b + 1] * w1 + cur[c2 + 1] * w2 + cur[d + 1] * w3;
            nxt[o + 2] = cur[a + 2] * w0 + cur[b + 2] * w1 + cur[c2 + 2] * w2 + cur[d + 2] * w3; }
          cur = nxt;
        }
      } else {
        const src = new Int32Array(N);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; src[i] = mir(y - VY[i] * sp, H) * W + mir(x - VX[i] * sp, W); }
        for (let t = 0; t < steps; t++) { const nxt = new Uint8ClampedArray(cur.length); for (let i = 0; i < N; i++) copyPx(nxt, i * 3, cur, src[i] * 3); cur = nxt; }
      }
      return cur;
    }) },

  { id: 'blocktrails', name: 'Block trails', group: 'mosh', kind: 'pixel', hint: 'A block of the image stamped over and over along a path — the frozen-desktop window-drag smear.',
    params: [{ k: 'count', t: 'range', label: 'Trails', min: 1, max: 40, def: 8, rnd: [2, 18] },
      { k: 'size', t: 'range', label: 'Block', min: 8, max: 160, def: 48, fmt: px, rnd: [16, 110] },
      { k: 'copies', t: 'range', label: 'Copies', min: 2, max: 80, def: 24, rnd: [8, 60] },
      { k: 'step', t: 'range', label: 'Spacing', min: 1, max: 24, def: 4, fmt: px, rnd: [1, 10] },
      { k: 'curve', t: 'range', label: 'Curve', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 60] },
      { k: 'dir', t: 'select', label: 'Direction', opts: [['shared', 'Shared (random)'], ['random', 'Each random'], ['down', 'Down'], ['up', 'Up'], ['right', 'Right'], ['left', 'Left']], def: 'shared' },
      { k: 'order', t: 'seg', label: 'On top', opts: [['head', 'Head'], ['tail', 'Tail']], def: 'head' }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, d = s.slice(), bs = Math.max(2, Math.min(p.size | 0, W, H)), shared = r() * 6.283;
      const FIX = { down: Math.PI / 2, up: -Math.PI / 2, right: 0, left: Math.PI };
      for (let t = 0; t < (p.count | 0); t++) {
        const x0 = Math.floor(r() * (W - bs + 1)), y0 = Math.floor(r() * (H - bs + 1)), jit = (r() - 0.5) * 0.3, any = r() * 6.283, bend = (r() * 2 - 1) * p.curve / 100 * 0.12;
        let a = p.dir === 'random' ? any : p.dir in FIX ? FIX[p.dir] : shared + jit, px0 = x0, py0 = y0;
        const path = [];
        for (let k = 0; k < (p.copies | 0); k++) { a += bend; px0 += Math.cos(a) * p.step; py0 += Math.sin(a) * p.step; path.push([Math.round(px0), Math.round(py0)]); }
        if (p.order === 'tail') path.reverse();
        for (const [qx, qy] of path) {
          for (let y = 0; y < bs; y++) {
            const ty = qy + y; if (ty < 0 || ty >= H) continue;
            for (let x = 0; x < bs; x++) { const tx = qx + x; if (tx < 0 || tx >= W) continue; copyPx(d, (ty * W + tx) * 3, s, ((y0 + y) * W + x0 + x) * 3); }
          }
        }
      }
      return d;
    }) },
];
