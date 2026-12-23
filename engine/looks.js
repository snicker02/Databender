// The looks: ready-made stacks. Each step is [effect, settings, settings in pixels]; the pixel ones are for a picture
// 1000 px on its long side and are scaled to the one you have, so a look comes out the same on every photo.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { EFFECTS, defaultParams } from './effects.js?v=3.12.0';
import { makeStep } from './pipeline.js?v=3.12.0';
import { clamp, hashStr, mixSeed } from './util.js?v=3.12.0';

export const PLAIN = 'Just the photo';
export const LOOKS = {
  '': { [PLAIN]: [] },
  'Broken file': {
    'Datamosh': [['datamosh', { frames: 16, cover: 85, flow: 'swirl', trail: 20 }, { blk: 24, motion: 26 }]],
    'Heavy Rain': [['datamosh', { frames: 18, cover: 75, flow: 'gravity', trail: 45 }, { blk: 16, motion: 26 }], ['chromableed', { sub: 6, sat: 150 }, { shift: 8, blur: 4 }]],
    'Lost Packets': [['packetloss', { loss: 34, burst: 26, fill: 'smear' }, { blk: 24 }], ['chromableed', { sub: 8, sat: 170 }, { shift: 14, blur: 6 }], ['rgbshift', { ch: 2 }, { px: 5 }]],
    'Bad Download': [['jpegcrush', { q: 7, err: 30, drift: 45, sub: '420' }], ['packetloss', { loss: 7, burst: 26, fill: 'shift' }, { blk: 16 }]],
    'Shuffled Slabs': [['quadmosh', { detail: 45, frames: 8, cover: 80, flow: 'chaos', size: 'big', grid: 25 }, { max: 104, min: 8, motion: 34 }]],
    'Sound Wave': [['aecho', { decay: 72, fmt: 'u8', mode: 'wrap' }, { px: 90, rows: 14 }], ['atremolo', { depth: 45 }, { px: 330 }]],
    'Slipped Rows': [['slant', { bands: 6, slant: 2, height: 28 }], ['rgbshift', { ch: 0 }, { px: 6 }]],
    'Fractal Maze': [['pathscramble', { path: 'hilbert', op: 'shift', runs: 34, len: 6, amt: 2600 }]],
    'Frozen Window': [['blocktrails', { count: 9, copies: 34, curve: 45, dir: 'random' }, { size: 120, step: 7 }]]
  },
  'Melt and stretch': {
    'Melting': [['flowmelt', { field: 'curl', speed: 4, steps: 26, interp: 'soft' }, { scale: 150 }]],
    'Vortex': [['flowmelt', { field: 'vortex', speed: 5, steps: 34, interp: 'soft' }, { scale: 220 }], ['radialchroma', { mode: 'spin' }, { amt: 16 }]],
    'Pixel Sort': [['pixelsort', { amt: 82, dir: 0 }]],
    'Waterfall': [['pixelsort', { amt: 70, dir: 1 }], ['drip', { dens: 45, thr: 48, dir: 'down', fade: 'on' }, { len: 70 }]],
    'Long Exposure': [['pixelstretch', { dir: 'right', pos: 34, len: 100, slits: 7 }]],
    'Torn Strips': [['glitchbands', { count: 26, shift: 16, split: 10, hits: 'on' }, { height: 46 }], ['slant', { bands: 2, slant: 1, height: 16 }]]
  },
  'Screens and tape': {
    'Old Tape': [['vhs', { track: 55, noise: 40, chroma: 9, wobble: 3, head: 18 }], ['crt', { line: 35, mask: 20, boost: 125 }]],
    'TV Tube': [['crtconv', { conv: 7, shift: 2, purity: 20 }], ['crtdisplay', { curve: 45, scan: 50, mask: 'slot', maskS: 40, glow: 45, corner: 45, vignette: 45 }, { lh: 4, pitch: 2 }]],
    'No Signal': [['ntsc', { filter: 'raw', sat: 180, noise: 22, ghost: 30 }, { res: 640, cbw: 6 }], ['glitchbands', { count: 12, shift: 9, split: 14, hits: 'off' }, { height: 60 }]],
    'Cracked Phone': [['screencrack', { impacts: 2, ix: 66, iy: 30, cracks: 17, branch: 55, bleed: 45, rainbow: 65, shift: 4, lines: 7 }]],
    'Giant Pixels': [['lcdsub', { layout: 'rgb', gap: 10, boost: 400, glow: 60 }, { size: 9 }], ['bloom', { thr: 14, int: 130 }, { rad: 4 }]],
    'Photo of a Screen': [['screenphoto', { pitch: 3.1, angle: 3, moire: 85, keystone: 22, blur: 10, glare: 35, band: 20 }]]
  },
  'Film and print': {
    'Old Film': [['filmdamage', { scratch: 9, dust: 110, hair: 4, grain: 38, burn: 0, fade: 60 }], ['lensca', { lateral: 20, fringe: 10, distort: 0, vignette: 60 }]],
    'Light Leak': [['lightleak', { amount: 85, size: 65, count: 3, edge: 'random', tone: 'warm' }], ['lensca', { lateral: 26, fringe: 20, distort: 12, vignette: 45 }]],
    'Two-Ink Print': [['riso', { inks: 'pinkteal', grain: 45, density: 100, paper: 'cream' }, { misreg: 7 }]],
    'Photocopy': [['photocopy', { gens: 6, contrast: 62, toner: 40, drift: 1.5, streaks: 3, toner_c: 'black' }]],
    'Comic Dots': [['halftone', { ang: 30, mode: 'color', gain: 110 }, { cell: 9 }]]
  },
  'Color and shape': {
    'Synthwave': [['gradmap', { pal: 'synthwave', cycles: 1, mix: 90 }], ['rgbshift', { ch: 2 }, { px: 9 }], ['crt', { period: 4, line: 35, mask: 0, boost: 120 }]],
    'Acid': [['gradmap', { pal: 'acid', cycles: 1.5, wrap: 'ping', mix: 85 }], ['flowmelt', { field: 'contour', speed: 2, steps: 14, interp: 'soft' }, { scale: 160 }]],
    'Heat Camera': [['gradmap', { pal: 'thermal', cycles: 1, mix: 100 }], ['bloom', { thr: 62, int: 110 }, { rad: 14 }]],
    'Liquid Chrome': [['selfdisplace', { axis: 'both', src: 'lum' }, { amt: 44 }], ['solarcurve', { folds: 1.5, rainbow: 26, mix: 100 }]],
    'Neon Lines': [['neon', { gain: 3.4, col: 'angle', base: 8 }], ['bloom', { thr: 28, int: 190 }, { rad: 10 }]],
    'Stained Glass': [['crystal', { jit: 85, mode: 'shatter', shat: 18, grout: 2.5 }, { size: 46 }]],
    'Building Blocks': [['quadtree', { detail: 66, outline: 'dark' }, { min: 6, max: 96 }]],
    'Map Lines': [['contour', { bands: 9, mode: 'over', ink: 'dark', w: 1 }], ['duotone', { sh: 222, hh: 38, con: 140, mix: 70 }]],
    'Kaleidoscope': [['kaleido', { mode: 'kal', n: 8, rot: 20, cx: 40, cy: 42 }], ['radialchroma', { mode: 'zoom' }, { amt: 12 }]],
    'Picture in Picture': [['droste', { mode: 'spiral', scale: 40, levels: 12, turn: 0 }]],
    'Hall of Mirrors': [['vfeedback', { iter: 11, zoom: 80, rot: 11, mix: 88, hue: 22, blend: 'lighten', key: 'none', edge: 'mirror' }]]
  }
};
export const lookNames = () => Object.values(LOOKS).flatMap((g) => Object.keys(g));
export const lookOf = (name) => { for (const g of Object.values(LOOKS)) if (g[name]) return g[name]; return null; };
/** A value put on its own scale: in range and on a step. */
export function fit(q, v) { const st = q.step || 1; return +clamp(Math.round((v - q.min) / st) * st + q.min, q.min, q.max).toFixed(4); }
/** The steps of a look for a picture of this size. The same name always gives the same picture. */
export function lookSteps(name, W, H) {
  const k = Math.max(W, H) / 1000, base = hashStr(name);
  return (lookOf(name) || []).map(([fx, p, px], i) => {
    const o = { ...defaultParams(EFFECTS[fx]), ...p };
    for (const n in px) o[n] = fit(EFFECTS[fx].params.find((q) => q.k === n), px[n] * k);
    return makeStep(fx, o, mixSeed(base, i + 1));
  });
}
