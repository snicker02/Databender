// Per-step masks: where an effect applies, as a soft 0..1 weight per pixel (display order, y down).
// A mask spec is plain JSON so it lives in steps, undo snapshots and recipe files:
//   { strokes: [{ m:'paint'|'erase', r, h, pts:[x,y, x,y, …] }],   brush strokes, coords and radius normalized to the image width/height
//     key: { mode:'none'|'color'|'luma'|'hue'|'sat'|'edges', rgb:[r,g,b], tol, soft, lo, hi, hue, hw, smin, thr },
//     comb: 'and'|'or',  inv: bool,  feather: px }
// Brush strokes are resolution-independent; keys are evaluated on the step's own input image.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { readImg, boxBlur } from './art.js?v=3.12.0';

export const KEY_DEFAULT = { mode: 'none', rgb: [255, 220, 80], tol: 25, soft: 15, lo: 60, hi: 100, hue: 40, hw: 30, smin: 20, thr: 30 };
export const KEY_MODES = ['none', 'color', 'luma', 'hue', 'sat', 'edges'];
export const emptyMask = () => ({ strokes: [], key: { ...KEY_DEFAULT }, comb: 'and', inv: false, feather: 0 });

export const maskActive = m => !!m && ((Array.isArray(m.strokes) && m.strokes.length > 0) || (!!m.key && KEY_MODES.includes(m.key.mode) && m.key.mode !== 'none'));
export const keyActive = m => !!m && !!m.key && m.key.mode && m.key.mode !== 'none';

export function cloneMask(m) {
  if (!m) return null;
  return { strokes: (m.strokes || []).map(s => ({ m: s.m, r: s.r, h: s.h, pts: s.pts.slice() })), key: { ...KEY_DEFAULT, ...(m.key || {}), rgb: ((m.key && m.key.rgb) || KEY_DEFAULT.rgb).slice() }, comb: m.comb === 'or' ? 'or' : 'and', inv: !!m.inv, feather: +m.feather || 0 };
}

/** Validate a mask from an untrusted recipe; returns a clean spec or null. */
export function sanitizeMask(m) {
  if (!m || typeof m !== 'object') return null;
  const num = (v, a, b, d) => (typeof v === 'number' && isFinite(v) ? Math.min(b, Math.max(a, v)) : d);
  const strokes = Array.isArray(m.strokes) ? m.strokes.filter(s => s && Array.isArray(s.pts) && s.pts.length >= 2).slice(0, 2000).map(s => {
    const pts = s.pts.slice(0, 20000); if (pts.length % 2) pts.pop();          // whole (x, y) pairs only, capped
    return { m: s.m === 'erase' ? 'erase' : 'paint', r: num(s.r, 0.0005, 1, 0.03), h: num(s.h, 0, 1, 0.5), pts: pts.map(v => num(v, -1, 2, 0)) };
  }) : [];
  const k = m.key || {}, key = { ...KEY_DEFAULT };
  if (KEY_MODES.includes(k.mode)) key.mode = k.mode;
  if (Array.isArray(k.rgb) && k.rgb.length === 3) key.rgb = k.rgb.map(v => num(v, 0, 255, 0) | 0);
  for (const [f, a, b] of [['tol', 0, 100], ['soft', 0, 100], ['lo', 0, 100], ['hi', 0, 100], ['hue', 0, 360], ['hw', 1, 180], ['smin', 0, 100], ['thr', 0, 100]]) key[f] = num(k[f], a, b, KEY_DEFAULT[f]);
  const out = { strokes, key, comb: m.comb === 'or' ? 'or' : 'and', inv: !!m.inv, feather: num(m.feather, 0, 200, 0) };
  return maskActive(out) ? out : null;
}

const smooth = (a, b, x) => { if (b <= a) return x >= b ? 1 : 0; const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Rasterize brush strokes into M (W×H, 0..1). Paint takes the max, erase cuts — order matters.
 *  Each stroke's dab is precomputed once as a stamp (fixed radius and hardness), then applied along the path. */
export function rasterStrokes(strokes, W, H, M = new Float32Array(W * H)) {
  for (const s of strokes) {
    const r = Math.max(0.5, s.r * W), h = Math.min(0.999, Math.max(0, s.h)), inner = r * h, ring = Math.max(1e-6, r - inner), erase = s.m === 'erase';
    const R = Math.ceil(r), D = 2 * R + 1, K = new Float32Array(D * D);
    for (let j = 0; j < D; j++) for (let i = 0; i < D; i++) {
      const d = Math.hypot(i - R, j - R); if (d >= r) continue;
      let a = d <= inner ? 1 : 1 - (d - inner) / ring; K[j * D + i] = a * a * (3 - 2 * a);
    }
    const dab = (cx, cy) => {
      const ox = Math.round(cx - 0.5) - R, oy = Math.round(cy - 0.5) - R;      // stamp centred on the nearest pixel
      const i0 = Math.max(0, -ox), i1 = Math.min(D, W - ox), j0 = Math.max(0, -oy), j1 = Math.min(D, H - oy);
      for (let j = j0; j < j1; j++) {
        const row = (oy + j) * W + ox, kr = j * D;
        if (erase) for (let i = i0; i < i1; i++) { const a = K[kr + i]; if (a > 0 && 1 - a < M[row + i]) M[row + i] = 1 - a; }
        else for (let i = i0; i < i1; i++) { const a = K[kr + i]; if (a > M[row + i]) M[row + i] = a; }
      }
    };
    const P = s.pts;
    let px = P[0] * W, py = P[1] * H; dab(px, py);
    const step = Math.max(0.75, r * 0.25);
    for (let k = 2; k + 1 < P.length; k += 2) {
      const qx = P[k] * W, qy = P[k + 1] * H, L = Math.hypot(qx - px, qy - py), n = Math.floor(L / step);
      for (let j = 1; j <= n; j++) dab(px + (qx - px) * j / n, py + (qy - py) * j / n);
      if (!n) dab(qx, qy);
      px = qx; py = qy;
    }
  }
  return M;
}

/** Key mask from a display-order RGB image. */
export function keyMask(key, rgb, W, H) {
  const N = W * H, M = new Float32Array(N), mode = key.mode;
  if (mode === 'color') {
    const [tr, tg, tb] = key.rgb, T = key.tol / 100 * 441.7, Sf = key.soft / 100 * 220;
    for (let j = 0, i = 0; j < N; j++, i += 3) { const d = Math.hypot(rgb[i] - tr, rgb[i + 1] - tg, rgb[i + 2] - tb); M[j] = 1 - smooth(T, T + Sf, d); }
  } else if (mode === 'luma' || mode === 'sat') {
    const lo = Math.min(key.lo, key.hi), hi = Math.max(key.lo, key.hi), sf = key.soft / 2;
    for (let j = 0, i = 0; j < N; j++, i += 3) {
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
      let v;
      if (mode === 'luma') v = (0.299 * r + 0.587 * g + 0.114 * b) / 2.55;
      else { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); v = mx ? (mx - mn) / mx * 100 : 0; }
      M[j] = (lo <= 0 ? 1 : smooth(lo - sf, lo, v)) * (hi >= 100 ? 1 : 1 - smooth(hi, hi + sf, v));
    }
  } else if (mode === 'hue') {
    const hw = key.hw, sf = key.soft * 1.8;
    for (let j = 0, i = 0; j < N; j++, i += 3) {
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
      const sat = mx ? dl / mx * 100 : 0;
      let h = 0;
      if (dl) { h = mx === r ? ((g - b) / dl) % 6 : mx === g ? (b - r) / dl + 2 : (r - g) / dl + 4; h *= 60; if (h < 0) h += 360; }
      let dh = Math.abs(h - key.hue); if (dh > 180) dh = 360 - dh;
      M[j] = (1 - smooth(hw, hw + sf, dh)) * smooth(key.smin - 8, key.smin, sat);
    }
  } else if (mode === 'edges') {
    const L = new Float32Array(N);
    for (let j = 0, i = 0; j < N; j++, i += 3) L[j] = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
    boxBlur(L, W, H, 1);
    const sf = Math.max(0.5, key.soft / 2);
    for (let y = 0; y < H; y++) {
      const ym = (y > 0 ? y - 1 : 0) * W, y0 = y * W, yp = (y < H - 1 ? y + 1 : y) * W;
      for (let x = 0; x < W; x++) {
        const xm = x > 0 ? x - 1 : 0, xp = x < W - 1 ? x + 1 : x;
        const gx = L[ym + xp] + 2 * L[y0 + xp] + L[yp + xp] - L[ym + xm] - 2 * L[y0 + xm] - L[yp + xm];
        const gy = L[yp + xm] + 2 * L[yp + x] + L[yp + xp] - L[ym + xm] - 2 * L[ym + x] - L[ym + xp];
        M[y0 + x] = smooth(key.thr - sf, key.thr + sf, Math.min(100, Math.hypot(gx, gy) / 4));
      }
    }
  }
  return M;
}

/**
 * The effective mask of `spec` for an input image `b` (BMP bytes) under `env`, or null when the
 * spec selects everything. In JPEG mode the bytes aren't pixels, so only the brush counts there.
 */
export function buildMask(spec, b, env) {
  if (!maskActive(spec)) return null;
  const W = env.W, H = env.H, hasS = spec.strokes && spec.strokes.length > 0;
  const hasK = keyActive(spec) && env.fmt !== 'jpeg' && b;
  if (!hasS && !hasK) return null;
  const A = hasS ? rasterStrokes(spec.strokes, W, H) : null;
  const K = hasK ? keyMask({ ...KEY_DEFAULT, ...spec.key }, readImg(b, env), W, H) : null;
  let M = A && K ? A : (A || K);
  if (A && K) for (let i = 0; i < M.length; i++) M[i] = spec.comb === 'or' ? Math.max(A[i], K[i]) : A[i] * K[i];
  if (spec.inv) for (let i = 0; i < M.length; i++) M[i] = 1 - M[i];
  const f = Math.round(spec.feather || 0);
  if (f > 0) { boxBlur(M, W, H, f); boxBlur(M, W, H, f); }
  return M;
}

/** Bounding box (display rows/cols, half-open) of mask weights above `eps`, or null if empty. */
export function maskBBox(M, W, H, eps = 0.002) {
  let x0 = W, x1 = -1, y0 = H, y1 = -1;
  for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) if (M[o + x] > eps) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } }
  return x1 < 0 ? null : { x0, x1: x1 + 1, y0, y1: y1 + 1 };
}
