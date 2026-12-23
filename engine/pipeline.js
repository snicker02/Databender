// Non-destructive pipeline: source bytes + ordered steps → result bytes.
// Each step = { fx, p, seed, on, sel, mask }  (sel: normalized rect {x0,y0,x1,y1} in display space, or null;
//   mask: brush/color/brightness/… spec from engine/mask.js, or null)
import { EFFECTS, EFFECT_LIST, randomParams } from './effects.js?v=3.12.0';
import { mulberry32, hashStr, mixSeed, clamp } from './util.js?v=3.12.0';
import { scanEnd } from './jpeg.js?v=3.12.0';
import { buildMask, maskActive, maskBBox, cloneMask, sanitizeMask } from './mask.js?v=3.12.0';

export const RECIPE_VERSION = 2;

/**
 * env: { fmt:'bmp'|'jpeg', W, H, off, stride, protect, scanStart }
 * (off/stride describe the BMP pixel layout of the source; scanStart the JPEG scan)
 */
export function stepActive(step, env) {
  const def = EFFECTS[step.fx];
  if (!def || !step.on) return false;
  if (env.fmt === 'jpeg' && def.kind === 'pixel') return false;
  return true;
}

export const regionOf = (b, env) => baseRegion(b, env);

function baseRegion(b, env) {
  if (env.fmt === 'jpeg') {
    return env.protect ? [Math.min(env.scanStart, b.length), Math.max(Math.min(env.scanStart, b.length), scanEnd(b))] : [0, b.length];
  }
  return env.protect ? [Math.min(env.off, b.length), b.length] : [0, b.length];
}

/** Selection rect (normalized, y down) → BMP storage rows/cols. */
function selRows(sel, env) {
  const H = env.H, W = env.W;
  const y0 = clamp(Math.floor(sel.y0 * H), 0, H), y1 = clamp(Math.ceil(sel.y1 * H), 0, H);
  const x0 = clamp(Math.floor(sel.x0 * W), 0, W), x1 = clamp(Math.ceil(sel.x1 * W), 0, W);
  return { r0: H - y1, r1: H - y0, x0, x1 };
}

export function applyStep(b, step, env) {
  const def = EFFECTS[step.fx];
  const rng = mulberry32(mixSeed(step.seed >>> 0, hashStr(step.fx)));
  // base: the unglitched source bytes (Partner mosh); partner: Image B fitted to W×H, display RGB (Combine effects).
  // Both are absent in bare test envs — effects then fall back to the input / a mirrored copy of it.
  const c = { fmt: env.fmt, W: env.W, H: env.H, off: env.off, stride: env.stride, r0: 0, r1: env.H, rng, base: env.base || null, partner: env.partner || null };
  if (def.raw) { c.s = 0; c.e = b.length; return def.apply(b, step.p, c); }
  let [s, e] = baseRegion(b, env);
  const sel = step.sel, mk = maskActive(step.mask) ? step.mask : null;

  if (!sel && !mk) { c.s = s; c.e = e; return def.apply(b, step.p, c); }
  const W = env.W, H = env.H;

  if (env.fmt === 'jpeg') {
    // Baseline scans run roughly top→bottom: map the selection's rows to a proportional slice of the scan.
    // A mask counts by its brush rows only (the bytes aren't pixels, so color/brightness keys can't apply).
    let y0 = sel ? clamp(sel.y0, 0, 1) : 0, y1 = sel ? clamp(sel.y1, 0, 1) : 1;
    const M = mk ? buildMask(mk, null, env) : null;
    if (M) { const bb = maskBBox(M, W, H); if (!bb) return b.slice(); y0 = Math.max(y0, bb.y0 / H); y1 = Math.min(y1, bb.y1 / H); }
    if (y1 <= y0) return b.slice();
    const span = e - s;
    c.s = s + Math.floor(y0 * span); c.e = Math.max(c.s, s + Math.ceil(y1 * span));
    return def.apply(b, step.p, c);
  }

  // display-space box to work in: the selection rect, narrowed to the mask's bounding box
  let x0 = 0, x1 = W, y0 = 0, y1 = H;
  if (sel) { const q = selRows(sel, env); x0 = q.x0; x1 = q.x1; y0 = H - q.r1; y1 = H - q.r0; }
  const M = mk ? buildMask(mk, b, env) : null;
  if (M) { const bb = maskBBox(M, W, H); if (!bb) return b.slice(); x0 = Math.max(x0, bb.x0); x1 = Math.min(x1, bb.x1); y0 = Math.max(y0, bb.y0); y1 = Math.min(y1, bb.y1); }
  if (y1 <= y0 || x1 <= x0) return b.slice();
  const r0 = H - y1, r1 = H - y0;
  c.r0 = r0; c.r1 = r1;
  const bandS = Math.max(s, env.off + r0 * env.stride), bandE = Math.min(e, env.off + r1 * env.stride);
  c.s = Math.min(bandS, bandE); c.e = bandE;
  const res = def.apply(b, step.p, c);
  if (def.len || res.length !== b.length) return res;              // length-changing: band only
  // length-preserving: composite the box, weighted by the mask (soft edges blend the effect in)
  const o = b.slice(), len = b.length;
  for (let y = y0; y < y1; y++) {
    const base = env.off + (H - 1 - y) * env.stride;
    if (base + x0 * 3 >= len) continue;
    if (!M) { o.set(res.subarray(base + x0 * 3, Math.min(len, base + x1 * 3)), base + x0 * 3); continue; }
    const mo = y * W;
    for (let x = x0; x < x1; x++) {
      const m = M[mo + x]; if (m <= 0) continue;
      const k = base + x * 3; if (k + 2 >= len) break;
      if (m >= 1) { o[k] = res[k]; o[k + 1] = res[k + 1]; o[k + 2] = res[k + 2]; }
      else { o[k] = (b[k] + (res[k] - b[k]) * m + 0.5) | 0; o[k + 1] = (b[k + 1] + (res[k + 1] - b[k + 1]) * m + 0.5) | 0; o[k + 2] = (b[k + 2] + (res[k + 2] - b[k + 2]) * m + 0.5) | 0; }
    }
  }
  return o;
}

/**
 * Replay with a per-step output cache. cache[i] = output after step i.
 * Recomputes from `from` onward. Returns final bytes.
 */
export function replay(base, steps, env, cache, from = 0) {
  cache.length = Math.min(cache.length, steps.length);
  from = clamp(from, 0, steps.length);
  let cur = from === 0 ? base : (cache[from - 1] || null);
  if (!cur) { from = 0; cur = base; }
  for (let i = from; i < steps.length; i++) {
    cur = stepActive(steps[i], env) ? applyStep(cur, steps[i], env) : cur;
    cache[i] = cur;
  }
  cache.length = steps.length;
  return steps.length ? cache[steps.length - 1] : base;
}

export const runSteps = (base, steps, env) => replay(base, steps, env, [], 0);

// ---------- step + recipe helpers ----------
export function makeStep(fx, p, seed, sel = null, mask = null) {
  return { fx, p: { ...p }, seed: seed >>> 0, on: true, sel: sel ? { ...sel } : null, mask: maskActive(mask) ? cloneMask(mask) : null };
}
export const cloneSteps = steps => steps.map(s => ({ ...s, p: { ...s.p }, sel: s.sel ? { ...s.sel } : null, mask: s.mask ? cloneMask(s.mask) : null }));

/** Pool for random corrupt, filtered by container. */
export function randomPool(fmt) {
  return EFFECT_LIST.filter(d => d.group && d.random !== false && (fmt !== 'jpeg' || d.kind === 'stream'));
}

// Ops that only touch a few spots of the stream — safe across a whole JPEG scan.
const JPEG_SPARSE = new Set(['noise', 'findrepl', 'echo', 'move', 'carve', 'burst', 'wordpad']);

/**
 * n random steps. JPEG scans are fragile: whole-stream ops (xor, crush, dsp…)
 * on the full scan just yield noise, so there they get a random band of the
 * scan (classic "glitch starts partway down and cascades") unless the user
 * has a selection; sparse ops get low strengths.
 */
export function randomSteps(r, n, fmt, seedBase, sel = null, mask = null) {
  const pool = randomPool(fmt), out = [];
  for (let k = 0; k < n; k++) {
    const def = pool[Math.floor(r() * pool.length)];
    const p = randomParams(def, r);
    let s = sel;
    if (fmt === 'jpeg') {
      if (def.id === 'noise') p.amt = +(0.01 + r() * 0.12).toFixed(2);
      if (def.id === 'byteadd') p.amt = Math.round((r() * 2 - 1) * 8) || 1;
      if (def.id === 'sort') p.win = 4 + 4 * Math.floor(r() * 6);
      if (def.id === 'findrepl') { p.find = ['00', '01', 'a0', '7f'][Math.floor(r() * 4)]; p.repl = ['10', '02', 'a1', '7e'][Math.floor(r() * 4)]; }
      if (!sel && !JPEG_SPARSE.has(def.id)) {
        const y0 = +(0.05 + r() * 0.8).toFixed(3), h = +(0.004 + r() * r() * 0.08).toFixed(3);
        s = { x0: 0, y0, x1: 1, y1: Math.min(1, +(y0 + h).toFixed(3)) };
      }
    }
    out.push(makeStep(def.id, p, mixSeed(seedBase, k + 1), s, mask));
  }
  return out;
}

export function serializeRecipe(o) {
  return JSON.stringify({ app: 'databender', version: RECIPE_VERSION, ...o, steps: o.steps.map(s => ({ fx: s.fx, p: s.p, seed: s.seed, on: s.on, sel: s.sel, ...(maskActive(s.mask) ? { mask: s.mask } : {}) })) }, null, 1);
}

export function parseRecipe(text) {
  const j = JSON.parse(text);
  if (!j || j.app !== 'databender' || !Array.isArray(j.steps)) throw new Error('not a databender recipe');
  const steps = j.steps.filter(s => s && EFFECTS[s.fx]).map(s => {
    const def = EFFECTS[s.fx], p = {};
    for (const q of def.params) p[q.k] = s.p && s.p[q.k] !== undefined ? s.p[q.k] : q.def;
    const sel = s.sel && ['x0', 'y0', 'x1', 'y1'].every(k => typeof s.sel[k] === 'number') ? s.sel : null;
    return { fx: s.fx, p, seed: (s.seed >>> 0) || 1, on: s.on !== false, sel, mask: sanitizeMask(s.mask) };
  });
  return { ...j, steps, dropped: j.steps.length - steps.length };
}
