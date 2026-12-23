// Mosh family: motion-vector glitches.
//  - Datamosh: macroblocks keep reusing their motion vectors over stale frames
//  - Partner mosh: a partner image drives the vectors and leaks its detail in (transition mosh)
//  - Slice mosh: lost slices concealed with stale motion, like a broken decoder
//  - Flow melt: the same idea per pixel, along a smooth field
//  - Block trails: a block stamped along a path, like a dragged window on a frozen desktop
//  - Chroma mosh: only the colour planes move (or Image B's colour), the brightness stays sharp
//  - Ghost mosh: B-frames — each frame averages a forward and a backward prediction
//  - Quadtree mosh: variable block sizes like H.264/HEVC partitions — flat areas move as big tiles
//  - Field mosh: the two interlaced fields moshed separately, tearing into combing
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { art, lumAt, mir, copyPx, boxBlur, readImg } from './art.js?v=3.12.0';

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
/** Clamped lookup into a block grid. */
const gridAt = (L, bw, bh) => (bx, by) => L[Math.min(bh - 1, Math.max(0, by)) * bw + Math.min(bw - 1, Math.max(0, bx))];
/** Largest block-luminance gradient (for normalizing bloom/contour vectors). */
function gradMax(g, bw, bh) {
  let m = 0;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) m = Math.max(m, Math.hypot(g(bx + 1, by) - g(bx - 1, by), g(bx, by + 1) - g(bx, by - 1)));
  return m || 1;
}

/**
 * Gather map from block vectors: pixel i takes pixel src[i] of the previous frame.
 * Blocky = each covered block moves rigidly by its rounded vector; Smooth = vectors (masked by
 * coverage) blended bilinearly per pixel, so the drag is liquid with no block edges.
 */
function srcMap(FX, FY, on, W, H, B, bw, bh, smooth) {
  const n = bw * bh, src = new Int32Array(W * H);
  if (smooth) {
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
  return src;
}

/**
 * Run P-frames: each frame gathers through `src`, then optionally
 *  trail    – ghost the previous frame over moved pixels (translucent smear)
 *  resid    – leak residual detail of image R (what the vectors can't explain) → outlines of R
 *  reveal   – fade toward image R (the incoming clip's I-frame)
 *  refresh  – per frame, some covered blocks get a clean block from `fresh` (intra-refresh)
 */
function runFrames(s, src, frames, o) {
  const N = src.length, { trail = 0, resid = 0, R = s, reveal = 0, refresh = 0, fresh = s, r, on, B, bw, W, H } = o;
  let cur = s.slice();
  for (let f = 0; f < frames; f++) {
    const nxt = new Uint8ClampedArray(cur.length);
    for (let i = 0; i < N; i++) copyPx(nxt, i * 3, cur, src[i] * 3);
    if (trail > 0) for (let i = 0; i < N; i++) { if (src[i] === i) continue; const a = i * 3; nxt[a] += trail * (cur[a] - nxt[a]); nxt[a + 1] += trail * (cur[a + 1] - nxt[a + 1]); nxt[a + 2] += trail * (cur[a + 2] - nxt[a + 2]); }
    if (resid > 0) for (let i = 0; i < N; i++) { const a = i * 3, b = src[i] * 3; if (a === b) continue; nxt[a] += resid * (R[a] - R[b]); nxt[a + 1] += resid * (R[a + 1] - R[b + 1]); nxt[a + 2] += resid * (R[a + 2] - R[b + 2]); }
    if (reveal > 0) for (let a = 0; a < nxt.length; a++) nxt[a] += reveal * (R[a] - nxt[a]);
    if (refresh > 0) for (let k = 0; k < on.length; k++) {
      if (!on[k] || r() >= refresh) continue;
      const bx = k % bw, by = (k / bw) | 0;
      for (let y = by * B; y < Math.min(H, by * B + B); y++) { const a = (y * W + bx * B) * 3, z = (y * W + Math.min(W, bx * B + B)) * 3; nxt.set(fresh.subarray(a, z), a); }
    }
    cur = nxt;
  }
  return cur;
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

/** Partner image for Partner mosh, display-order RGB. */
function partnerImage(kind, s, c, W, H) {
  if (kind === 'b' && c.partner && c.partner.length === s.length) return c.partner;   // Image B (falls back to the original below)
  if (kind === 'source' || kind === 'b') return c.base && c.base.length >= c.off + 3 ? readImg(c.base, c) : s.slice();
  const P = new Uint8ClampedArray(s.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = kind === 'flip' ? x : W - 1 - x, sy = kind === 'mirror' ? y : H - 1 - y;
    copyPx(P, (y * W + x) * 3, s, (sy * W + sx) * 3);
  }
  return P;
}

/** Block vectors for the newer mosh effects (own RNG draws; Datamosh keeps its 3.1 order). */
function flowVectors(flow, s, W, H, B, bw, bh, M, r) {
  const n = bw * bh, FX = new Float32Array(n), FY = new Float32Array(n);
  const a1 = r() * 6.283, a2 = r() * 6.283, a3 = r() * 6.283, a4 = r() * 6.283, dirA = r() * 6.283;
  let g = null, gmax = 1;
  if (flow === 'bloom' || flow === 'contour') { g = gridAt(blockLum(s, W, H, B, bw, bh), bw, bh); gmax = gradMax(g, bw, bh); }
  const cx = W / 2, cy = H / 2, R = Math.hypot(cx, cy) || 1;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const k = by * bw + bx, dx = (bx + 0.5) * B - cx, dy = (by + 0.5) * B - cy;
    if (flow === 'chaos') { FX[k] = (r() * 2 - 1) * M; FY[k] = (r() * 2 - 1) * M; }
    else if (flow === 'bloom' || flow === 'contour') {
      const gx = (g(bx + 1, by) - g(bx - 1, by)) / gmax, gy = (g(bx, by + 1) - g(bx, by - 1)) / gmax;
      if (flow === 'bloom') { FX[k] = -gx * M; FY[k] = -gy * M; } else { FX[k] = -gy * M; FY[k] = gx * M; }
    } else if (flow === 'dir') { FX[k] = Math.cos(dirA) * M; FY[k] = Math.sin(dirA) * M; }
    else if (flow === 'zoom') { FX[k] = dx / R * M; FY[k] = dy / R * M; }
    else if (flow === 'spin') { FX[k] = -dy / R * M; FY[k] = dx / R * M; }
    else { FX[k] = M * (Math.sin(bx * 0.35 + a1) + 0.6 * Math.sin(by * 0.5 + a2)) / 1.6; FY[k] = M * (Math.cos(by * 0.35 + a3) + 0.6 * Math.cos(bx * 0.45 + a4)) / 1.6; }
  }
  return { FX, FY };
}
const FLOW5 = def => ({ k: 'flow', t: 'select', label: 'Vectors', opts: [['swirl', 'Coherent'], ['chaos', 'Chaotic'], ['bloom', 'Bloom (brightness)'], ['contour', 'Contour (edges)'], ['dir', 'Directional'], ['zoom', 'Camera zoom'], ['spin', 'Camera spin']], def });
const coverOf = (n, cover, r) => { const on = new Uint8Array(n); for (let k = 0; k < n; k++) on[k] = r() < cover / 100 ? 1 : 0; return on; };

// BT.601 full-range YCbCr, as in JPEG / most decoders
function toYCC(s) {
  const o = new Uint8ClampedArray(s.length);
  for (let a = 0; a < s.length; a += 3) {
    const R = s[a], G = s[a + 1], Bc = s[a + 2];
    o[a] = 0.299 * R + 0.587 * G + 0.114 * Bc;
    o[a + 1] = 128 - 0.168736 * R - 0.331264 * G + 0.5 * Bc;
    o[a + 2] = 128 + 0.5 * R - 0.418688 * G - 0.081312 * Bc;
  }
  return o;
}
const BLK = { k: 'blk', t: 'range', label: 'Block', min: 8, max: 48, step: 8, def: 16, fmt: px };
const INTERP = def => ({ k: 'interp', t: 'seg', label: 'Motion field', opts: [['block', 'Blocky'], ['smooth', 'Smooth']], def, rnd: [0, 0.3] });

export const MOSH_EFFECTS = [
  { id: 'datamosh', name: 'Datamosh', group: 'mosh', kind: 'pixel', hint: 'Fake P-frames: macroblocks keep reusing their motion vectors on stale pixels, so the image bleeds and drags. Bloom pushes out of bright areas, Contour flows along edges, Gravity drops bright blocks, Shear slides rows; Camera zoom / spin move like a camera (faster toward the edges; negative = Angle 180°), Ripple pushes in rings. Angle rotates any of them. Trail ghosts each frame over the last.',
    params: [BLK,
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 10, fmt: px, rnd: [3, 32] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 6, rnd: [2, 14] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 60, fmt: pct, rnd: [30, 100] },
      { k: 'flow', t: 'select', label: 'Vectors', opts: [['swirl', 'Coherent'], ['chaos', 'Chaotic'], ['bloom', 'Bloom (brightness)'], ['contour', 'Contour (edges)'], ['radial', 'Radial / spiral'], ['dir', 'Directional'], ['gravity', 'Gravity (bright falls)'], ['shear', 'Shear (rows slide)'], ['zoom', 'Camera zoom'], ['spin', 'Camera spin'], ['ripple', 'Ripple']], def: 'swirl' },
      { k: 'angle', t: 'range', label: 'Angle', min: 0, max: 360, def: 0, fmt: deg, rnd: [0, 360] },
      { k: 'refresh', t: 'range', label: 'Refresh', min: 0, max: 60, def: 0, fmt: pct, rnd: [0, 12] },
      { k: 'resid', t: 'range', label: 'Residual', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 50] },
      { k: 'trail', t: 'range', label: 'Trail', min: 0, max: 90, def: 0, fmt: pct, rnd: [0, 60] },
      INTERP('block')],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, M = p.motion;
      const FX = new Float32Array(n), FY = new Float32Array(n), on = new Uint8Array(n);
      // The RNG draw order for Coherent/Chaotic is unchanged since 3.1, so old recipes render identically.
      const a1 = r() * 6.283, a2 = r() * 6.283, a3 = r() * 6.283, a4 = r() * 6.283;
      const flow = p.flow || 'swirl', ang = (p.angle || 0) * Math.PI / 180;
      let g = null, gmax = 1;
      if (flow === 'bloom' || flow === 'contour' || flow === 'gravity') {
        g = gridAt(blockLum(s, W, H, B, bw, bh), bw, bh);
        if (flow !== 'gravity') gmax = gradMax(g, bw, bh);
      }
      const cx0 = W / 2, cy0 = H / 2;
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const k = by * bw + bx;
        if (flow === 'chaos') { FX[k] = (r() * 2 - 1) * M; FY[k] = (r() * 2 - 1) * M; }
        else if (flow === 'bloom' || flow === 'contour') {
          const gx = g(bx + 1, by) - g(bx - 1, by), gy = g(bx, by + 1) - g(bx, by - 1);
          if (flow === 'bloom') { FX[k] = -gx / gmax * M; FY[k] = -gy / gmax * M; } else { FX[k] = -gy / gmax * M; FY[k] = gx / gmax * M; }
        } else if (flow === 'radial') {
          const dx = (bx + 0.5) * B - cx0, dy = (by + 0.5) * B - cy0, d = Math.hypot(dx, dy) || 1;
          FX[k] = dx / d * M; FY[k] = dy / d * M;
        } else if (flow === 'dir') { FX[k] = M; FY[k] = 0; }
        else if (flow === 'gravity') { FX[k] = 0; FY[k] = M * g(bx, by) / 255; }            // down, faster where brighter
        else if (flow === 'shear') { FX[k] = M * ((by + 0.5) / bh * 2 - 1); FY[k] = 0; }     // top rows go left, bottom rows right
        else if (flow === 'zoom' || flow === 'spin' || flow === 'ripple') {
          // camera moves: vector grows with distance from the centre (M at the corners)
          const dx = (bx + 0.5) * B - cx0, dy = (by + 0.5) * B - cy0, R = Math.hypot(cx0, cy0) || 1;
          if (flow === 'zoom') { FX[k] = dx / R * M; FY[k] = dy / R * M; }
          else if (flow === 'spin') { FX[k] = -dy / R * M; FY[k] = dx / R * M; }
          else { const d = Math.hypot(dx, dy) || 1, w = Math.sin(d / (B * 5) * 6.283); FX[k] = dx / d * M * w; FY[k] = dy / d * M * w; }
        }
        else { FX[k] = M * (Math.sin(bx * 0.35 + a1) + 0.6 * Math.sin(by * 0.5 + a2)) / 1.6; FY[k] = M * (Math.cos(by * 0.35 + a3) + 0.6 * Math.cos(bx * 0.45 + a4)) / 1.6; }
        if (ang) rot(FX, FY, k, Math.cos(ang), Math.sin(ang));
        on[k] = r() < p.cover / 100 ? 1 : 0;
      }
      const src = srcMap(FX, FY, on, W, H, B, bw, bh, p.interp === 'smooth');
      // residual is re-added every frame and compounds, so the slider maps to 0–30 % per frame (100 % ≈ strong outlines, not a full restore)
      return runFrames(s, src, p.frames | 0, { trail: (p.trail || 0) / 100, resid: (p.resid || 0) / 100 * 0.3, refresh: (p.refresh || 0) / 100, r, on, B, bw, W, H });
    }) },

  { id: 'partnermosh', name: 'Partner mosh', group: 'mosh', kind: 'pixel', hint: 'Transition mosh: a partner image drives the motion and leaks its detail in, so its shapes surface out of this image’s pixels. "Original image" = the unglitched source, so it pulls your picture back out of a heavy stack; "Image B" = a second picture (Image B section).',
    usesB: p => p.partner === 'b',
    params: [{ k: 'partner', t: 'select', label: 'Partner', opts: [['source', 'Original image'], ['b', 'Image B'], ['mirror', 'Mirrored'], ['flip', 'Flipped'], ['rot', 'Rotated 180°']], def: 'source' },
      { k: 'flow', t: 'select', label: 'Vectors', opts: [['contour', 'Contour (edges)'], ['bloom', 'Bloom (brightness)'], ['both', 'Bloom + contour']], def: 'contour' },
      BLK,
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 14, fmt: px, rnd: [4, 32] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 10, rnd: [4, 20] },
      { k: 'resid', t: 'range', label: 'Residual', min: 0, max: 100, def: 80, fmt: pct, rnd: [40, 100] },
      { k: 'reveal', t: 'range', label: 'Reveal', min: 0, max: 50, def: 20, fmt: pct, rnd: [5, 35] },
      INTERP('smooth')],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, M = p.motion;
      const P = partnerImage(p.partner, s, c, W, H), g = gridAt(blockLum(P, W, H, B, bw, bh), bw, bh), gmax = gradMax(g, bw, bh);
      const FX = new Float32Array(n), FY = new Float32Array(n), on = new Uint8Array(n).fill(1);
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        const k = by * bw + bx, gx = (g(bx + 1, by) - g(bx - 1, by)) / gmax, gy = (g(bx, by + 1) - g(bx, by - 1)) / gmax;
        const bl = p.flow !== 'contour' ? 1 : 0, co = p.flow !== 'bloom' ? 1 : 0, sum = bl + co;
        FX[k] = M * (bl * -gx + co * -gy) / sum; FY[k] = M * (bl * -gy + co * gx) / sum;
      }
      const src = srcMap(FX, FY, on, W, H, B, bw, bh, p.interp === 'smooth');
      return runFrames(s, src, p.frames | 0, { resid: p.resid / 100 * 0.35, R: P, reveal: p.reveal / 100 * 0.25, on, B, bw, W, H });
    }) },

  { id: 'slicemosh', name: 'Slice mosh', group: 'mosh', kind: 'pixel', hint: 'Broken-decoder concealment: runs of lost macroblocks keep reusing stale motion, so strips drag. A lost slice can carry on to the end of its row or of the frame.',
    params: [BLK,
      { k: 'slices', t: 'range', label: 'Slices', min: 1, max: 40, def: 8, rnd: [2, 20] },
      { k: 'len', t: 'range', label: 'Length', min: 1, max: 60, def: 12, rnd: [3, 40] },
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 48, def: 8, fmt: px, rnd: [2, 24] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 24, def: 8, rnd: [3, 16] },
      { k: 'extend', t: 'select', label: 'Lost slice', opts: [['slice', 'Just the slice'], ['row', 'To end of row'], ['frame', 'To end of frame']], def: 'slice' },
      { k: 'trail', t: 'range', label: 'Trail', min: 0, max: 90, def: 0, fmt: pct, rnd: [0, 50] }],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, M = p.motion;
      const FX = new Float32Array(n), FY = new Float32Array(n), on = new Uint8Array(n);
      for (let q = 0; q < (p.slices | 0); q++) {
        const st = Math.floor(r() * n), vx = (r() * 2 - 1) * M, vy = (r() * 2 - 1) * M * 0.5;
        // a slice is a run of macroblocks in raster order; "row" carries the loss on to the end of the row
        // the slice ends in, "frame" to the end of the frame — so slice ⊆ row ⊆ frame
        let end = Math.min(n, st + Math.max(1, Math.round(p.len * (0.5 + r()))));
        if (p.extend === 'row') end = Math.min(n, Math.ceil(end / bw) * bw);
        else if (p.extend === 'frame') end = n;
        for (let k = st; k < end; k++) { on[k] = 1; FX[k] = vx; FY[k] = vy; }   // later slices overwrite earlier ones
      }
      const src = srcMap(FX, FY, on, W, H, B, bw, bh, false);
      return runFrames(s, src, p.frames | 0, { trail: (p.trail || 0) / 100, on, B, bw, W, H });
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

  { id: 'chromamosh', name: 'Chroma mosh', group: 'mosh', kind: 'pixel', hint: 'Only the colour moves: the chroma planes are moshed while brightness (luma) stays sharp, so colour slides off its shapes like a codec losing its chroma motion. Colour from Image B paints B’s colours, moshed, onto this image’s detail.',
    usesB: p => p.colour === 'b',
    params: [BLK,
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 16, fmt: px, rnd: [4, 40] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 8, rnd: [3, 20] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 80, fmt: pct, rnd: [40, 100] },
      FLOW5('swirl'),
      { k: 'luma', t: 'range', label: 'Luma moves', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 30] },
      { k: 'sat', t: 'range', label: 'Saturation', min: 0, max: 300, def: 130, fmt: pct, rnd: [80, 220] },
      { k: 'trail', t: 'range', label: 'Trail', min: 0, max: 90, def: 0, fmt: pct, rnd: [0, 50] },
      { k: 'colour', t: 'seg', label: 'Colour from', opts: [['self', 'This image'], ['b', 'Image B']], def: 'self', rnd: [0, 0] },
      INTERP('smooth')],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh;
      const { FX, FY } = flowVectors(p.flow, s, W, H, B, bw, bh, p.motion, r), on = coverOf(n, p.cover, r);
      const src = srcMap(FX, FY, on, W, H, B, bw, bh, p.interp === 'smooth');
      const C = p.colour === 'b' && c.partner && c.partner.length === s.length ? c.partner : s;
      const Y0 = toYCC(s), M = runFrames(toYCC(C), src, p.frames | 0, { trail: (p.trail || 0) / 100, on, B, bw, W, H });
      const lm = p.luma / 100, sat = p.sat / 100, d = new Uint8ClampedArray(s.length);
      for (let a = 0; a < s.length; a += 3) {
        const Y = Y0[a] + lm * (M[a] - Y0[a]), cb = (M[a + 1] - 128) * sat, cr = (M[a + 2] - 128) * sat;
        // moved colour can be out of gamut at this brightness: scale it back instead of clipping, so luma is kept exactly
        const o0 = 1.402 * cr, o1 = -0.344136 * cb - 0.714136 * cr, o2 = 1.772 * cb;
        let t = 1;
        if (Y + o0 > 255) t = Math.min(t, (255 - Y) / o0); else if (Y + o0 < 0) t = Math.min(t, -Y / o0);
        if (Y + o1 > 255) t = Math.min(t, (255 - Y) / o1); else if (Y + o1 < 0) t = Math.min(t, -Y / o1);
        if (Y + o2 > 255) t = Math.min(t, (255 - Y) / o2); else if (Y + o2 < 0) t = Math.min(t, -Y / o2);
        d[a] = Y + t * o0; d[a + 1] = Y + t * o1; d[a + 2] = Y + t * o2;
      }
      return d;
    }) },

  { id: 'ghostmosh', name: 'Ghost mosh', group: 'mosh', kind: 'pixel', hint: 'B-frame mosh: every frame averages a forward and a backward prediction from the same stale vectors, so shapes split into mirrored, translucent ghosts. Balance leans toward one direction.',
    params: [BLK,
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 64, def: 10, fmt: px, rnd: [3, 28] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 16, def: 5, rnd: [2, 10] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 70, fmt: pct, rnd: [40, 100] },
      FLOW5('swirl'),
      { k: 'mix', t: 'range', label: 'Balance', min: 0, max: 100, def: 50, fmt: pct, rnd: [25, 75] },
      { k: 'keep', t: 'range', label: 'Keep detail', min: 0, max: 100, def: 30, fmt: pct, rnd: [0, 60] },
      INTERP('block')],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, bw = Math.ceil(W / B), bh = Math.ceil(H / B), n = bw * bh, N = W * H;
      const { FX, FY } = flowVectors(p.flow, s, W, H, B, bw, bh, p.motion, r), on = coverOf(n, p.cover, r);
      const NX = FX.map(v => -v), NY = FY.map(v => -v), smooth = p.interp === 'smooth';
      const sf = srcMap(FX, FY, on, W, H, B, bw, bh, smooth), sb = srcMap(NX, NY, on, W, H, B, bw, bh, smooth);
      const w = p.mix / 100, keep = p.keep / 100 * 0.35;
      let cur = s.slice();
      for (let f = 0; f < (p.frames | 0); f++) {
        const nxt = new Uint8ClampedArray(cur.length);
        for (let i = 0; i < N; i++) {
          const a = i * 3, x = sf[i] * 3, y = sb[i] * 3;
          if (x === a && y === a) { nxt[a] = cur[a]; nxt[a + 1] = cur[a + 1]; nxt[a + 2] = cur[a + 2]; continue; }
          for (let ch = 0; ch < 3; ch++) { const v = w * cur[x + ch] + (1 - w) * cur[y + ch]; nxt[a + ch] = v + keep * (s[a + ch] - v); }
        }
        cur = nxt;
      }
      return cur;
    }) },

  { id: 'quadmosh', name: 'Quadtree mosh', group: 'mosh', kind: 'pixel', hint: 'Variable block sizes like H.264 / HEVC partitions: detailed areas split into small blocks, flat areas stay as big tiles. Big tiles carry the most motion by default, so flat regions slide in slabs while detail jitters. Grid draws the partition.',
    params: [{ k: 'max', t: 'range', label: 'Max block', min: 16, max: 128, step: 8, def: 64, fmt: px, rnd: [32, 128] },
      { k: 'min', t: 'range', label: 'Min block', min: 2, max: 16, def: 4, fmt: px, rnd: [2, 8] },
      { k: 'detail', t: 'range', label: 'Detail', min: 0, max: 100, def: 55, fmt: pct, rnd: [30, 85] },
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 18, fmt: px, rnd: [5, 48] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 6, rnd: [2, 14] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 75, fmt: pct, rnd: [40, 100] },
      FLOW5('chaos'),
      { k: 'size', t: 'seg', label: 'Most motion', opts: [['big', 'Big blocks'], ['same', 'Same'], ['small', 'Small blocks']], def: 'big' },
      { k: 'grid', t: 'range', label: 'Grid', min: 0, max: 100, def: 0, fmt: pct, rnd: [0, 40] }],
    apply: art((s, p, c, W, H) => {
      const r = c.rng, N = W * H, maxB = Math.max(4, p.max | 0), minB = Math.max(1, Math.min(maxB, p.min | 0));
      // integral images of luma and luma² → block standard deviation in O(1)
      const W1 = W + 1, S1 = new Float64Array(W1 * (H + 1)), S2 = new Float64Array(W1 * (H + 1));
      for (let y = 0; y < H; y++) { let a = 0, b = 0; for (let x = 0; x < W; x++) { const l = lumAt(s, (y * W + x) * 3); a += l; b += l * l; S1[(y + 1) * W1 + x + 1] = S1[y * W1 + x + 1] + a; S2[(y + 1) * W1 + x + 1] = S2[y * W1 + x + 1] + b; } }
      const box = (T, x0, y0, x1, y1) => T[y1 * W1 + x1] - T[y0 * W1 + x1] - T[y1 * W1 + x0] + T[y0 * W1 + x0];
      const mean = (x0, y0, x1, y1) => { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1); const a = (x1 - x0) * (y1 - y0); return a > 0 ? box(S1, x0, y0, x1, y1) / a : 0; };
      const thr = (1 - p.detail / 100) * 48 + 1, leaves = [];
      const split = (x, y, z) => {
        const x1 = Math.min(W, x + z), y1 = Math.min(H, y + z), a = (x1 - x) * (y1 - y); if (a <= 0) return;
        const m = box(S1, x, y, x1, y1) / a, sd = Math.sqrt(Math.max(0, box(S2, x, y, x1, y1) / a - m * m));
        if (z > minB && sd > thr) { const h = Math.max(minB, z >> 1); for (let yy = y; yy < y + z; yy += h) for (let xx = x; xx < x + z; xx += h) split(xx, yy, h); }
        else leaves.push([x, y, x1, y1, z]);
      };
      for (let y = 0; y < H; y += maxB) for (let x = 0; x < W; x += maxB) split(x, y, maxB);
      const M = p.motion, cx = W / 2, cy = H / 2, R = Math.hypot(cx, cy) || 1;
      const a1 = r() * 6.283, a2 = r() * 6.283, dirA = r() * 6.283;
      const vec = [];
      let gm = 1e-6;
      for (const [x0, y0, x1, y1, z] of leaves) {
        const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, k = p.size === 'big' ? z / maxB : p.size === 'small' ? minB / z : 1;
        let vx, vy;
        if (p.flow === 'chaos') { vx = r() * 2 - 1; vy = r() * 2 - 1; }
        else if (p.flow === 'bloom' || p.flow === 'contour') {
          const gx = mean(x1, y0, x1 + z, y1) - mean(x0 - z, y0, x0, y1), gy = mean(x0, y1, x1, y1 + z) - mean(x0, y0 - z, x1, y0);
          if (p.flow === 'bloom') { vx = -gx; vy = -gy; } else { vx = -gy; vy = gx; }
          gm = Math.max(gm, Math.hypot(vx, vy));
        } else if (p.flow === 'dir') { vx = Math.cos(dirA); vy = Math.sin(dirA); }
        else if (p.flow === 'zoom') { vx = (mx - cx) / R; vy = (my - cy) / R; }
        else if (p.flow === 'spin') { vx = -(my - cy) / R; vy = (mx - cx) / R; }
        else { vx = (Math.sin(mx / 90 + a1) + 0.6 * Math.sin(my / 60 + a2)) / 1.6; vy = (Math.cos(my / 90 + a2) + 0.6 * Math.cos(mx / 70 + a1)) / 1.6; }
        vec.push([vx, vy, k, r() < p.cover / 100]);
      }
      const norm = p.flow === 'bloom' || p.flow === 'contour' ? 1 / gm : 1;
      const src = new Int32Array(N); for (let i = 0; i < N; i++) src[i] = i;
      leaves.forEach(([x0, y0, x1, y1], q) => {
        const [vx, vy, k, on] = vec[q]; if (!on) return;
        const dx = Math.round(vx * norm * k * M), dy = Math.round(vy * norm * k * M); if (!dx && !dy) return;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) src[y * W + x] = mir(y - dy, H) * W + mir(x - dx, W);
      });
      let cur = s.slice();
      for (let f = 0; f < (p.frames | 0); f++) { const nxt = new Uint8ClampedArray(cur.length); for (let i = 0; i < N; i++) copyPx(nxt, i * 3, cur, src[i] * 3); cur = nxt; }
      const gd = p.grid / 100;
      if (gd > 0) for (const [x0, y0, x1, y1] of leaves) {
        for (let x = x0; x < x1; x++) { const a = (y0 * W + x) * 3; cur[a] *= 1 - gd; cur[a + 1] *= 1 - gd; cur[a + 2] *= 1 - gd; }
        for (let y = y0 + 1; y < y1; y++) { const a = (y * W + x0) * 3; cur[a] *= 1 - gd; cur[a + 1] *= 1 - gd; cur[a + 2] *= 1 - gd; }
      }
      return cur;
    }) },

  { id: 'fieldmosh', name: 'Field mosh', group: 'mosh', kind: 'pixel', hint: 'Interlaced mosh: the image is split into two fields of alternating lines (like interlaced TV) and each field is moshed on its own, so they tear apart into combing. The second field can move the opposite way, stay still, or get its own vectors.',
    params: [{ k: 'lines', t: 'range', label: 'Lines', min: 1, max: 8, def: 1, rnd: [1, 4] },
      BLK,
      { k: 'motion', t: 'range', label: 'Motion', min: 0, max: 96, def: 14, fmt: px, rnd: [4, 40] },
      { k: 'frames', t: 'range', label: 'Frames', min: 1, max: 32, def: 6, rnd: [2, 14] },
      { k: 'cover', t: 'range', label: 'Coverage', min: 0, max: 100, def: 80, fmt: pct, rnd: [40, 100] },
      FLOW5('swirl'),
      { k: 'field', t: 'select', label: 'Field 2', opts: [['opposite', 'Moves opposite'], ['still', 'Stays still'], ['own', 'Own vectors']], def: 'opposite' },
      INTERP('block')],
    apply: art((s, p, c, W, H) => {
      const B = Math.max(4, p.blk | 0), r = c.rng, L = Math.max(1, p.lines | 0);
      const rows = [[], []]; for (let y = 0; y < H; y++) rows[Math.floor(y / L) & 1].push(y);
      const Hm = Math.max(1, rows[0].length, rows[1].length), bw = Math.ceil(W / B), bh = Math.ceil(Hm / B), n = bw * bh;
      const d = new Uint8ClampedArray(s.length);
      let F0 = null;
      for (let f = 0; f < 2; f++) {
        const R = rows[f], Hf = R.length; if (!Hf) continue;
        const S = new Uint8ClampedArray(W * Hf * 3);
        R.forEach((y, j) => S.set(s.subarray(y * W * 3, (y + 1) * W * 3), j * W * 3));
        let out = S;
        if (!(f === 1 && p.field === 'still')) {
          let V = flowVectors(p.flow, S, W, Hf, B, bw, bh, p.motion, r);
          if (f === 0) F0 = V;
          else if (p.field === 'opposite') V = { FX: F0.FX.map(v => -v), FY: F0.FY.map(v => -v) };
          const on = coverOf(n, p.cover, r);
          out = runFrames(S, srcMap(V.FX, V.FY, on, W, Hf, B, bw, bh, p.interp === 'smooth'), p.frames | 0, { on, B, bw, W, H: Hf });
        }
        R.forEach((y, j) => d.set(out.subarray(j * W * 3, (j + 1) * W * 3), y * W * 3));
      }
      return d;
    }) },
];
