// Changed copies of a stack (Evolve, More like this) and brand-new ones (Surprise me). Pure, no DOM.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { EFFECTS, randomParams } from './effects.js?v=3.13.0';
import { makeStep, cloneSteps, randomSteps } from './pipeline.js?v=3.13.0';
import { fit } from './looks.js?v=3.13.0';

// what Surprise me draws from: one that moves things, then maybe a color, then maybe a finish
export const PARTS = {
  move: ['datamosh', 'slicemosh', 'flowmelt', 'blocktrails', 'quadmosh', 'fieldmosh', 'ghostmosh', 'packetloss', 'jpegcrush', 'wavelet', 'pathscramble', 'pixelsort', 'drip', 'glitchbands', 'pixelstretch', 'slant',
    'wave', 'datasmear', 'interlace', 'kaleido', 'twirl', 'selfdisplace', 'crystal', 'quadtree', 'droste', 'vfeedback', 'blockshuffle', 'sliceshuffle', 'rowstutter', 'aecho', 'areverb', 'rollshutter', 'fftglitch'],
  color: ['rgbshift', 'channelswap', 'huerotate', 'gradmap', 'duotone', 'solarcurve', 'chromableed', 'chromamosh', 'palette', 'bitplane', 'neon', 'riso'],
  finish: ['vhs', 'crt', 'crtdisplay', 'ntsc', 'halftone', 'filmdamage', 'lightleak', 'bloom', 'radialchroma', 'lensca', 'crtconv', 'contour', 'screenphoto']
};
const kindOf = (fx) => Object.keys(PARTS).find((k) => PARTS[k].includes(fx));
const NEEDS_B = { partner: 'b', colour: 'b', source: 'b', mode: 'phaseb' };   // Image B stays out unless you chose it
const seedOf = (r) => (r() * 4294967296) >>> 0, pick = (a, r) => a[Math.floor(r() * a.length)];

function newStep(kind, fmt, r) {
  if (fmt === 'jpeg') return randomSteps(r, 1, 'jpeg', seedOf(r))[0];   // only byte effects work on a JPEG scan
  const def = EFFECTS[pick(PARTS[kind], r)], p = randomParams(def, r);
  for (const q of def.params) if (NEEDS_B[q.k] && p[q.k] === NEEDS_B[q.k]) p[q.k] = q.def;
  if (def.id === 'gradmap' && p.pal === 'iris') p.pal = q0(def, 'pal');
  if (def.id === 'vfeedback') p.iter = Math.min(p.iter, 14);   // slow above that
  return makeStep(def.id, p, seedOf(r));
}
const q0 = (def, k) => def.params.find((q) => q.k === k).def;

/** A changed copy of `steps`. strength 0..1. Masks, selections, switched-off steps and hand-edited bytes are kept. */
export function evolveSteps(steps, strength, fmt = 'bmp', r = Math.random) {
  if (!steps.some((s) => s.on && !EFFECTS[s.fx].raw)) return [...cloneSteps(steps), ...surpriseSteps(fmt, r)];
  const o = cloneSteps(steps), k = Math.max(0.05, Math.min(1, strength));
  for (const s of o) {
    const def = EFFECTS[s.fx]; if (!s.on || def.raw) continue;
    if (r() < 0.15 + 0.4 * k) s.seed = seedOf(r);
    for (const q of def.params) {
      if (q.t === 'range') {
        if (r() > 0.4 + 0.35 * k) continue;
        const [lo, hi] = q.rnd || [q.min, q.max], v = +s.p[q.k];
        s.p[q.k] = fit(q, Math.max(Math.min(lo, v), Math.min(Math.max(hi, v), v + (r() + r() - 1) * (hi - lo) * (0.15 + 0.65 * k))));
      } else if ((q.t === 'seg' || q.t === 'select') && q.k !== 'fmt' && r() < 0.2 * k && s.p[q.k] !== 'iris') {
        const opts = (q.rndOpts || q.opts).map((x) => x[0]).filter((x) => x !== NEEDS_B[q.k] && x !== 'iris'); if (opts.length) s.p[q.k] = pick(opts, r);
      }
    }
  }
  const live = o.map((s, i) => (s.on && !EFFECTS[s.fx].raw ? i : -1)).filter((i) => i >= 0), d = r();
  if (d < 0.38 * k && live.length < 5) {   // one more step, of a kind it hasn't got if there is one
    const have = new Set(live.map((i) => kindOf(o[i].fx))), miss = ['color', 'finish', 'move'].filter((x) => !have.has(x)), kind = miss.length ? pick(miss, r) : pick(['color', 'finish', 'move'], r);
    const st = newStep(kind, fmt, r); if (kind === 'finish' || fmt === 'jpeg') o.push(st); else o.splice(kind === 'move' ? live[0] : live[live.length - 1] + 1, 0, st);
  } else if (d < 0.55 * k && live.length > 1) o.splice(pick(live, r), 1);
  else if (d < 0.7 * k && live.length > 1) { const i = pick(live, r), n = newStep(kindOf(o[i].fx) || 'color', fmt, r); n.sel = o[i].sel; n.mask = o[i].mask; o[i] = n; }
  return o;
}
/** A brand-new stack of one to three steps. */
export function surpriseSteps(fmt = 'bmp', r = Math.random) {
  if (fmt === 'jpeg') return randomSteps(r, 1 + Math.floor(r() * 2), 'jpeg', seedOf(r));
  const o = [newStep('move', fmt, r)]; if (r() < 0.6) o.push(newStep('color', fmt, r)); if (r() < 0.45) o.push(newStep('finish', fmt, r));
  return o;
}
