// Animation tracks: each track sweeps one setting (or the seed) of one stack step over a frame range.
// Pure, Node-testable. MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { mixSeed } from './util.js?v=3.10.0';

export const EASES = [['linear', 'Linear'], ['smooth', 'Ease in-out'], ['in', 'Ease in'], ['out', 'Ease out']];
export const SEED = '@seed';

export function ease(t, mode) {
  if (mode === 'smooth') return t * t * (3 - 2 * t);
  if (mode === 'in') return t * t;
  if (mode === 'out') return 1 - (1 - t) * (1 - t);
  return t;
}

/** The ranged parameter `k` of effect def `d`, or null. */
export const paramOf = (d, k) => (d && d.params.find(q => q.k === k && q.t === 'range')) || null;

/** 0..1 progress of a track at frame idx (holds before start and after end). */
export function trackT(tr, idx) {
  if (tr.end <= tr.start) return idx >= tr.start ? 1 : 0;
  return Math.min(1, Math.max(0, (idx - tr.start) / (tr.end - tr.start)));
}

/** A track's parameter value at frame idx, snapped to the param's step and clamped. */
export function trackValue(tr, q, idx) {
  const stp = q.step || 1;
  let v = tr.from + (tr.to - tr.from) * ease(trackT(tr, idx), tr.ease);
  v = Math.round(v / stp) * stp;
  return Math.min(q.max, Math.max(q.min, +v.toFixed(6)));
}

/**
 * Steps for frame idx: a shallow copy of `steps` with every track applied.
 * Several tracks may drive the same step (different settings), and a seed track rerolls
 * the step each frame inside its range (the original seed before it, the last roll after it).
 */
export function frameSteps(steps, tracks, idx, EFFECTS) {
  const out = steps.slice();
  for (const tr of tracks) {
    const st = out[tr.step];
    if (!st || st.fx !== tr.fx) continue;
    if (tr.param === SEED) {
      const k = Math.min(idx, tr.end) - tr.start;
      if (k > 0) out[tr.step] = { ...st, seed: mixSeed(st.seed, 0xF4A3 + k) };
      continue;
    }
    const q = paramOf(EFFECTS[st.fx], tr.param);
    if (q) out[tr.step] = { ...st, p: { ...st.p, [q.k]: trackValue(tr, q, idx) } };
  }
  return out;
}

/** Output order of frame indices: once, ping-pong, or once + hold the last frame for 1 s. */
export function sequence(n, fps, loop) {
  const idx = [...Array(n).keys()];
  if (loop === 'pingpong' && n > 2) for (let k = n - 2; k >= 1; k--) idx.push(k);
  if (loop === 'hold') for (let k = 0; k < fps; k++) idx.push(n - 1);
  return idx;
}
