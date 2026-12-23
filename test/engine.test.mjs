// Headless engine tests: node test/engine.test.mjs
import { encodeBMP, decodeBMP, geom, bmpInfo, BMP_HEADER } from '../engine/bmp.js';
import { jpegLayout, sanitizeJPEG, scanEnd } from '../engine/jpeg.js';
import { EFFECTS, EFFECT_LIST, GROUPS, defaultParams, randomParams, summarize } from '../engine/effects.js';
import { applyStep, replay, runSteps, makeStep, randomSteps, serializeRecipe, parseRecipe, cloneSteps } from '../engine/pipeline.js';
import { mulberry32 } from '../engine/util.js';
import { frameSteps, trackValue, trackT, sequence, ease, SEED } from '../engine/anim.js';
import { pathOrder, fft2, dwt2 } from '../engine/glitch2.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL:', m); } };
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function img(W, H, f) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, b] = f(x, y), i = (y * W + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; }
  return { width: W, height: H, data: d };
}
// width 37 → 111 bytes/row → 1 byte padding (exercises the drift bug)
const W = 37, H = 23;
const src = img(W, H, (x, y) => [(x * 7) & 255, (y * 11) & 255, ((x + y) * 5) & 255]);
const bmp = encodeBMP(src);
const { stride } = geom(W);
const env = { fmt: 'bmp', W, H, off: BMP_HEADER, stride, protect: true, scanStart: 0 };

// --- BMP roundtrip
{
  const d = decodeBMP(bmp, W, H, {});
  ok(d.width === W && d.height === H, 'decode dims');
  ok(eq(Array.from(d.data), Array.from(src.data)), 'bmp roundtrip exact');
  const inf = bmpInfo(bmp); ok(inf.w === W && inf.h === H && inf.off === 54 && inf.bpp === 24, 'bmpInfo');
  ok(stride === 112, 'stride with padding');
  // decode-as never throws, any combo
  for (const fmt of ['bgr24', 'rgb24', 'bgra32', 'gray8', 'rgb565']) for (const pad of [true, false]) {
    const r = decodeBMP(bmp, W, H, { fmt, pad, dw: -5, nudge: 7, fill: true, flip: false });
    ok(r.data.length === r.width * r.height * 4, 'decode-as ' + fmt + pad);
  }
  ok(decodeBMP(new Uint8Array(0), W, H, {}).width === W, 'empty decode safe');
  ok(decodeBMP(bmp.slice(0, 60), W, H, {}).height === H, 'truncated decode safe');
}

// --- Every effect: runs, deterministic, header protected, length rules
for (const def of EFFECT_LIST) {
  const p = def.id === 'poke' ? { offset: 100, value: 7 } : defaultParams(def);
  const st = makeStep(def.id, p, 1234);
  let a, b;
  try { a = applyStep(bmp, st, env); b = applyStep(bmp, st, env); } catch (e) { ok(false, def.id + ' threw ' + e.message); continue; }
  ok(a instanceof Uint8Array, def.id + ' returns Uint8Array');
  ok(eq(a, b), def.id + ' deterministic');
  ok(eq(bmp, encodeBMP(src)), def.id + ' did not mutate input');
  if (!def.raw) ok(eq(a.subarray(0, 54), bmp.subarray(0, 54)), def.id + ' header protected');
  if (!def.len) ok(a.length === bmp.length, def.id + ' length preserved');
  ok(typeof summarize(def, p) === 'string', def.id + ' summarize');
  const r = mulberry32(9); const rp = randomParams(def, r);
  for (const q of def.params) if (q.t === 'range') ok(rp[q.k] >= q.min && rp[q.k] <= q.max, def.id + '.' + q.k + ' random in range');
}
ok(EFFECT_LIST.filter(d => d.group).every(d => GROUPS.some(g => g[0] === d.group)), 'all groups exist');
{ const seen = new Map(); for (const d of EFFECT_LIST) seen.set(d.id, (seen.get(d.id) || 0) + 1); const dup = [...seen].filter(([, n]) => n > 1).map(([k]) => k); ok(!dup.length, 'effect ids are unique' + (dup.length ? ': ' + dup.join(', ') : '')); }
ok(EFFECT_LIST.length >= 40, 'effect count ' + EFFECT_LIST.length);

// --- Different seeds → different results (repeat-apply bug fix)
{
  const a = applyStep(bmp, makeStep('noise', { amt: 5 }, 1), env), b = applyStep(bmp, makeStep('noise', { amt: 5 }, 2), env);
  ok(!eq(a, b), 'seed changes noise');
}

// --- Channel targeting stays aligned across padded rows (drift bug fix)
{
  const out = applyStep(bmp, makeStep('channel', { ch: 2, amt: 100 }, 5), env);
  const d0 = decodeBMP(bmp, W, H, {}).data, d1 = decodeBMP(out, W, H, {}).data;
  let gbSame = true, rChanged = 0;
  for (let i = 0; i < d0.length; i += 4) { if (d0[i + 1] !== d1[i + 1] || d0[i + 2] !== d1[i + 2]) gbSame = false; if (d0[i] !== d1[i]) rChanged++; }
  ok(gbSame, 'channel=red leaves G,B untouched on every row');
  ok(rChanged > W * H * 0.9, 'channel=red hits red');
  const sw = decodeBMP(applyStep(bmp, makeStep('channelswap', { mode: 'rb' }, 1), env), W, H, {}).data;
  let swapOk = true; for (let i = 0; i < d0.length; i += 4) if (sw[i] !== d0[i + 2] || sw[i + 2] !== d0[i] || sw[i + 1] !== d0[i + 1]) swapOk = false;
  ok(swapOk, 'channel swap R<->B exact on all rows');
  const h0 = decodeBMP(applyStep(bmp, makeStep('huerotate', { deg: 0 }, 1), env), W, H, {}).data;
  let hueMax = 0; for (let i = 0; i < d0.length; i++) hueMax = Math.max(hueMax, Math.abs(h0[i] - d0[i]));
  ok(hueMax <= 1, 'hue rotate 0° ≈ identity (max diff ' + hueMax + ')');
}

// --- Selection composite: only pixels inside the rect change
{
  const sel = { x0: 0.25, y0: 0.2, x1: 0.6, y1: 0.7 };
  const out = applyStep(bmp, makeStep('invert', {}, 1, sel), env);
  const d0 = decodeBMP(bmp, W, H, {}).data, d1 = decodeBMP(out, W, H, {}).data;
  const X0 = Math.floor(0.25 * W), X1 = Math.ceil(0.6 * W), Y0 = Math.floor(0.2 * H), Y1 = Math.ceil(0.7 * H);
  let inside = true, outside = true;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, inR = x >= X0 && x < X1 && y >= Y0 && y < Y1;
    if (inR && d1[i] !== 255 - d0[i]) inside = false;
    if (!inR && d1[i] !== d0[i]) outside = false;
  }
  ok(inside, 'selection: inside inverted'); ok(outside, 'selection: outside untouched');
  const ps = applyStep(bmp, makeStep('pixelsort', { amt: 100, dir: 1 }, 1, sel), env);
  const dp = decodeBMP(ps, W, H, {}).data; let outsideP = true;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, inR = x >= X0 && x < X1 && y >= Y0 && y < Y1; if (!inR && (dp[i] !== d0[i] || dp[i + 1] !== d0[i + 1])) outsideP = false; }
  ok(outsideP, 'selection: vertical pixel sort stays inside');
  const ec = applyStep(bmp, makeStep('echo', { inten: 50 }, 3, sel), env);
  ok(ec.length > bmp.length, 'selection: echo still grows');
  const rowsBefore = 54 + (H - Y1) * stride;
  ok(eq(ec.subarray(0, rowsBefore), bmp.subarray(0, rowsBefore)), 'selection: echo leaves rows below band untouched');
}

// --- Pipeline replay + cache
{
  const steps = [makeStep('noise', { amt: 3 }, 11), makeStep('echo', { inten: 40 }, 12), makeStep('pixelsort', { amt: 60, dir: 0 }, 13), makeStep('aecho', defaultParams(EFFECTS.aecho), 14)];
  const cache = [];
  const full = replay(bmp, steps, env, cache, 0);
  ok(cache.length === 4, 'cache filled');
  steps[2].p.amt = 30;
  const partial = replay(bmp, steps, env, cache, 2);
  const fresh = runSteps(bmp, steps, env);
  ok(eq(partial, fresh), 'partial replay == fresh replay');
  ok(!eq(partial, full), 'param edit changes output');
  steps[1].on = false;
  const off = replay(bmp, steps, env, cache, 1);
  ok(eq(off, runSteps(bmp, steps, env)), 'toggle replay consistent');
  ok(off.length === bmp.length, 'disabled echo → length restored');
  ok(replay(bmp, [], env, [], 0) === bmp, 'empty stack returns base');
  const jenv = { ...env, fmt: 'jpeg' };
  const st = [makeStep('pixelsort', { amt: 60, dir: 0 }, 1)];
  ok(runSteps(bmp, st, jenv) === bmp, 'pixel step skipped in jpeg mode');
}

// --- Recipe roundtrip
{
  const steps = randomSteps(mulberry32(5), 6, 'bmp', 777, { x0: 0, y0: 0, x1: 0.5, y1: 0.5 });
  const txt = serializeRecipe({ fmt: 'bmp', steps });
  const r = parseRecipe(txt);
  ok(r.steps.length === 6 && r.dropped === 0, 'recipe roundtrip count');
  ok(eq(runSteps(bmp, r.steps, env), runSteps(bmp, cloneSteps(steps), env)), 'recipe roundtrip reproduces output');
  const bad = parseRecipe(JSON.stringify({ app: 'databender', steps: [{ fx: 'nope' }, { fx: 'noise', p: {} }] }));
  ok(bad.steps.length === 1 && bad.dropped === 1 && bad.steps[0].p.amt === 3, 'recipe tolerant of unknown fx / missing params');
  let threw = false; try { parseRecipe('{"x":1}'); } catch { threw = true; } ok(threw, 'rejects non-recipe');
  const js = randomSteps(mulberry32(1), 30, 'jpeg', 1);
  ok(js.every(s => EFFECTS[s.fx].kind === 'stream'), 'jpeg random pool = stream only');
}

// --- JPEG helpers on a synthetic stream
{
  // SOI, APP0(len16), SOS(len 12) , scan..., EOI
  const app0 = [0xFF, 0xE0, 0x00, 0x10, ...new Array(14).fill(0)];
  const sos = [0xFF, 0xDA, 0x00, 0x0C, ...new Array(10).fill(1)];
  const scan = [0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD3, 0x56, 0xFF, 0xC4, 0x99, 0xFF];
  const j = Uint8Array.from([0xFF, 0xD8, ...app0, ...sos, ...scan, 0xFF, 0xD9]);
  const L = jpegLayout(j); const s = 2 + app0.length + sos.length;
  ok(L.scanStart === s && !L.progressive, 'jpeg scan start ' + L.scanStart + ' vs ' + s);
  ok(scanEnd(j) === j.length - 2, 'scanEnd keeps EOI');
  const c = sanitizeJPEG(j, s), sc = Array.from(c.subarray(s, c.length - 2));
  ok(sc[1] === 0xFF && sc[2] === 0x00, 'keeps FF00 stuffing');
  ok(sc[4] === 0xFF && sc[5] === 0xD3, 'keeps RSTn');
  ok(sc[7] === 0xFE, 'neutralizes stray FFC4');
  ok(sc[10] === 0xFE, 'neutralizes FF before EOI');
  ok(c[c.length - 2] === 0xFF && c[c.length - 1] === 0xD9, 'EOI intact');
  const noEOI = sanitizeJPEG(j.slice(0, j.length - 2), s);
  ok(noEOI[noEOI.length - 2] === 0xFF && noEOI[noEOI.length - 1] === 0xD9, 'appends missing EOI');
  const jenv = { fmt: 'jpeg', W: 10, H: 10, off: 0, stride: 30, protect: true, scanStart: s };
  for (const def of EFFECT_LIST.filter(d => d.kind === 'stream' && !d.raw)) {
    const o = applyStep(j, makeStep(def.id, defaultParams(def), 3), jenv);
    ok(eq(o.subarray(0, s), j.subarray(0, s)), 'jpeg header protected by ' + def.id);
    ok(o[o.length - 2] === 0xFF && o[o.length - 1] === 0xD9, 'jpeg EOI protected by ' + def.id);
  }
}

// --- Art effects: identities at neutral settings, symmetry, selection containment, speed
{
  const D = o => decodeBMP(o, W, H, {}).data, d0 = D(bmp);
  const same = (fx, p, tol = 1) => { const d = D(applyStep(bmp, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), env)); let m = 0; for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i] - d0[i])); ok(m <= tol, fx + ' identity at neutral (max diff ' + m + ')'); };
  same('gradmap', { mix: 0 }); same('duotone', { mix: 0 }); same('solarcurve', { mix: 0 });
  same('twirl', { str: 0 }); same('radialchroma', { amt: 0 }); same('selfdisplace', { amt: 0 });
  same('crt', { line: 0, mask: 0, boost: 100 }); same('bloom', { int: 0 }); same('neon', { gain: 0.5, base: 100 }, 130);
  same('kaleido', { mode: 'mx', cx: 100 });
  const q = D(applyStep(bmp, makeStep('kaleido', { ...defaultParams(EFFECTS.kaleido), mode: 'quad' }, 1), env));
  let sym = true; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = (y * W + x) * 4, b = (y * W + (W - 1 - x)) * 4, c = ((H - 1 - y) * W + x) * 4; if (q[a] !== q[b] || q[a] !== q[c]) sym = false; }
  ok(sym, 'quad mirror is exactly symmetric in x and y');
  const g = D(applyStep(bmp, makeStep('gradmap', { pal: 'gameboy', cycles: 1, offset: 0, wrap: 'ping', mix: 100 }, 1), env));
  const gb = new Set(); for (let i = 0; i < g.length; i += 4) gb.add(g[i + 1] >= g[i] && g[i + 1] >= g[i + 2]); ok(gb.size === 1 && gb.has(true), 'gameboy gradient map is green-dominant everywhere');
  // Iris gradient map: a pure-blue Iris LUT maps every pixel to blue; empty Iris data falls back to synthwave
  {
    const lut = new Uint8Array(768); for (let i = 0; i < 256; i++) lut[i * 3 + 2] = 255;
    const b64 = btoa(String.fromCharCode(...lut));
    const gi = D(applyStep(bmp, makeStep('gradmap', { ...defaultParams(EFFECTS.gradmap), pal: 'iris', iris: b64, irisName: 'Blue', mix: 100 }, 1), env));
    let blue = true; for (let i = 0; i < gi.length; i += 4) if (gi[i] !== 0 || gi[i + 1] !== 0 || gi[i + 2] !== 255) blue = false;
    ok(blue, 'Iris gradient map uses the stored LUT exactly');
    const ge = D(applyStep(bmp, makeStep('gradmap', { ...defaultParams(EFFECTS.gradmap), pal: 'iris', iris: '', mix: 100 }, 1), env));
    const gs = D(applyStep(bmp, makeStep('gradmap', { ...defaultParams(EFFECTS.gradmap), pal: 'synthwave', mix: 100 }, 1), env));
    ok(ge.every((v, i) => v === gs[i]), 'Iris with no gradient falls back to Synthwave');
    const sm = summarize(EFFECTS.gradmap, { ...defaultParams(EFFECTS.gradmap), pal: 'iris', iris: b64, irisName: 'Blue' });
    ok(sm.includes('“Blue”') && !sm.includes(b64.slice(0, 12)), 'stack summary shows the Iris name, not the data: ' + sm);
    ok(serializeRecipe && parseRecipe(serializeRecipe({ steps: [makeStep('gradmap', { ...defaultParams(EFFECTS.gradmap), pal: 'iris', iris: b64, irisName: 'Blue' }, 1)] })).steps[0].p.iris === b64, 'recipes carry the Iris gradient');
    let rndIris = false; const rr = mulberry32(5); for (let k = 0; k < 400; k++) if (randomParams(EFFECTS.gradmap, rr).pal === 'iris') rndIris = true;
    ok(!rndIris, 'random steps never pick an empty Iris palette');
  }
  const sel = { x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.6 };
  for (const fx of ['kaleido', 'twirl', 'crystal', 'halftone', 'bloom', 'drip', 'quadtree']) {
    const o = D(applyStep(bmp, makeStep(fx, defaultParams(EFFECTS[fx]), 4, sel), env));
    const X0 = Math.floor(0.3 * W), X1 = Math.ceil(0.7 * W), Y0 = Math.floor(0.3 * H), Y1 = Math.ceil(0.6 * H);
    let outside = true; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (x >= X0 && x < X1 && y >= Y0 && y < Y1) continue; const i = (y * W + x) * 4; if (o[i] !== d0[i] || o[i + 1] !== d0[i + 1] || o[i + 2] !== d0[i + 2]) outside = false; }
    ok(outside, fx + ' stays inside selection');
  }
  // speed at full working size
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0 };
  const times = [];
  for (const d of EFFECT_LIST.filter(e => e.group === 'artcolour' || e.group === 'artform')) {
    const t0 = performance.now(); applyStep(big, makeStep(d.id, defaultParams(d), 1), benv); const ms = performance.now() - t0;
    times.push(d.id + ' ' + ms.toFixed(0) + 'ms'); ok(ms < 1500, d.id + ' under 1.5s at 1200x900 (' + ms.toFixed(0) + 'ms)');
  }
  console.log('art timings @1200x900:', times.join(', '));
}

// --- Glitch batch 3: codec / signal / mangling
{
  const { fdct, idct } = await import('../engine/glitch.js');
  const D = o => decodeBMP(o, W, H, {}).data, d0 = D(bmp);
  const run = (fx, p, seed = 1, sel = null, base = bmp) => applyStep(base, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed, sel), env);
  const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  const meanDiff = (a, b) => { let t = 0, n = 0; for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; t += Math.abs(a[i] - b[i]); n++; } return t / n; };
  // DCT math
  const blk = Float32Array.from({ length: 64 }, (_, i) => (i * 37 % 255) - 128), F = new Float32Array(64), back = new Float32Array(64), tmp = new Float32Array(64);
  fdct(blk, F, tmp); idct(F, back, tmp);
  ok(maxDiff(blk, back) < 1e-3, 'DCT round-trip exact (' + maxDiff(blk, back).toExponential(1) + ')');
  const flat = new Float32Array(64).fill(10); fdct(flat, F, tmp);
  ok(Math.abs(F[0] - 80) < 1e-3 && Math.max(...Array.from(F).slice(1).map(Math.abs)) < 1e-3, 'DCT of flat block: DC = 8·v, AC = 0');
  // neutral settings → identity (or near)
  ok(maxDiff(D(run('chromableed', { sub: 1, shift: 0, blur: 0, sat: 100 })), d0) <= 2, 'chroma bleed neutral ≈ identity');
  ok(maxDiff(D(run('packetloss', { loss: 0 })), d0) === 0, 'packet loss 0% = identity');
  ok(maxDiff(D(run('datamosh', { cover: 0 })), d0) === 0, 'datamosh 0% coverage = identity');
  ok(maxDiff(D(run('datamosh', { motion: 0 })), d0) === 0, 'datamosh zero motion = identity');
  ok(maxDiff(D(run('bitplane', { op: 'shift', dx: 0, dy: 0 })), d0) === 0, 'bit-plane shift by 0 = identity');
  ok(maxDiff(D(run('glitchbands', { shift: 0, split: 0, hits: 'off' })), d0) === 0, 'glitch bands with no shift/split/hits = identity');
  ok(maxDiff(D(run('pixelstretch', { len: 0 })), d0) === 0, 'pixel stretch length 0 = identity');
  ok(maxDiff(D(run('bayer', { pat: 'rggb', mix: 0 })), d0) <= 1, 'bayer mix 0 = identity');
  const jq = meanDiff(D(run('jpegcrush', { q: 60, err: 0, drift: 0, sub: '444' })), d0);
  ok(jq < 4, 'jpeg crush q60 4:4:4 stays close (mean diff ' + jq.toFixed(2) + ')');
  const jl = meanDiff(D(run('jpegcrush', { q: 2, err: 0, drift: 0 })), d0);
  ok(jl > jq, 'lower quality = more error (' + jl.toFixed(2) + ' > ' + jq.toFixed(2) + ')');
  const by = meanDiff(D(run('bayer', { pat: 'rggb' })), d0), bw = meanDiff(D(run('bayer', { pat: 'bggr' })), d0);
  ok(by < 12 && bw > by, 'bayer correct pattern ≈ source (' + by.toFixed(1) + '), wrong pattern worse (' + bw.toFixed(1) + ')');
  // palette never exceeds N colors
  for (const mode of ['none', 'offset', 'shuffle', 'cycle']) {
    const o = D(run('palette', { n: 7, mode })), set = new Set();
    for (let i = 0; i < o.length; i += 4) set.add((o[i] << 16) | (o[i + 1] << 8) | o[i + 2]);
    ok(set.size <= 7, 'palette ' + mode + ' uses ≤ 7 colors (' + set.size + ')');
  }
  // reversible stream ops
  for (const w of [2, 4, 8]) { const a = run('endian', { word: w }); ok(eq(run('endian', { word: w }, 1, null, a), bmp), 'endian ' + w * 8 + '-bit twice = identity'); }
  for (const win of [0, 1, 5]) { const a = run('deinterleave', { k: 3, win, mode: 'de' }); ok(eq(run('deinterleave', { k: 3, win, mode: 'inter' }, 1, null, a), bmp), 'deinterleave→interleave = identity (win ' + win + ')'); }
  // wordpad: growth = lone LFs (+ lone CRs in full mode); BEL→space
  { const reg = bmp.subarray(54); let lf = 0, cr = 0, bel = 0;
    for (let i = 0; i < reg.length; i++) { if (reg[i] === 10 && (i === 0 || reg[i - 1] !== 13)) lf++; if (reg[i] === 13 && (i + 1 >= reg.length || reg[i + 1] !== 10)) cr++; if (reg[i] === 7) bel++; }
    const a = run('wordpad', { mode: 'lf' }), b2 = run('wordpad', { mode: 'full' });
    ok(a.length === bmp.length + lf, 'wordpad LF: +' + lf + ' bytes');
    ok(b2.length === bmp.length + lf + cr, 'wordpad full: +' + (lf + cr) + ' bytes');
    ok(!b2.subarray(54).includes(7) || bel === 0, 'wordpad full removes BEL');
    const clean = bmp.map((v, i) => (i >= 54 && (v === 10 || v === 13 || v === 7) ? 9 : v));
    ok(eq(run('wordpad', { mode: 'full' }, 1, null, clean), clean), 'wordpad on text-safe bytes = identity'); }
  // text re-encode
  { let hi = 0; for (let i = 54; i < bmp.length; i++) if (bmp[i] >= 128) hi++;
    ok(run('textmangle', { mode: 'latin1', rate: 100 }).length === bmp.length + hi, 'latin1→utf8 at 100% adds one byte per high byte (' + hi + ')');
    const ascii = bmp.map((v, i) => (i >= 54 ? v & 0x7F : v));
    ok(eq(run('textmangle', { mode: 'replace', rate: 100 }, 1, null, ascii), ascii), 'bad-UTF-8 replace leaves pure ASCII untouched');
    const a7 = run('textmangle', { mode: 'ascii7', rate: 100 }); ok(a7.subarray(54).every(v => v < 128) && a7.length === bmp.length, '7-bit strips every high bit');
    const rep = run('textmangle', { mode: 'replace', rate: 100 }); let fffd = 0; for (let i = 54; i + 2 < rep.length; i++) if (rep[i] === 0xEF && rep[i + 1] === 0xBF && rep[i + 2] === 0xBD) fffd++;
    ok(fffd > 0 && rep.length > bmp.length, 'bad UTF-8 becomes U+FFFD (' + fffd + ')'); }
  // burst: rate 0 on small file ≈ untouched; high rate damages
  { let flips = 0; for (let seed = 1; seed <= 20; seed++) if (!eq(run('burst', { rate: 0 }, seed), bmp)) flips++; ok(flips <= 1, 'burst at 1/MB leaves a 2.6 KB file intact in ≥19/20 seeds (' + flips + ' hit)'); }
  { let dam = 0; const o = run('burst', { rate: 100, len: 400, dens: 100 }); for (let i = 0; i < o.length; i++) if (o[i] !== bmp[i]) dam++; ok(dam > 1000, 'burst high rate damages (' + dam + ' bytes)'); }
  // selection containment for every new pixel effect
  const sel = { x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.6 }, X0 = Math.floor(0.3 * W), X1 = Math.ceil(0.7 * W), Y0 = Math.floor(0.3 * H), Y1 = Math.ceil(0.6 * H);
  for (const d of EFFECT_LIST.filter(e => ['codec', 'signal', 'mosh'].includes(e.group))) {
    const o = D(run(d.id, {}, 4, sel)); let outside = true;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (x >= X0 && x < X1 && y >= Y0 && y < Y1) continue; const i = (y * W + x) * 4; if (o[i] !== d0[i] || o[i + 1] !== d0[i + 1] || o[i + 2] !== d0[i + 2]) outside = false; }
    ok(outside, d.id + ' stays inside selection');
  }
  // speed at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0 };
  const times = [];
  for (const d of EFFECT_LIST.filter(e => ['codec', 'signal', 'mangle', 'mosh'].includes(e.group))) {
    const t0 = performance.now(); applyStep(big, makeStep(d.id, defaultParams(d), 1), benv); const ms = performance.now() - t0;
    times.push(d.id + ' ' + ms.toFixed(0)); ok(ms < 1500, d.id + ' under 1.5s at 1200x900 (' + ms.toFixed(0) + 'ms)');
  }
  console.log('glitch timings ms @1200x900:', times.join(', '));
}

// --- Mosh family (3.2.0)
{
  const D = o => decodeBMP(o, W, H, {}).data, d0 = D(bmp);
  const run = (fx, p, seed = 1, sel = null) => applyStep(bmp, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed, sel), env);
  const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  // backward compatibility: Coherent/Chaotic datamosh renders exactly as in 3.1 (recipes stay identical)
  {
    const BW = 97, BH = 61, dd = new Uint8ClampedArray(BW * BH * 4);
    for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) { const i = (y * BW + x) * 4; dd[i] = (x * 9) & 255; dd[i + 1] = (y * 13) & 255; dd[i + 2] = ((x ^ y) * 7) & 255; dd[i + 3] = 255; }
    const b2 = encodeBMP({ width: BW, height: BH, data: dd }), e2 = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0 };
    const hsh = b => { let x = 2166136261; for (const v of b) { x ^= v; x = Math.imul(x, 16777619); } return (x >>> 0).toString(16); };
    const cases = [{}, { flow: 'chaos' }, { blk: 8, motion: 30, frames: 12, cover: 100 }, { flow: 'chaos', blk: 24, motion: 5, frames: 3, cover: 40 }];
    const want = ['23c0ea4f', '1ca6cf1b', 'bb81aef3', 'd89784f1'];
    cases.forEach((p, k) => ok(hsh(applyStep(b2, makeStep('datamosh', { ...defaultParams(EFFECTS.datamosh), ...p }, 1000 + k), e2)) === want[k], 'datamosh 3.1 fingerprint ' + k + ' unchanged'));
  }
  ok(maxDiff(D(run('datamosh', { refresh: 60, frames: 1, cover: 100 }, 3)), d0) > 0, 'datamosh refresh runs');
  ok(maxDiff(D(applyStep(bmp, makeStep('datamosh', { ...defaultParams(EFFECTS.datamosh), cover: 100, frames: 4 }, 3), env)), d0) > 0, 'datamosh moves at full coverage');
  { // refresh 100%: every moving block gets an I-block every frame → back to the source
    const p = { ...defaultParams(EFFECTS.datamosh), cover: 100, frames: 5 };
    const full = makeStep('datamosh', p, 7); full.p.refresh = 100; // beyond the UI max on purpose: all blocks refresh
    ok(maxDiff(D(applyStep(bmp, full, env)), d0) === 0, 'datamosh with every block refreshed = source');
  }
  for (const interp of ['block', 'smooth']) ok(maxDiff(D(run('datamosh', { motion: 0, interp })), d0) === 0, 'datamosh zero motion = identity (' + interp + ')');
  const flows = ['swirl', 'chaos', 'bloom', 'contour', 'radial', 'dir'], outs = flows.map(f => run('datamosh', { flow: f, cover: 100, motion: 8, frames: 4 }, 9));
  flows.forEach((f, i) => ok(eq(outs[i], run('datamosh', { flow: f, cover: 100, motion: 8, frames: 4 }, 9)), 'datamosh ' + f + ' deterministic'));
  ok(new Set(outs.map(o => o.join(','))).size === flows.length, 'every datamosh vector mode gives a different image');
  ok(!eq(run('datamosh', { angle: 90, flow: 'dir', cover: 100 }), run('datamosh', { angle: 0, flow: 'dir', cover: 100 })), 'angle rotates the vectors');
  ok(!eq(run('datamosh', { interp: 'smooth', cover: 100 }), run('datamosh', { interp: 'block', cover: 100 })), 'smooth field differs from blocky');
  ok(!eq(run('datamosh', { resid: 60, cover: 100 }), run('datamosh', { resid: 0, cover: 100 })), 'residual leaks source detail');
  for (const field of ['curl', 'contour', 'bloom', 'vortex', 'wind']) for (const interp of ['sharp', 'soft']) {
    ok(maxDiff(D(run('flowmelt', { field, interp, speed: 0 })), d0) === 0, 'flow melt speed 0 = identity (' + field + '/' + interp + ')');
    ok(maxDiff(D(run('flowmelt', { field, interp })), d0) > 0, 'flow melt moves (' + field + '/' + interp + ')');
  }
  ok(maxDiff(D(run('blocktrails', {})), d0) > 0, 'block trails stamp');
  // block trails only ever copy source pixels: every output pixel equals some source pixel
  { const o = D(run('blocktrails', { count: 20 })), set = new Set(); for (let i = 0; i < d0.length; i += 4) set.add((d0[i] << 16) | (d0[i + 1] << 8) | d0[i + 2]);
    let all = true; for (let i = 0; i < o.length; i += 4) if (!set.has((o[i] << 16) | (o[i + 1] << 8) | o[i + 2])) all = false; ok(all, 'block trails only copy existing pixels'); }
  // worst-case timings at max settings, 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0 };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'datamosh max': T('datamosh', { frames: 32, cover: 100, motion: 96, resid: 100, refresh: 60 }), 'datamosh smooth max': T('datamosh', { frames: 32, cover: 100, interp: 'smooth', blk: 8, resid: 100 }),
    'flowmelt soft 40': T('flowmelt', { interp: 'soft', steps: 40 }), 'flowmelt contour 40': T('flowmelt', { field: 'contour', steps: 40, scale: 400 }), 'blocktrails max': T('blocktrails', { count: 40, size: 160, copies: 80 }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 4000, k + ' under 4 s worst case (' + ms.toFixed(0) + ' ms)');
  console.log('mosh worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

// --- Mosh family, batch 2 (3.4.0): gravity, shear, trail, Partner mosh, Slice mosh
{
  // image where every column / row has its own distinct color component, so provenance is checkable
  const PW = 96, PH = 64, pimg = img(PW, PH, (x, y) => [(x * 37) & 255, (y * 53) & 255, ((x * 7) ^ (y * 11)) & 255]);
  const pb = encodeBMP(pimg), penv = { fmt: 'bmp', W: PW, H: PH, off: 54, stride: geom(PW).stride, protect: true, scanStart: 0, base: null };
  const D = o => decodeBMP(o, PW, PH, {}).data, d0 = D(pb);
  const run = (fx, p, seed = 1, env = penv, base = pb) => applyStep(base, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), env);
  const meanDiff = (a, b) => { let t = 0, n = 0; for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; t += Math.abs(a[i] - b[i]); n++; } return t / n; };
  { const o = D(run('datamosh', { flow: 'gravity', cover: 100, motion: 12, frames: 6 })); let colOk = true;
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) if (o[(y * PW + x) * 4] !== d0[(y * PW + x) * 4]) colOk = false;   // R encodes the column
    ok(colOk && meanDiff(o, d0) > 0, 'gravity moves pixels only vertically'); }
  { const o = D(run('datamosh', { flow: 'shear', cover: 100, motion: 12, frames: 6 })); let rowOk = true;
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) if (o[(y * PW + x) * 4 + 1] !== d0[(y * PW + x) * 4 + 1]) rowOk = false;   // G encodes the row
    ok(rowOk && meanDiff(o, d0) > 0, 'shear moves pixels only horizontally'); }
  { const g90 = D(run('datamosh', { flow: 'gravity', angle: 90, cover: 100, motion: 12, frames: 6 })); let rowOk = true;
    for (let i = 0; i < g90.length; i += 4) if (g90[i + 1] !== d0[i + 1]) rowOk = false;
    ok(rowOk, 'gravity rotated 90° falls sideways'); }
  ok(!eq(run('datamosh', { trail: 50, cover: 100, frames: 6 }), run('datamosh', { trail: 0, cover: 100, frames: 6 })), 'trail changes the smear');
  ok(eq(run('datamosh', { trail: 0 }), run('datamosh', {})), 'trail 0 = no trail');
  // Partner mosh
  ok(eq(run('partnermosh', { motion: 0, reveal: 0 }), pb) || meanDiff(D(run('partnermosh', { motion: 0, reveal: 0 })), d0) === 0, 'partner mosh with zero motion = identity');
  { const glitched = run('noise', { amt: 60 }), genv = { ...penv, base: pb }, before = meanDiff(D(glitched), d0);
    const pm = p => meanDiff(D(run('partnermosh', { partner: 'source', frames: 10, ...p }, 1, genv, glitched)), d0);
    const still = pm({ motion: 0, reveal: 40, resid: 0 }), want = before * Math.pow(1 - 0.4 * 0.25, 10);
    ok(Math.abs(still - want) < 2, 'reveal at zero motion fades toward the original exactly (' + still.toFixed(1) + ' vs ' + want.toFixed(1) + ')');
    const r0 = pm({ reveal: 0, resid: 0 }), rv = pm({ reveal: 40, resid: 0 }), rs = pm({ reveal: 0, resid: 100 });
    ok(rv < r0 * 0.8, 'reveal pulls the moshed image toward the original (' + r0.toFixed(1) + ' → ' + rv.toFixed(1) + ')');
    ok(rs < r0, 'residual leaks the original\'s detail back in (' + r0.toFixed(1) + ' → ' + rs.toFixed(1) + ')'); }
  for (const partner of ['source', 'mirror', 'flip', 'rot']) for (const flow of ['contour', 'bloom', 'both']) {
    const a = run('partnermosh', { partner, flow }), b = run('partnermosh', { partner, flow });
    ok(eq(a, b) && meanDiff(D(a), d0) > 0, 'partner mosh ' + partner + '/' + flow + ' deterministic and moves');
  }
  ok(!eq(run('partnermosh', { partner: 'mirror' }), run('partnermosh', { partner: 'flip' })), 'different partners give different images');
  // Slice mosh
  ok(eq(run('slicemosh', { motion: 0 }), pb), 'slice mosh zero motion = identity');
  { const changed = o => { let n = 0; for (let i = 0; i < o.length; i += 4) if (o[i] !== d0[i] || o[i + 1] !== d0[i + 1] || o[i + 2] !== d0[i + 2]) n++; return n; };
    const a = changed(D(run('slicemosh', { extend: 'slice', slices: 3 }, 5))), b = changed(D(run('slicemosh', { extend: 'row', slices: 3 }, 5))), f = changed(D(run('slicemosh', { extend: 'frame', slices: 3 }, 5)));
    ok(a <= b && b <= f && f > a, 'slice → row → frame damages progressively more (' + a + ' ≤ ' + b + ' ≤ ' + f + ')'); }
  // worst cases at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, base: big };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'partner max': T('partnermosh', { frames: 32, blk: 8, resid: 100, reveal: 50, interp: 'smooth' }), 'slice frame max': T('slicemosh', { frames: 24, extend: 'frame', slices: 40, trail: 90 }), 'datamosh trail max': T('datamosh', { frames: 32, cover: 100, trail: 90, resid: 100, flow: 'gravity' }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 4000, k + ' under 4 s (' + ms.toFixed(0) + ' ms)');
  console.log('mosh-2 worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

// --- Mosh family, batch 3 (3.8.0): chroma, ghost, quadtree, field, camera motions
{
  const PW = 96, PH = 64, pimg = img(PW, PH, (x, y) => [(x * 37) & 255, (y * 53) & 255, ((x * 7) ^ (y * 11)) & 255]);
  const pb = encodeBMP(pimg), penv = { fmt: 'bmp', W: PW, H: PH, off: 54, stride: geom(PW).stride, protect: true, scanStart: 0, base: null };
  const D = o => decodeBMP(o, PW, PH, {}).data, d0 = D(pb);
  const run = (fx, p, seed = 1, env = penv) => applyStep(pb, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), env);
  const meanDiff = (a, b) => { let t = 0, n = 0; for (let i = 0; i < a.length; i++) { if ((i & 3) === 3) continue; t += Math.abs(a[i] - b[i]); n++; } return t / n; };
  const Y = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  // every new effect: runs, moves, deterministic, zero motion ≈ identity
  for (const fx of ['chromamosh', 'ghostmosh', 'quadmosh', 'fieldmosh']) {
    const a = run(fx, {}), b = run(fx, {});
    ok(eq(a, b) && meanDiff(D(a), d0) > 0.5, fx + ' deterministic and changes the image');
    { const z = meanDiff(D(run(fx, { motion: 0, sat: 100 })), d0); ok(z < 1.5, fx + ' zero motion ≈ source (' + z.toFixed(2) + ')'); }
    for (const flow of ['swirl', 'chaos', 'bloom', 'contour', 'dir', 'zoom', 'spin']) ok(meanDiff(D(run(fx, { flow, cover: 100 })), d0) > 0, fx + ' ' + flow + ' moves');
  }
  // Chroma mosh: luma stays put when Luma moves = 0
  { const o = D(run('chromamosh', { cover: 100, frames: 10, motion: 20, sat: 100 })); let worst = 0, cdiff = 0;
    for (let i = 0; i < o.length; i += 4) { worst = Math.max(worst, Math.abs(Y(o, i) - Y(d0, i))); cdiff += Math.abs(o[i] - d0[i]); }
    ok(worst < 2, 'chroma mosh keeps luma exactly (max ΔY ' + worst.toFixed(1) + ')');
    ok(cdiff / (o.length / 4) > 2, 'chroma mosh moves colour');
    const L = D(run('chromamosh', { cover: 100, frames: 10, motion: 20, sat: 100, luma: 100 })); let ly = 0;
    for (let i = 0; i < L.length; i += 4) ly += Math.abs(Y(L, i) - Y(d0, i));
    ok(ly / (L.length / 4) > 3, 'Luma moves 100 % moves brightness too');
    const g = D(run('chromamosh', { sat: 0 })); let grey = true;
    for (let i = 0; i < g.length; i += 4) if (Math.abs(g[i] - g[i + 1]) > 2 || Math.abs(g[i + 1] - g[i + 2]) > 2) grey = false;
    ok(grey, 'saturation 0 = greyscale');
    // colour from Image B: a flat red partner turns the hue red while luma stays
    const red = new Uint8ClampedArray(PW * PH * 3); for (let i = 0; i < red.length; i += 3) red[i] = 220;
    const o2 = D(run('chromamosh', { colour: 'b', motion: 0, sat: 100 }, 1, { ...penv, partner: red })); let redder = 0, ly2 = 0;
    for (let i = 0; i < o2.length; i += 4) { if (o2[i] > o2[i + 2] && o2[i] > o2[i + 1] - 1) redder++; ly2 = Math.max(ly2, Math.abs(Y(o2, i) - Y(d0, i))); }
    ok(redder > o2.length / 4 * 0.6 && ly2 < 6, 'chroma from Image B paints its colour on A\'s luma (' + redder + ' red px, ΔY ' + ly2.toFixed(1) + ')');
    ok(EFFECTS.chromamosh.usesB({ colour: 'b' }) && !EFFECTS.chromamosh.usesB({ colour: 'self' }), 'chroma mosh reads Image B only when asked'); }
  // Ghost mosh: balance 0 and 100 are one-directional and differ; 50 is between
  { const f = D(run('ghostmosh', { mix: 100, keep: 0, cover: 100 })), b = D(run('ghostmosh', { mix: 0, keep: 0, cover: 100 })), m = D(run('ghostmosh', { mix: 50, keep: 0, cover: 100, frames: 1 }));
    ok(meanDiff(f, b) > 1, 'forward and backward ghosts differ');
    const f1 = D(run('ghostmosh', { mix: 100, keep: 0, cover: 100, frames: 1 })), b1 = D(run('ghostmosh', { mix: 0, keep: 0, cover: 100, frames: 1 })); let avg = 0;
    for (let i = 0; i < m.length; i++) { if ((i & 3) === 3) continue; avg = Math.max(avg, Math.abs(m[i] - (f1[i] + b1[i]) / 2)); }
    ok(avg <= 1, 'one frame at 50 % = average of forward and backward (max err ' + avg + ')');
    ok(meanDiff(D(run('ghostmosh', { keep: 100, cover: 100, frames: 12 })), d0) < meanDiff(D(run('ghostmosh', { keep: 0, cover: 100, frames: 12 })), d0), 'Keep detail holds the source'); }
  // Quadtree: flat image → no splits; Grid darkens the partition lines; size modes differ
  { const flat = encodeBMP(img(PW, PH, () => [90, 140, 200]));
    ok(eq(applyStep(flat, makeStep('quadmosh', { ...defaultParams(EFFECTS.quadmosh), grid: 0 }, 1), penv), flat), 'quadtree on a flat image is unchanged');
    const gq = decodeBMP(applyStep(flat, makeStep('quadmosh', { ...defaultParams(EFFECTS.quadmosh), grid: 100, motion: 0 }, 1), penv), PW, PH, {}).data;
    ok(gq[0] === 0 && gq[2] === 0 && gq[(10 * PW + 10) * 4] === 90 && gq[(10 * PW + 10) * 4 + 2] === 200, 'grid 100 % draws partition lines (black on block edges only)');
    // smooth gradient with one detailed patch, so the partition has big and small blocks
    const mixb = encodeBMP(img(PW, PH, (x, y) => (x > 50 && y > 30 ? [(x * 37) & 255, (y * 53) & 255, (x * y) & 255] : [x * 2, y * 3, 120])));
    const qrun = p => applyStep(mixb, makeStep('quadmosh', { ...defaultParams(EFFECTS.quadmosh), max: 32, ...p }, 1), penv);
    const sizes = ['big', 'same', 'small'].map(size => qrun({ size, cover: 100 }));
    ok(new Set(sizes.map(o => o.join(','))).size === 3, 'block-size motion modes differ');
    ok(!eq(qrun({ detail: 0, cover: 100 }), qrun({ detail: 100, cover: 100 })), 'split detail changes the partition'); }
  // Field mosh: rows of each field only take pixels from rows of the same field; "still" keeps field 2 exact
  { const st = D(run('fieldmosh', { field: 'still', cover: 100 })); let f2 = true, f1 = 0;
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) { const i = (y * PW + x) * 4, same = st[i] === d0[i] && st[i + 1] === d0[i + 1] && st[i + 2] === d0[i + 2];
      if (y & 1) { if (!same) f2 = false; } else if (!same) f1++; }
    ok(f2 && f1 > 0, 'field 2 still: odd lines untouched, even lines moshed');
    const op = D(run('fieldmosh', { cover: 100, frames: 3 })); let fieldOk = true;
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) { const g = op[(y * PW + x) * 4 + 1], src = [...Array(PH).keys()].filter(yy => ((yy * 53) & 255) === g);
      if (src.length && !src.some(yy => (yy & 1) === (y & 1))) fieldOk = false; }
    ok(fieldOk, 'each field only uses its own lines (no cross-field bleed)');
    const L2 = D(run('fieldmosh', { field: 'still', lines: 2, cover: 100 })); let band = true;
    for (let y = 0; y < PH; y++) if ((Math.floor(y / 2) & 1) === 1) for (let x = 0; x < PW; x++) { const i = (y * PW + x) * 4; if (L2[i] !== d0[i] || L2[i + 1] !== d0[i + 1]) band = false; }
    ok(band, 'Lines = 2 alternates in pairs of rows');
    ok(new Set(['opposite', 'still', 'own'].map(field => run('fieldmosh', { field, cover: 100 }).join(','))).size === 3, 'field 2 modes differ'); }
  // Datamosh camera motions: zoom / spin / ripple differ and spin rotated by 90° ≈ zoom
  { const outs = ['zoom', 'spin', 'ripple'].map(flow => run('datamosh', { flow, cover: 100, motion: 12, frames: 4 }));
    ok(new Set(outs.map(o => o.join(','))).size === 3 && outs.every(o => meanDiff(D(o), d0) > 0), 'datamosh camera zoom / spin / ripple move and differ');
    ok(eq(run('datamosh', { flow: 'spin', angle: 270, cover: 100, motion: 12, frames: 4 }), run('datamosh', { flow: 'zoom', cover: 100, motion: 12, frames: 4 })), 'spin rotated 270° = zoom');
    const c = D(run('datamosh', { flow: 'zoom', cover: 100, motion: 30, frames: 4, blk: 8 })), mid = ((PH / 2) * PW + PW / 2) * 4;
    ok(Math.abs(c[mid] - d0[mid]) + Math.abs(c[mid + 1] - d0[mid + 1]) < 60, 'zoom barely moves the centre'); }
  // worst cases at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, base: big };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'chroma max': T('chromamosh', { frames: 32, cover: 100, blk: 8, trail: 90, interp: 'smooth' }), 'ghost max': T('ghostmosh', { frames: 16, cover: 100, blk: 8, keep: 100, interp: 'smooth' }),
    'quadtree max': T('quadmosh', { frames: 32, cover: 100, min: 2, detail: 100, grid: 100 }), 'field max': T('fieldmosh', { frames: 32, cover: 100, blk: 8, field: 'own', interp: 'smooth' }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 4000, k + ' under 4 s (' + ms.toFixed(0) + ' ms)');
  console.log('mosh-3 worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

// --- Combine: two-image effects (3.5.0)
{
  const { fitPartner, partnerOf } = await import('../engine/combine.js');
  const { readImg } = await import('../engine/art.js');
  const CW = 60, CH = 40;
  const A = img(CW, CH, (x, y) => [(x * 4) & 255, (y * 6) & 255, ((x + y) * 3) & 255]);
  const Bimg = img(CW, CH, (x, y) => [255 - ((y * 5) & 255), (x * 7) & 255, 90]);
  const ab = encodeBMP(A), base = { fmt: 'bmp', W: CW, H: CH, off: 54, stride: geom(CW).stride, protect: true, scanStart: 0 };
  const Bp = fitPartner(Bimg, CW, CH, 'stretch'), env2 = { ...base, partner: Bp };
  const rgbA = readImg(ab, base);
  const D = o => readImg(o, base);
  const run = (fx, p, env = env2, seed = 1) => D(applyStep(ab, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), env));
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  const maxD = (x, y) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i])); return m; };
  // fitting
  { let id = true; for (let j = 0; j < CW * CH; j++) for (let q = 0; q < 3; q++) if (Bp[j * 3 + q] !== Bimg.data[j * 4 + q]) id = false; ok(id, 'fit stretch at same size = exact copy'); }
  { const big = img(120, 40, (x, y) => (x >= 40 && x < 80 ? [200, 0, 0] : [0, 0, 200])), cov = fitPartner(big, 40, 40, 'cover');
    ok(cov[(20 * 40 + 20) * 3] === 200 && cov[(20 * 40 + 1) * 3] === 200 && cov[(20 * 40 + 38) * 3] === 200, 'cover crops the centre of a wide image');
    const con = fitPartner(big, 40, 40, 'contain'); ok(con[(1 * 40 + 20) * 3 + 2] === 0 && con[(1 * 40 + 20) * 3] === 0 && con[(20 * 40 + 2) * 3 + 2] > 150, 'contain letterboxes with black bars');
    const til = fitPartner(img(3, 2, (x, y) => [x * 80, y * 100, 7]), 9, 4, 'tile'); ok(til[(3 * 9 + 7) * 3] === 80 && til[(3 * 9 + 7) * 3 + 1] === 100, 'tile repeats at native size'); }
  ok(same(partnerOf(rgbA, { partner: null }, CW, CH).subarray(0, 3), rgbA.subarray((CW - 1) * 3, CW * 3)), 'no Image B → mirrored A fallback');
  // blend
  ok(same(run('blendab', { mode: 'normal', op: 100 }), Bp), 'blend normal 100% = B');
  ok(same(run('blendab', { mode: 'normal', op: 0 }), rgbA), 'blend 0% = A');
  { const o = run('blendab', { mode: 'difference', op: 100 }); ok(o.every((v, i) => v === Math.abs(rgbA[i] - Bp[i])), 'difference = |A − B|'); }
  { const o = run('blendab', { mode: 'xor', op: 100 }); ok(o.every((v, i) => v === (rgbA[i] ^ Bp[i])), 'xor = A ^ B'); }
  { const o = run('blendab', { mode: 'add', op: 100 }); ok(o.every((v, i) => v === ((rgbA[i] + Bp[i]) & 255)), 'add wraps like byte math'); }
  for (const mode of ['multiply', 'screen', 'overlay', 'exclusion', 'sub', 'lighten', 'darken', 'hue', 'color', 'lum']) ok(maxD(run('blendab', { mode }), rgbA) > 0, 'blend ' + mode + ' changes A');
  // data mix
  ok(same(run('datamix', { share: 0 }), rgbA), 'data mix share 0 = A');
  ok(same(run('datamix', { mode: 'interleave', share: 100 }), Bp), 'interleave with 100% share = B');
  { const o = run('datamix', { mode: 'bits', bits: 4, share: 100 }); ok(o.every((v, i) => v === ((rgbA[i] & 0xF0) | (Bp[i] & 0x0F))), 'bits mode = A high nibble | B low nibble'); }
  { const o = run('datamix', { mode: 'interleave', share: 100, shift: 3 }); ok(same(o.subarray(0, 30), Bp.subarray(3, 33)), 'shift B by 3 bytes misaligns the stream'); }
  // channel mix
  { const o = run('chanmix', { r: 'ar', g: 'bg', b: 'ab' }); let k = true; for (let i = 0; i < o.length; i += 3) if (o[i] !== rgbA[i] || o[i + 1] !== Bp[i + 1] || o[i + 2] !== rgbA[i + 2]) k = false; ok(k, 'channel mix R←A.R, G←B.G, B←A.B'); }
  // displace / sort / blocks / wipe / color transfer
  ok(same(run('displaceb', { amt: 0 }), rgbA), 'displace by B with amount 0 = A');
  for (const axis of ['h', 'v', 'both', 'polar']) ok(maxD(run('displaceb', { axis, amt: 30 }), rgbA) > 0, 'displace ' + axis + ' moves pixels');
  { const o = run('sortbyb', { dir: 'h' }); let perm = true; const key = (img, y) => { const a = []; for (let x = 0; x < CW; x++) { const i = (y * CW + x) * 3; a.push(img[i] * 65536 + img[i + 1] * 256 + img[i + 2]); } return a.sort((u, v) => u - v).join(); };
    for (let y = 0; y < CH; y++) if (key(o, y) !== key(rgbA, y)) perm = false; ok(perm && maxD(o, rgbA) > 0, 'sort A into B permutes each row of A'); }
  ok(same(run('blockmix', { pat: 'random', amt: 0 }), rgbA), 'block mix 0% = A');
  ok(same(run('blockmix', { pat: 'random', amt: 100, jit: 0 }), Bp), 'block mix 100% (no jitter) = B');
  { const o = run('blockmix', { pat: 'rows', size: 4 }); ok(same(o.subarray(0, CW * 3), Bp.subarray(0, CW * 3)) && same(o.subarray(4 * CW * 3, 5 * CW * 3), rgbA.subarray(4 * CW * 3, 5 * CW * 3)), 'row interlace alternates B / A bands'); }
  ok(same(run('wipe', { pos: 0, jag: 0, soft: 0 }), rgbA), 'wipe at 0% = A');
  ok(same(run('wipe', { pos: 100, jag: 0, soft: 0 }), Bp), 'wipe at 100% = B');
  { const o = run('wipe', { pos: 50, jag: 0, soft: 0, angle: 0 }); ok(same(o.subarray(0, 3), Bp.subarray(0, 3)) && same(o.subarray((CW - 1) * 3, CW * 3), rgbA.subarray((CW - 1) * 3, CW * 3)), 'wipe at 50%: B on the left, A on the right'); }
  ok(same(run('colortransfer', { mode: 'stats', mix: 0 }), rgbA), 'color transfer mix 0 = A');
  { const o = run('colortransfer', { mode: 'rank' }), bset = new Set(); for (let i = 0; i < Bp.length; i += 3) bset.add(Bp[i] * 65536 + Bp[i + 1] * 256 + Bp[i + 2]);
    let all = true; for (let i = 0; i < o.length; i += 3) if (!bset.has(o[i] * 65536 + o[i + 1] * 256 + o[i + 2])) all = false; ok(all, 'brightness-rank transfer only uses B’s colors'); }
  { const o = run('colortransfer', { mode: 'stats' }), mean = (img, q) => { let t = 0; for (let i = q; i < img.length; i += 3) t += img[i]; return t / (img.length / 3); };
    ok([0, 1, 2].every(q => Math.abs(mean(o, q) - mean(Bp, q)) < 2.5), 'mean/spread transfer matches B’s channel means'); }
  // Partner mosh with Image B
  ok(!same(run('partnermosh', { partner: 'b' }), run('partnermosh', { partner: 'source' }, { ...env2, base: ab })), 'partner mosh uses Image B when chosen');
  ok(same(run('partnermosh', { partner: 'b' }, { ...base, base: ab }), run('partnermosh', { partner: 'source' }, { ...base, base: ab })), 'partner "Image B" without a B falls back to the original');
  ok(EFFECTS.partnermosh.usesB({ partner: 'b' }) && !EFFECTS.partnermosh.usesB({ partner: 'source' }) && EFFECTS.blendab.usesB === true, 'usesB flags');
  // speed @1200x900
  const BW = 1200, BH = 900, bigA = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const bigEnv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, partner: fitPartner(img(800, 800, (x, y) => [x & 255, y & 255, (x * y) & 255]), BW, BH, 'cover') };
  const times = [];
  for (const d of EFFECT_LIST.filter(e => e.group === 'combine')) { const t0 = performance.now(); applyStep(bigA, makeStep(d.id, defaultParams(d), 1), bigEnv); const ms = performance.now() - t0; times.push(d.id + ' ' + ms.toFixed(0)); ok(ms < 1500, d.id + ' under 1.5 s (' + ms.toFixed(0) + ' ms)'); }
  { const t0 = performance.now(); fitPartner(img(3000, 2000, (x, y) => [x & 255, y & 255, 0]), BW, BH, 'cover'); times.push('fit 3000x2000 ' + (performance.now() - t0).toFixed(0)); }
  console.log('combine timings ms @1200x900:', times.join(', '));
}

// --- GIF writer: decode with an independent decoder and compare
{
  const { GifWriter, quantize } = await import('../engine/gif.js');
  function decodeGIF(b) {
    let p = 0; const rd = () => b[p++], r16 = () => { const v = b[p] | (b[p + 1] << 8); p += 2; return v; };
    const sig = String.fromCharCode(...b.slice(0, 6)); p = 6; const w = r16(), h = r16(), packed = rd(); rd(); rd();
    let gct = null; if (packed & 0x80) { const n = 2 << (packed & 7); gct = b.slice(p, p + n * 3); p += n * 3; }
    const frames = []; let loop = null, delay = 0;
    while (p < b.length) {
      const t = rd();
      if (t === 0x3B) break;
      if (t === 0x21) { const label = rd(); if (label === 0xF9) { rd(); rd(); delay = r16(); rd(); rd(); } else if (label === 0xFF) { const n = rd(); const id = String.fromCharCode(...b.slice(p, p + n)); p += n; let sz; while ((sz = rd())) { if (id === 'NETSCAPE2.0') loop = b[p + 1] | (b[p + 2] << 8); p += sz; } } else { let sz; while ((sz = rd())) p += sz; } continue; }
      if (t !== 0x2C) throw new Error('bad block ' + t);
      r16(); r16(); const fw = r16(), fh = r16(), ip = rd(); let ct = gct;
      if (ip & 0x80) { const n = 2 << (ip & 7); ct = b.slice(p, p + n * 3); p += n * 3; }
      const minCode = rd(), data = []; let sz; while ((sz = rd())) { for (let i = 0; i < sz; i++) data.push(b[p + i]); p += sz; }
      // LZW decode
      const clear = 1 << minCode, eoi = clear + 1, out = [];
      let size = minCode + 1, next = eoi + 1, table = [], prev = null, bitPos = 0;
      const reset = () => { table = []; for (let i = 0; i < clear; i++) table[i] = [i]; size = minCode + 1; next = eoi + 1; prev = null; };
      reset();
      for (;;) {
        let code = 0; for (let k = 0; k < size; k++, bitPos++) code |= ((data[bitPos >> 3] >> (bitPos & 7)) & 1) << k;
        if (code === clear) { reset(); continue; }
        if (code === eoi || bitPos > data.length * 8) break;
        let entry;
        if (prev === null) { entry = table[code]; out.push(...entry); prev = code; continue; }
        if (code < next) { entry = table[code]; table[next++] = table[prev].concat(entry[0]); }
        else { entry = table[prev].concat(table[prev][0]); table[next++] = entry; }
        out.push(...entry);
        if (next === (1 << size) && size < 12) size++;
        prev = code;
      }
      const rgba = new Uint8Array(fw * fh * 4);
      for (let j = 0; j < fw * fh; j++) { const q = out[j]; rgba[j * 4] = ct[q * 3]; rgba[j * 4 + 1] = ct[q * 3 + 1]; rgba[j * 4 + 2] = ct[q * 3 + 2]; rgba[j * 4 + 3] = 255; }
      frames.push({ rgba, delay, n: out.length });
    }
    return { sig, w, h, loop, frames };
  }
  const W2 = 97, H2 = 61;
  const f1 = img(W2, H2, (x, y) => [(x * 16) & 0xF0, (y * 32) & 0xE0, ((x + y) & 3) * 80]).data;           // ≤ 256 colors
  const f2 = img(W2, H2, (x, y) => [(x ^ y) & 255, (x * 3) & 255, (y * 5) & 255]).data;                    // full color
  const f3 = new Uint8ClampedArray(W2 * H2 * 4); { const r = mulberry32(7); for (let i = 0; i < f3.length; i++) f3[i] = (i & 3) === 3 ? 255 : (r() * 4 | 0) * 64; }   // noisy: forces LZW table resets
  const g = new GifWriter(W2, H2, { loop: 0 }); g.addFrame(f1, 8); g.addFrame(f2, 12); g.addFrame(f3, 5);
  const bytes = g.finish(), dec = decodeGIF(bytes);
  ok(dec.sig === 'GIF89a' && dec.w === W2 && dec.h === H2 && dec.loop === 0 && dec.frames.length === 3, 'GIF header, size, loop forever, 3 frames');
  ok(dec.frames.every(f => f.n === W2 * H2), 'every frame decodes to exactly w×h indices');
  ok(dec.frames.map(f => f.delay).join() === '8,12,5', 'frame delays kept');
  const exact = (a, b) => { for (let i = 0; i < a.length; i++) if ((i & 3) !== 3 && a[i] !== b[i]) return false; return true; };
  ok(exact(dec.frames[0].rgba, f1), '≤ 256-color frame is lossless');
  ok(exact(dec.frames[2].rgba, f3), 'noisy frame (LZW table resets) is lossless');
  { let t = 0, n = 0; for (let i = 0; i < f2.length; i++) if ((i & 3) !== 3) { t += Math.abs(dec.frames[1].rgba[i] - f2[i]); n++; } ok(t / n < 8, 'full-color frame quantizes closely (mean error ' + (t / n).toFixed(2) + ')'); }
  ok(quantize(f2).n <= 256 && quantize(f1).n <= 256, 'palettes ≤ 256');
  { const t0 = performance.now(), gw = new GifWriter(800, 450); const big = img(800, 450, (x, y) => [(x * 7) & 255, (y * 3) & 255, (x ^ y) & 255]).data; for (let k = 0; k < 4; k++) gw.addFrame(big, 8); gw.finish();
    const ms = (performance.now() - t0) / 4; ok(ms < 1200, 'GIF frame at 800×450 in ' + ms.toFixed(0) + ' ms'); console.log('gif ms/frame @800x450:', ms.toFixed(0)); }
}

// --- Masks (3.3.0): brush strokes + select-by keys, soft compositing
{
  const { emptyMask, maskActive, rasterStrokes, keyMask, buildMask, maskBBox, sanitizeMask, cloneMask } = await import('../engine/mask.js');
  const { readImg } = await import('../engine/art.js');
  const MW = 120, MH = 80;
  // test image: left half red (200,30,30), right half gradient gray; a bright white square at (80..100, 20..40)
  const mimg = img(MW, MH, (x, y) => (x >= 80 && x < 100 && y >= 20 && y < 40) ? [255, 255, 255] : x < 60 ? [200, 30, 30] : [x, x, x]);
  const mb = encodeBMP(mimg), menv = { fmt: 'bmp', W: MW, H: MH, off: 54, stride: geom(MW).stride, protect: true, scanStart: 0 };
  const D = o => decodeBMP(o, MW, MH, {}).data, d0 = D(mb);
  ok(!maskActive(null) && !maskActive(emptyMask()), 'empty mask inactive');
  // brush: one hard dab, radius 10px at (30,40) → area ≈ π·10²
  const dab = { m: 'paint', r: 10 / MW, h: 1, pts: [30 / MW, 40 / MH] };
  { const M = rasterStrokes([dab], MW, MH); let area = 0; for (const v of M) area += v; ok(Math.abs(area - Math.PI * 100) < 12, 'hard dab area ≈ πr² (' + area.toFixed(1) + ')');
    ok(M[40 * MW + 30] === 1 && M[40 * MW + 45] === 0, 'dab inside 1, outside 0');
    const E = rasterStrokes([dab, { m: 'erase', r: 5 / MW, h: 1, pts: [30 / MW, 40 / MH] }], MW, MH); ok(E[40 * MW + 30] === 0 && E[40 * MW + 38] === 1, 'erase cuts a hole'); }
  // a stroke covers its whole path
  { const M = rasterStrokes([{ m: 'paint', r: 3 / MW, h: 1, pts: [10 / MW, 10 / MH, 110 / MW, 10 / MH] }], MW, MH); let all = true; for (let x = 10; x <= 110; x++) if (M[10 * MW + x] < 0.99) all = false; ok(all, 'stroke covers its segment without gaps'); }
  const rgb = readImg(mb, menv), K = (key) => keyMask({ ...emptyMask().key, ...key }, rgb, MW, MH), at = (M, x, y) => M[y * MW + x];
  { const M = K({ mode: 'color', rgb: [200, 30, 30], tol: 5, soft: 2 }); ok(at(M, 10, 10) > 0.99 && at(M, 70, 10) < 0.01, 'color key picks the red half only'); }
  { const M = K({ mode: 'luma', lo: 95, hi: 100, soft: 2 }); ok(at(M, 90, 30) > 0.99 && at(M, 70, 10) < 0.01 && at(M, 10, 10) < 0.01, 'brightness key picks the white square'); }
  { const M = K({ mode: 'hue', hue: 0, hw: 20, soft: 5, smin: 30 }); ok(at(M, 10, 10) > 0.99 && at(M, 90, 30) < 0.01 && at(M, 70, 10) < 0.01, 'hue key: red yes, white/gray no (gray has no hue)'); }
  { const M = K({ mode: 'sat', lo: 50, hi: 100, soft: 2 }); ok(at(M, 10, 10) > 0.99 && at(M, 70, 10) < 0.01, 'saturation key picks saturated red'); }
  { const M = K({ mode: 'edges', thr: 20, soft: 4 }); ok(at(M, 80, 30) > 0.5 && at(M, 90, 30) < 0.01 && at(M, 10, 10) < 0.01, 'edge key fires on the square border only'); }
  // invert, feather, combine
  { const m = { ...emptyMask(), strokes: [dab] }, A = buildMask(m, mb, menv), I = buildMask({ ...m, inv: true }, mb, menv);
    ok(Math.abs(A[40 * MW + 30] + I[40 * MW + 30] - 1) < 1e-6 && I[5 * MW + 5] === 1, 'invert flips the mask');
    const F = buildMask({ ...m, feather: 4 }, mb, menv); let soft = 0; for (const v of F) if (v > 0.05 && v < 0.95) soft++; ok(soft > 60, 'feather makes a soft rim (' + soft + ' px)');
    const key = { ...emptyMask().key, mode: 'color', rgb: [200, 30, 30], tol: 5, soft: 2 };
    const AND = buildMask({ ...m, key, comb: 'and' }, mb, menv), OR = buildMask({ ...m, key, comb: 'or' }, mb, menv);
    ok(AND[40 * MW + 30] === 1 && AND[40 * MW + 70] === 0 && AND[5 * MW + 5] === 0, 'brush × color = both');
    ok(OR[5 * MW + 5] > 0.99 && OR[40 * MW + 30] === 1 && OR[40 * MW + 70] < 0.01, 'brush + color = either'); }
  // compositing: hard mask exact, soft mask blends, rect intersects
  const stepWith = (fx, p, mask, sel = null) => applyStep(mb, { ...makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 5, sel), mask }, menv);
  { const mask = { ...emptyMask(), strokes: [dab] }, M = buildMask(mask, mb, menv), o = D(stepWith('invert', {}, mask));
    let exact = true; for (let j = 0; j < MW * MH; j++) { const i = j * 4, want = M[j] >= 1 ? 255 - d0[i] : M[j] <= 0 ? d0[i] : null; if (want !== null && o[i] !== want) exact = false; }
    ok(exact, 'hard brush mask: inverted inside, untouched outside');
    const soft = { ...emptyMask(), strokes: [{ ...dab, h: 0 }] }, Ms = buildMask(soft, mb, menv), os = D(stepWith('invert', {}, soft));
    let blendOk = true, partial = 0; for (let j = 0; j < MW * MH; j++) { const m = Ms[j]; if (m > 0.1 && m < 0.9) { partial++; const i = j * 4, want = d0[i] + (255 - 2 * d0[i]) * m; if (Math.abs(os[i] - want) > 1.01) blendOk = false; } }
    ok(partial > 50 && blendOk, 'soft mask blends by its weight (' + partial + ' partial px)');
    const big = { ...emptyMask(), strokes: [{ m: 'paint', r: 0.6, h: 1, pts: [0.5, 0.5] }] }, sel = { x0: 0, y0: 0, x1: 0.25, y1: 1 }, oi = D(stepWith('invert', {}, big, sel));
    ok(oi[(40 * MW + 10) * 4] === 255 - d0[(40 * MW + 10) * 4] && oi[(40 * MW + 60) * 4] === d0[(40 * MW + 60) * 4], 'mask ∩ rectangle'); }
  // color-keyed effect only touches the keyed pixels
  { const mask = { ...emptyMask(), key: { ...emptyMask().key, mode: 'color', rgb: [200, 30, 30], tol: 5, soft: 2 } }, o = D(stepWith('huerotate', { deg: 120 }, mask));
    ok(o[(10 * MW + 10) * 4] !== d0[(10 * MW + 10) * 4] && o[(10 * MW + 70) * 4] === d0[(10 * MW + 70) * 4] && o[(30 * MW + 90) * 4] === d0[(30 * MW + 90) * 4], 'hue rotate keyed to red leaves gray/white alone'); }
  // length-changing effect: confined to the mask's row band
  { const mask = { ...emptyMask(), strokes: [{ m: 'paint', r: 4 / MW, h: 1, pts: [60 / MW, 10 / MH] }] }, o = stepWith('echo', { inten: 50 }, mask);
    const below = 54 + (MH - 15) * geom(MW).stride; ok(o.length > mb.length && eq(o.subarray(0, below), mb.subarray(0, below)), 'echo with a brush mask stays in its row band'); }
  ok(eq(stepWith('invert', {}, { ...emptyMask(), strokes: [{ m: 'erase', r: 0.5, h: 1, pts: [0.5, 0.5] }] }), mb), 'an all-erased mask leaves the image untouched');
  // JPEG: brush rows slice the scan; color keys are ignored (bytes aren't pixels)
  { const app0 = [0xFF, 0xE0, 0x00, 0x10, ...new Array(14).fill(0)], sos = [0xFF, 0xDA, 0x00, 0x0C, ...new Array(10).fill(1)], scan = Array.from({ length: 400 }, (_, i) => (i * 7) & 0x7F);
    const j = Uint8Array.from([0xFF, 0xD8, ...app0, ...sos, ...scan, 0xFF, 0xD9]), st0 = 2 + app0.length + sos.length, jenv = { fmt: 'jpeg', W: 100, H: 100, off: 0, stride: 300, protect: true, scanStart: st0 };
    const run = mask => applyStep(j, { ...makeStep('invert', {}, 1), mask }, jenv);
    const top = run({ ...emptyMask(), strokes: [{ m: 'paint', r: 0.05, h: 1, pts: [0.5, 0.1] }] });
    let lo = Infinity, hi = -1; for (let i = 0; i < j.length; i++) if (top[i] !== j[i]) { lo = Math.min(lo, i); hi = i; }
    ok(lo >= st0 && hi < st0 + 400 * 0.2, 'jpeg: brush near the top edits only the start of the scan');
    ok(eq(run({ ...emptyMask(), key: { ...emptyMask().key, mode: 'color' } }), run(null)), 'jpeg: a color key alone does not restrict'); }
  // recipes carry masks; sanitize rejects junk
  { const mask = { ...emptyMask(), strokes: [dab], key: { ...emptyMask().key, mode: 'luma', lo: 40 }, inv: true, feather: 3 };
    const steps = [{ ...makeStep('invert', {}, 3), mask }, makeStep('noise', { amt: 4 }, 4)];
    const back = parseRecipe(serializeRecipe({ fmt: 'bmp', steps }));
    ok(back.steps[0].mask && back.steps[0].mask.strokes.length === 1 && back.steps[1].mask === null, 'recipe round-trips the mask');
    ok(eq(runSteps(mb, back.steps, menv), runSteps(mb, steps, menv)), 'recipe with mask reproduces the image');
    ok(sanitizeMask({ strokes: 'x', key: { mode: 'evil' } }) === null && sanitizeMask(null) === null, 'junk masks rejected');
    const odd = sanitizeMask({ strokes: [{ m: 'paint', r: 9, h: -1, pts: [0.1, 0.2, 0.3] }] });
    ok(odd && odd.strokes[0].pts.length === 2 && odd.strokes[0].r === 1 && odd.strokes[0].h === 0, 'sanitize clamps values and drops a dangling coordinate');
    const c2 = cloneMask(mask); c2.strokes[0].pts[0] = 9; ok(mask.strokes[0].pts[0] !== 9, 'cloneMask is deep'); }
  // speed: 1200x900 with 60 strokes, edge key, feather 20
  { const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
    const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0 };
    const strokes = Array.from({ length: 60 }, (_, k) => ({ m: k % 5 ? 'paint' : 'erase', r: 0.03, h: 0.5, pts: Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.5 + 0.4 * Math.sin(k + i * 0.1) : (i / 40 + k / 60) % 1)) }));
    const t0 = performance.now(); buildMask({ ...emptyMask(), strokes, key: { ...emptyMask().key, mode: 'edges' }, feather: 20 }, big, benv); const ms = performance.now() - t0;
    ok(ms < 1500, 'mask build at 1200x900 (60 strokes, edges, feather) ' + ms.toFixed(0) + ' ms'); console.log('mask build ms:', ms.toFixed(0)); }
}

// --- UI fit: in a snicker-kit palette column a slider's label + widest readout must fit (~15 chars)
for (const d of EFFECT_LIST.filter(e => e.group)) for (const q of d.params) {
  if (q.t !== 'range') continue;
  const w = Math.max(...[q.min, q.max, q.def].map(v => String(q.fmt ? q.fmt(v) : v).length));
  ok(q.label.length + w <= 15, d.id + ' "' + q.label + '" fits a kit column (' + (q.label.length + w) + ' chars)');
}

// ---------- animation tracks ----------
{
  const env = { fmt: 'bmp', W, H, off: BMP_HEADER, stride: geom(W).stride, protect: true, scanStart: 0 };
  const steps = [makeStep('datamosh', defaultParams(EFFECTS.datamosh), 11), makeStep('noise', defaultParams(EFFECTS.noise), 22), makeStep('huerotate', defaultParams(EFFECTS.huerotate), 33)];
  const qF = EFFECTS.datamosh.params.find(q => q.k === 'frames');
  const tr = { step: 0, fx: 'datamosh', param: 'frames', from: 1, to: 6, ease: 'linear', start: 0, end: 5 };
  ok([0, 1, 2, 3, 4, 5].map(i => trackValue(tr, qF, i)).join() === '1,2,3,4,5,6', 'linear frames 1..6');
  const late = { ...tr, start: 4, end: 9 };
  ok(trackValue(late, qF, 0) === 1 && trackValue(late, qF, 4) === 1 && trackValue(late, qF, 9) === 6 && trackValue(late, qF, 12) === 6, 'holds before start and after end');
  ok(trackT({ start: 3, end: 3 }, 2) === 0 && trackT({ start: 3, end: 3 }, 3) === 1, 'zero-length track jumps at its frame');
  ok(Math.abs(ease(0.5, 'smooth') - 0.5) < 1e-9 && ease(0.5, 'in') === 0.25 && ease(0.5, 'out') === 0.75 && ease(0, 'out') === 0 && ease(1, 'in') === 1, 'easing curves');
  const qOut = { ...qF, min: 1, max: 32 };
  ok(trackValue({ ...tr, from: 1, to: 999 }, qOut, 5) === 32, 'clamped to the param range');
  // two tracks on different steps + a second setting of the same step
  const hueQ = EFFECTS.huerotate.params.find(q => q.t === 'range');
  const tracks = [tr, { step: 2, fx: 'huerotate', param: hueQ.k, from: hueQ.min, to: hueQ.max, ease: 'linear', start: 0, end: 5 },
    { step: 0, fx: 'datamosh', param: 'motion', from: 0, to: 50, ease: 'linear', start: 0, end: 5 },
    { step: 1, fx: 'noise', param: SEED, start: 2, end: 4 }];
  const f0 = frameSteps(steps, tracks, 0, EFFECTS), f5 = frameSteps(steps, tracks, 5, EFFECTS);
  ok(f0[0].p.frames === 1 && f5[0].p.frames === 6 && f0[0].p.motion === 0 && f5[0].p.motion === 50, 'two settings of one step animate together');
  ok(f0[2].p[hueQ.k] === hueQ.min && f5[2].p[hueQ.k] === hueQ.max, 'a second step animates at the same time');
  ok(steps[0].p.frames === defaultParams(EFFECTS.datamosh).frames && steps[0].p.motion === defaultParams(EFFECTS.datamosh).motion, 'frameSteps does not mutate the stack');
  const seeds = [0, 1, 2, 3, 4, 5, 6].map(i => frameSteps(steps, tracks, i, EFFECTS)[1].seed);
  ok(seeds[0] === 22 && seeds[1] === 22 && seeds[2] === 22, 'seed track keeps the original seed up to its start');
  ok(new Set(seeds.slice(2, 5)).size === 3 && seeds[5] === seeds[4] && seeds[6] === seeds[4], 'seed rerolls inside its range, holds after');
  ok(frameSteps(steps, [{ ...tr, fx: 'hue' }], 3, EFFECTS)[0] === steps[0], 'stale track (fx mismatch) is ignored');
  const b0 = runSteps(bmp, f0, env), b5 = runSteps(bmp, f5, env), b0b = runSteps(bmp, frameSteps(steps, tracks, 0, EFFECTS), env);
  ok(!eq(b0, b5) && eq(b0, b0b), 'frames differ and are deterministic');
  ok(sequence(4, 10, 'once').join() === '0,1,2,3' && sequence(4, 10, 'pingpong').join() === '0,1,2,3,2,1' && sequence(3, 2, 'hold').join() === '0,1,2,2,2', 'sequence modes');
}


// --- Glitch batch 4 (3.9.0): path scramble, raw misread, spectrum, wavelet, NTSC
{
  const { readImg } = await import('../engine/art.js');
  const readImgOf = (b, W = 64, H = 40) => readImg(b, { W, H, off: 54, stride: geom(W).stride });
  const GW = 64, GH = 40, gimg = img(GW, GH, (x, y) => [(x * 37 + y * 3) & 255, (y * 53 + x) & 255, ((x * 7) ^ (y * 11)) & 255]);
  const gb = encodeBMP(gimg), genv = { fmt: 'bmp', W: GW, H: GH, off: 54, stride: geom(GW).stride, protect: true, scanStart: 0, base: null };
  const D = o => decodeBMP(o, GW, GH, {}).data, d0 = D(gb);
  const run = (fx, p, seed = 1, env = genv, b = gb) => applyStep(b, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), env);
  const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) if ((i & 3) !== 3) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  const colours = d => { const a = []; for (let i = 0; i < d.length; i += 4) a.push((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]); return a.sort((x, y) => x - y).join(); };
  for (const fx of ['pathscramble', 'rawmisread', 'fftglitch', 'wavelet', 'ntsc']) {
    ok(EFFECTS[fx] && EFFECTS[fx].kind === 'pixel', fx + ' registered');
    ok(eq(run(fx, {}), run(fx, {})) && maxDiff(D(run(fx, {})), d0) > 0, fx + ' deterministic and changes the image');
  }
  // paths are permutations; Hilbert steps are always to a 4-neighbour
  for (const k of ['hilbert', 'morton', 'spiral', 'zigzag', 'snake']) for (const [w, h] of [[37, 23], [16, 16], [1, 9], [9, 1]]) {
    const o = pathOrder(k, w, h), seen = new Uint8Array(w * h); let okp = o.length === w * h;
    for (const v of o) { if (v < 0 || v >= w * h || seen[v]) okp = false; seen[v] = 1; }
    ok(okp, k + ' path is a permutation of ' + w + '×' + h);
  }
  { const o = pathOrder('hilbert', 32, 32); let adj = true; for (let i = 1; i < o.length; i++) { const a = o[i - 1], b = o[i]; if (Math.abs(a % 32 - b % 32) + Math.abs(((a / 32) | 0) - ((b / 32) | 0)) !== 1) adj = false; } ok(adj, 'Hilbert steps are 4-neighbours'); }
  { const o = pathOrder('spiral', 5, 4); ok(o[0] === 0 && o[4] === 4 && o[5] === 9, 'spiral goes round the edge first'); }
  for (const op of ['shift', 'reverse', 'sort', 'swap']) ok(colours(D(run('pathscramble', { op, runs: 20, len: 10 }))) === colours(d0), 'path ' + op + ' only moves pixels');
  for (const path of ['hilbert', 'morton', 'spiral', 'zigzag', 'snake']) ok(maxDiff(D(run('pathscramble', { path, runs: 20, len: 10 })), d0) > 0, 'path scramble on ' + path);
  // raw misread: RGB linear = identity; layouts and widths read the predicted pixel
  ok(eq(run('rawmisread', { format: 'rgb', layout: 'linear', dw: 0, offset: 0 }), gb), 'RGB, linear, +0, offset 0 is the untouched image');
  { const o = D(run('rawmisread', { format: 'rgb', dw: 1 })), x = 5, y = 3, k = y * (GW + 1) + x, sx = k % GW, sy = (k / GW) | 0;
    ok(o[(y * GW + x) * 4] === d0[(sy * GW + sx) * 4] && o[(y * GW + x) * 4 + 2] === d0[(sy * GW + sx) * 4 + 2], 'row width +1 reads one pixel further per row'); }
  { const o = D(run('rawmisread', { format: 'rgb', layout: 'tiled' })), x = 3, y = 2, k = y * 8 + x;
    ok(o[(y * GW + x) * 4 + 1] === d0[(((k / GW) | 0) * GW + (k % GW)) * 4 + 1], '8×8 tiles: pixel (3,2) is stored at 2·8+3'); }
  { const o = D(run('rawmisread', { format: 'gray' })); let g = true; for (let i = 0; i < o.length; i += 4) if (o[i] !== o[i + 1] || o[i + 1] !== o[i + 2]) g = false; ok(g, 'grey 8-bit is grey'); }
  { const o = D(run('rawmisread', { format: 'rgb', offset: 1 })); ok(o[0] === d0[1] && o[1] === d0[2] && o[2] === d0[4], 'byte offset 1 rotates the channels'); }
  { const blk = img(GW, GH, () => [255, 255, 255]), o = decodeBMP(run('rawmisread', { format: 'rgb565' }, 1, genv, encodeBMP(blk)), GW, GH, {}).data;
    ok(o[0] === 255 && o[1] === 255 && o[2] === 255, 'RGB565 of 0xFFFF is white'); }
  // FFT / spectrum
  { const P = 64, Q = 32, re = new Float64Array(P * Q).map((_, i) => Math.sin(i * 0.37) * 50 + (i % 7)), im = new Float64Array(P * Q), k0 = re.slice();
    fft2(re, im, P, Q, false); ok(Math.abs(re[0] - k0.reduce((a, b) => a + b, 0)) < 1e-6, 'FFT DC = sum'); fft2(re, im, P, Q, true);
    let e = 0; for (let i = 0; i < re.length; i++) e = Math.max(e, Math.abs(re[i] - k0[i]), Math.abs(im[i])); ok(e < 1e-9, 'FFT round trip exact (' + e.toExponential(1) + ')'); }
  for (const mode of ['phase', 'shift', 'quant']) ok(maxDiff(D(run('fftglitch', { mode, amt: 0 })), d0) <= 1, 'spectrum ' + mode + ' at 0 % = source');
  { const o = D(run('fftglitch', { mode: 'phase', amt: 60 })); let m0 = 0, m1 = 0; for (let i = 0; i < o.length; i++) if ((i & 3) !== 3) { m0 += d0[i]; m1 += o[i]; }
    ok(Math.abs(m0 - m1) / (o.length * 0.75) < 3 && maxDiff(o, d0) > 30, 'phase scramble keeps mean brightness (Hermitian, real result)'); }
  { const same = readImgOf(gb); ok(maxDiff(D(run('fftglitch', { mode: 'phaseb', amt: 100 }, 1, { ...genv, partner: same })), d0) <= 1, 'phase from Image B = A when B is A');
    const B2 = img(GW, GH, (x, y) => (Math.hypot(x - 32, y - 20) < 12 ? [255, 255, 255] : [0, 0, 0])), bp = readImgOf(encodeBMP(B2));
    ok(maxDiff(D(run('fftglitch', { mode: 'phaseb', amt: 100 }, 1, { ...genv, partner: bp })), d0) > 40, 'phase from a different B changes A');
    ok(EFFECTS.fftglitch.usesB({ mode: 'phaseb' }) && !EFFECTS.fftglitch.usesB({ mode: 'phase' }), 'spectrum reads B only in phase-from-B'); }
  ok(maxDiff(D(run('fftglitch', { mode: 'notch', band: 40, amt: 60 })), d0) > 10, 'notch changes the image');
  // wavelet
  for (const kind of ['haar', '53']) for (const lv of [1, 3, 5]) {
    const P = 64, Q = 32, a = new Float64Array(P * Q).map((_, i) => ((i * 2654435761) >>> 0) % 256), k0 = a.slice();
    dwt2(a, P, Q, lv, kind, false); dwt2(a, P, Q, lv, kind, true); let e = 0; for (let i = 0; i < a.length; i++) e = Math.max(e, Math.abs(a[i] - k0[i]));
    ok(e < 1e-9, kind + ' ' + lv + '-level round trip exact');
  }
  for (const mode of ['quant', 'drop', 'shift', 'swap', 'noise']) for (const wave of ['haar', '53']) ok(eq(run('wavelet', { mode, wave, amt: 0 }), gb), 'wavelet ' + mode + ' ' + wave + ' at 0 % = source');
  { const o = D(run('wavelet', { mode: 'drop', amt: 100, levels: 3, wave: 'haar' })); let flat = true;
    for (let by = 0; by < 4; by++) for (let bx = 0; bx < 7; bx++) { const a = ((by * 8) * GW + bx * 8) * 4; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const i = ((by * 8 + y) * GW + bx * 8 + x) * 4; if (Math.abs(o[i] - o[a]) > 1) flat = false; } }
    ok(flat, 'Haar, all details dropped → flat 8×8 blocks (3 levels)'); }
  ok(maxDiff(D(run('wavelet', { mode: 'swap', amt: 100 })), d0) > 10 && maxDiff(D(run('wavelet', { mode: 'noise', amt: 60 })), d0) > 10, 'swap and bit errors change the image');
  // NTSC
  { const grey = encodeBMP(img(GW, GH, () => [120, 120, 120])), o = decodeBMP(run('ntsc', { noise: 0, ghost: 0, res: 64 }, 1, genv, grey), GW, GH, {}).data;
    ok(maxDiff(o, decodeBMP(grey, GW, GH, {}).data) <= 2, 'flat grey survives NTSC'); }
  { const col = encodeBMP(img(GW, GH, () => [200, 80, 60])), o = decodeBMP(run('ntsc', { noise: 0, ghost: 0, res: 64, sat: 100 }, 1, genv, col), GW, GH, {}).data, i = (20 * GW + 32) * 4;
    ok(Math.abs(o[i] - 200) < 12 && Math.abs(o[i + 1] - 80) < 12 && Math.abs(o[i + 2] - 60) < 12, 'flat colour survives NTSC (' + [o[i], o[i + 1], o[i + 2]] + ')');
    const h = decodeBMP(run('ntsc', { noise: 0, ghost: 0, res: 64, sat: 100, hue: 180 }, 1, genv, col), GW, GH, {}).data;
    ok(h[i] < h[i + 2], 'hue error 180° inverts the colour'); }
  { // stripes at the subcarrier frequency: notch decoder → rainbow cross-colour; comb cancels it (rows identical)
    const st = encodeBMP(img(GW, GH, x => { const v = 128 + 120 * Math.cos(x * Math.PI / 2 * 1.04); return [v, v, v]; }));
    const spread = f => { const o = decodeBMP(run('ntsc', { filter: f, noise: 0, ghost: 0, res: GW, sat: 100 }, 1, genv, st), GW, GH, {}).data; let m = 0; for (let y = 4; y < GH - 4; y++) for (let x = 8; x < GW - 8; x++) { const i = (y * GW + x) * 4; m = Math.max(m, Math.max(o[i], o[i + 1], o[i + 2]) - Math.min(o[i], o[i + 1], o[i + 2])); } return m; };
    const sn = spread('notch'), sc = spread('comb'); ok(sn > 100 && sc < 12, 'cross-colour: notch ' + sn + ', comb ' + sc); }
  // worst cases at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, base: big, partner: readImgOf(big, BW, BH) };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'path sort': T('pathscramble', { op: 'sort', runs: 80, len: 50 }), 'raw swizzle': T('rawmisread', { layout: 'swizzle', format: 'yuyv' }), 'spectrum phase-B': T('fftglitch', { mode: 'phaseb', amt: 100 }),
    'wavelet shift 7': T('wavelet', { levels: 7, wave: '53', amt: 100 }), 'ntsc 1600': T('ntsc', { res: 1600, filter: 'comb', noise: 100, ghost: 100, cbw: 40 }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 4000, k + ' under 4 s (' + ms.toFixed(0) + ' ms)');
  console.log('glitch-4 worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

const mirIdx = (v, n) => { const per = 2 * n - 2; let k = Math.round(v) % per; if (k < 0) k += per; return k < n ? k : per - k; };
// --- Physical groups (3.10.0): Sensor, Analog, Feedback
{
  const { readImg } = await import('../engine/art.js');
  const PW = 80, PH = 56, pimg = img(PW, PH, (x, y) => [(x * 29 + y * 5) & 255, (y * 41 + x * 3) & 255, ((x * 9) ^ (y * 13)) & 255]);
  const pb = encodeBMP(pimg), penv = { fmt: 'bmp', W: PW, H: PH, off: 54, stride: geom(PW).stride, protect: true, scanStart: 0, base: null };
  const D = o => decodeBMP(o, PW, PH, {}).data, d0 = D(pb);
  const run = (fx, p, seed = 1, b = pb) => applyStep(b, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), penv);
  const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) if ((i & 3) !== 3) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  const ids = { sensor: ['rollshutter', 'ccdsmear', 'sensornoise', 'lensca'], analog: ['filmdamage', 'lightleak', 'photocopy', 'riso', 'fax'], feedback: ['vfeedback', 'droste'] };
  for (const [g, list] of Object.entries(ids)) {
    ok(GROUPS.some(x => x[0] === g), 'group ' + g + ' registered');
    for (const fx of list) {
      ok(EFFECTS[fx] && EFFECTS[fx].group === g && EFFECTS[fx].kind === 'pixel', fx + ' in ' + g);
      const a = run(fx, {}), b = run(fx, {});
      ok(eq(a, b) && a.length === pb.length, fx + ' deterministic, length kept');
    }
  }
  // neutral settings are exact no-ops
  const neutral = { rollshutter: { skew: 0, wobble: 0, stretch: 0, flash: 0 }, sensornoise: { iso: 0, chroma: 0, banding: 0, hot: 0, dead: 0 }, lensca: { lateral: 0, fringe: 0, distort: 0, vignette: 0 },
    filmdamage: { scratch: 0, dust: 0, hair: 0, grain: 0, burn: 0, fade: 0 }, lightleak: { amount: 0 }, vfeedback: { zoom: 100, rot: 0, sx: 0, sy: 0, hue: 0 } };
  for (const [fx, p] of Object.entries(neutral)) ok(maxDiff(D(run(fx, p)), d0) <= 1, fx + ' neutral settings = source');
  ok(maxDiff(D(run('vfeedback', { mix: 0, rot: 20 })), d0) === 0, 'feedback 0 % = source');
  for (const fx of Object.values(ids).flat()) ok(maxDiff(D(run(fx, fx === 'ccdsmear' ? { thresh: 120 } : fx === 'droste' ? {} : {})), d0) > 0, fx + ' changes the image');
  // rolling shutter: skew moves rows by skew·(t − ½)
  { const o = D(run('rollshutter', { skew: 40, wobble: 0, stretch: 0, flash: 0 })), y = PH - 1, x = 10, sx = x - 20;
    ok(maxDiff(o.subarray((y * PW + x) * 4, (y * PW + x) * 4 + 3), d0.subarray((y * PW + mirIdx(sx, PW)) * 4, (y * PW + mirIdx(sx, PW)) * 4 + 3)) <= 1, 'bottom row shifted by skew/2'); }
  // CCD smear: a single highlight streaks its own column (or row)
  { const dark = encodeBMP(img(PW, PH, (x, y) => (x === 30 && y === 20 ? [255, 255, 255] : [20, 20, 20]))), o = D(run('ccdsmear', { bloom: 0, smear: 100 }, 1, dark));
    ok(o[(50 * PW + 30) * 4] > 35 && o[(50 * PW + 31) * 4] < 25 && o[(5 * PW + 30) * 4] > 35, 'vertical smear: whole column, not its neighbour (' + o[(50 * PW + 30) * 4] + ')');
    const oh = D(run('ccdsmear', { bloom: 0, smear: 100, dir: 'h' }, 1, dark)); ok(oh[(20 * PW + 70) * 4] > 35 && oh[(21 * PW + 70) * 4] < 25, 'horizontal smear: whole row');
    ok(maxDiff(D(run('ccdsmear', {}, 1, encodeBMP(img(PW, PH, () => [60, 60, 60])))), decodeBMP(encodeBMP(img(PW, PH, () => [60, 60, 60])), PW, PH, {}).data) === 0, 'no highlights → no smear');
    const mg = D(run('ccdsmear', { bloom: 0, smear: 100, tint: 'magenta' }, 1, dark)); ok(mg[(50 * PW + 30) * 4 + 1] < mg[(50 * PW + 30) * 4 + 2], 'magenta smear is magenta'); }
  { const o = D(run('sensornoise', { iso: 0, chroma: 0, banding: 0, hot: 0, dead: 200 }, 3)); let black = 0; for (let i = 0; i < o.length; i += 4) if (!o[i] && !o[i + 1] && !o[i + 2]) black++; ok(black >= 150, 'dead pixels are black (' + black + ')'); }
  { const o = D(run('lensca', { lateral: 100, fringe: 0, distort: 0, vignette: 0 })), c = ((PH >> 1) * PW + (PW >> 1)) * 4;
    ok(Math.abs(o[c + 1] - d0[c + 1]) <= 2 && maxDiff(o, d0) > 3, 'colour split leaves the centre, moves the corners');
    const v = D(run('lensca', { lateral: 0, fringe: 0, distort: 0, vignette: 100 })); ok(v[0] < d0[0] || d0[0] === 0, 'vignette darkens corners'); }
  { const o = D(run('lightleak', { amount: 100, count: 3 })); let lighter = true; for (let i = 0; i < o.length; i++) if ((i & 3) !== 3 && o[i] < d0[i]) lighter = false; ok(lighter && maxDiff(o, d0) > 20, 'light leak only lightens'); }
  { const o = D(run('photocopy', { gens: 3 })); let grey = true; for (let i = 0; i < o.length; i += 4) if (Math.abs(o[i] - o[i + 2]) > 30 || o[i] < o[i + 2] - 4) grey = false; ok(grey, 'black toner on paper: colours on the ink–paper line'); }
  { const white = encodeBMP(img(PW, PH, () => [255, 255, 255])), o = D(run('riso', { grain: 0, misreg: 0, paper: 'white' }, 1, white));
    ok(o[100 * 4] === 0xfb && o[100 * 4 + 1] === 0xfb && o[100 * 4 + 2] === 0xf8, 'riso on white: bare paper');
    const blk = encodeBMP(img(PW, PH, () => [0, 0, 0])), k = D(run('riso', { grain: 0, misreg: 0, inks: 'mono', density: 100 }, 1, blk)); ok(k[100 * 4] < 40, 'riso black ink on black: dark'); }
  { const o = D(run('fax', { errors: 60 })); const cols = new Set(); for (let i = 0; i < o.length; i += 4) cols.add(o[i] + ',' + o[i + 1] + ',' + o[i + 2]); ok(cols.size === 2, 'fax is two colours (' + cols.size + ')');
    ok(!eq(run('fax', { errors: 0 }), run('fax', { errors: 100 })), 'line errors change the fax'); }
  // feedback: a zooming loop leaves the centre as the source and pulls it outward
  { const sm = encodeBMP(img(PW, PH, (x, y) => [x * 3, y * 4, 128])), ds = decodeBMP(sm, PW, PH, {}).data, o = D(run('vfeedback', { zoom: 120, rot: 0, iter: 10, mix: 100, blend: 'mix', edge: 'black' }, 1, sm)), c = ((PH >> 1) * PW + (PW >> 1)) * 4;
    ok(Math.abs(o[c] - ds[c]) <= 3 && Math.abs(o[4] - ds[4]) > 20, 'zoom loop: centre stays, edges pulled from the middle'); }
  { const sm = encodeBMP(img(PW, PH, () => [200, 60, 40])), h = decodeBMP(run('vfeedback', { zoom: 100, rot: 0, iter: 1, mix: 100, hue: 120 }, 1, sm), PW, PH, {}).data, i = (20 * PW + 20) * 4;
    ok(h[i + 1] > h[i] && Math.abs((0.2126 * h[i] + 0.7152 * h[i + 1] + 0.0722 * h[i + 2]) - (0.2126 * 200 + 0.7152 * 60 + 0.0722 * 40)) < 12, 'hue / pass rotates red toward green, keeps luminance'); }
  // Droste frame: outside the inner copy is the source; the centre holds a scaled copy
  { const o = D(run('droste', { scale: 50, levels: 6, turn: 0, cx: 50, cy: 50 })); ok(maxDiff(o.subarray(0, 4 * 3), d0.subarray(0, 4 * 3)) === 0, 'Droste corner = source');
    ok(maxDiff(o, d0) > 20, 'Droste nests a copy'); }
  // Droste spiral is seamless: on an angle-only source the twisted map has no jumps (it would along one ray with the wrong α)
  { const ang = encodeBMP(img(PW, PH, (x, y) => { const a = Math.atan2(y - (PH - 1) / 2, x - (PW - 1) / 2); return [128 + 100 * Math.cos(a), 128 + 100 * Math.sin(a), 128]; }));
    const o = D(run('droste', { mode: 'spiral', scale: 45, turn: 0, cx: 50, cy: 50 }, 1, ang)); let worst = 0;
    for (let y = 1; y < PH - 1; y++) for (let x = 1; x < PW - 1; x++) { const r = Math.hypot(x - (PW - 1) / 2, y - (PH - 1) / 2); if (r < 8) continue; const i = (y * PW + x) * 4; worst = Math.max(worst, Math.abs(o[i] - o[i + 4]), Math.abs(o[i] - o[i + PW * 4]), Math.abs(o[i + 1] - o[i + 5]), Math.abs(o[i + 1] - o[i + 1 + PW * 4])); }
    ok(worst < 45, 'Droste spiral has no seam (max neighbour step ' + worst + ')'); }
  // worst cases at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, base: big };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'feedback 60 hue': T('vfeedback', { iter: 60, hue: 30, key: 'bright', blend: 'screen', edge: 'mirror' }), 'photocopy 20': T('photocopy', { gens: 20, streaks: 20, toner: 100 }),
    'film max': T('filmdamage', { scratch: 30, dust: 400, hair: 20, burn: 100, grain: 100, fade: 100 }), 'lens max': T('lensca', { lateral: 100, fringe: 100, distort: 100, vignette: 100 }),
    'ccd bloom 300': T('ccdsmear', { thresh: 100, bloom: 300 }), 'riso 3 inks': T('riso', { inks: 'cmy', misreg: 40, grain: 100 }), 'droste spiral': T('droste', { mode: 'spiral' }), 'leak 5': T('lightleak', { count: 5, size: 100 }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 5000, k + ' under 5 s (' + ms.toFixed(0) + ' ms)');
  console.log('physical worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

// --- Screen group (3.11.0)
{
  const { readImg } = await import('../engine/art.js');
  const readImgOf = (b, W, H) => readImg(b, { W, H, off: 54, stride: geom(W).stride });
  const SW = 90, SH = 60, simg = img(SW, SH, (x, y) => [(x * 29 + y * 5) & 255, (y * 41 + x * 3) & 255, ((x * 9) ^ (y * 13)) & 255]);
  const sb = encodeBMP(simg), senv = { fmt: 'bmp', W: SW, H: SH, off: 54, stride: geom(SW).stride, protect: true, scanStart: 0, base: null };
  const D = o => decodeBMP(o, SW, SH, {}).data, d0 = D(sb), flat = c => encodeBMP(img(SW, SH, () => c));
  const run = (fx, p, seed = 1, b = sb, env = senv) => applyStep(b, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, seed), env);
  const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) if ((i & 3) !== 3) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  const list = ['crtdisplay', 'crtconv', 'screenphoto', 'lcdsub', 'panelfaults', 'screencrack', 'backlight', 'burnin'];
  ok(GROUPS.some(g => g[0] === 'screen'), 'screen group registered');
  for (const fx of list) { ok(EFFECTS[fx] && EFFECTS[fx].group === 'screen', fx + ' in screen'); const a = run(fx, {}); ok(eq(a, run(fx, {})) && a.length === sb.length && maxDiff(D(a), d0) > 0, fx + ' deterministic, length kept, changes the image'); }
  const neutral = { crtdisplay: { curve: 0, scan: 0, mask: 'none', glow: 0, corner: 0, vignette: 0 }, crtconv: { conv: 0, shift: 0, purity: 0, wobble: 0, magnet: 0 },
    panelfaults: { dead: 0, stuck: 0, clusters: 0, lines: 0, bands: 0, tears: 0 }, backlight: { bleed: 0, glow: 0, mura: 0, tn: 0, dim: 0 }, burnin: { amt: 0 } };
  for (const [fx, p] of Object.entries(neutral)) ok(maxDiff(D(run(fx, p)), d0) <= 1, fx + ' neutral settings = source');
  // CRT
  { const o = D(run('crtdisplay', { curve: 60, corner: 60 })); ok(!o[0] && !o[1] && !o[2], 'curved CRT: corner is bezel black');
    const w = D(run('crtdisplay', { curve: 0, corner: 0, scan: 0, glow: 0, vignette: 0, mask: 'grille', maskS: 100, pitch: 1 }, 1, flat([200, 200, 200])));
    ok(w[0] > w[1] && w[(1) * 4 + 1] > w[(1) * 4] && w[2 * 4 + 2] > w[2 * 4], 'aperture grille: columns go R, G, B');
    const sc = D(run('crtdisplay', { curve: 0, corner: 0, scan: 100, glow: 0, vignette: 0, mask: 'none', lh: 6 }, 1, flat([120, 120, 120])));
    ok(sc[(0 * SW + 40) * 4] > sc[(3 * SW + 40) * 4] + 30, 'scanlines: dark between beam lines'); }
  // convergence: R/B shift moves red and blue, not green
  { const o = D(run('crtconv', { conv: 0, shift: 3, purity: 0, wobble: 0, magnet: 0 })), x = 40, y = 30, i = (y * SW + x) * 4;
    ok(o[i] === d0[(y * SW + x - 3) * 4] && o[i + 2] === d0[(y * SW + x + 3) * 4 + 2] && o[i + 1] === d0[i + 1], 'R/B shift: red from the left, blue from the right, green in place'); }
  // screen photo: flat colour stays flat without moiré; with full moiré a white screen shows coloured subpixels
  { const o = D(run('screenphoto', { moire: 0, angle: 0, keystone: 0, blur: 0, glare: 0, band: 0 }, 1, flat([90, 140, 200]))), i = (30 * SW + 40) * 4;
    ok(Math.abs(o[i] - 90) <= 2 && Math.abs(o[i + 1] - 140) <= 2 && Math.abs(o[i + 2] - 200) <= 2, 'screen photo, no moiré: colour kept');
    const m = D(run('screenphoto', { moire: 100, angle: 3, keystone: 0, blur: 0, glare: 0, band: 0 }, 1, flat([200, 200, 200]))); let tinted = 0;
    for (let y = 10; y < 50; y++) for (let x = 10; x < 80; x++) { const j = (y * SW + x) * 4; if (Math.max(m[j], m[j + 1], m[j + 2]) - Math.min(m[j], m[j + 1], m[j + 2]) > 60) tinted++; }
    ok(tinted > 400, 'moiré: grey screen breaks into coloured beats (' + tinted + ' px)'); }
  // LCD subpixels: on white, every pixel is one primary or black
  for (const layout of ['rgb', 'bgr', 'pentile', 'delta']) {
    const o = D(run('lcdsub', { layout, glow: 0, size: 9 }, 1, flat([255, 255, 255]))); let pure = true, lit = 0;
    for (let i = 0; i < o.length; i += 4) { const n = (o[i] > 0) + (o[i + 1] > 0) + (o[i + 2] > 0); if (n > 1) pure = false; if (n) lit++; }
    ok(pure && lit > o.length / 4 * 0.3, 'LCD ' + layout + ': single-primary subpixels');
  }
  { const o = D(run('lcdsub', { layout: 'bgr', glow: 0, gap: 0, size: 9 }, 1, flat([255, 255, 255]))); ok(o[(4 * SW + 1) * 4 + 2] > 0 && o[(4 * SW + 1) * 4] === 0, 'BGR: blue comes first'); }
  // panel faults
  { const o = D(run('panelfaults', { size: 1, dead: 60, stuck: 0, clusters: 0, lines: 0, bands: 0, tears: 0 }, 1, flat([128, 128, 128]))); let k = 0; for (let i = 0; i < o.length; i += 4) if (!o[i] && !o[i + 1] && !o[i + 2]) k++; ok(k >= 50 && k <= 60, 'dead pixels: ' + k + ' of 60 (some may coincide)'); }
  { const o = D(run('panelfaults', { size: 1, dead: 0, stuck: 0, clusters: 0, lines: 6, bands: 0, tears: 0, dir: 'v' }, 2, flat([128, 128, 128]))); let col = 0;
    for (let x = 0; x < SW; x++) { const c0 = o[x * 4]; let same = c0 !== 128; for (let y = 0; y < SH && same; y++) if (o[(y * SW + x) * 4] !== c0) same = false; if (same) col++; }
    ok(col >= 1, 'column line faults run top to bottom (' + col + ')'); }
  // cracked screen: driver lines are full height; bleed darkens the impact
  { const o = D(run('screencrack', { lines: 0, bleed: 100, shift: 0, rainbow: 0, impacts: 1, ix: 50, iy: 50 }, 1, flat([200, 200, 200]))), i = (30 * SW + 45) * 4;
    let dark = 0, n = 0; for (let y = 22; y < 38; y++) for (let x = 37; x < 53; x++) { const r = Math.hypot(x - 44.5, y - 29.5); if (r < 3 || r > 7) continue; n++; if (o[(y * SW + x) * 4] < 80) dark++; } ok(dark / n > 0.5, 'ink bleed blackens around the impact (' + dark + '/' + n + ')'); }
  // backlight: bleed only ever adds light, strongest where the image is dark
  { const o = D(run('backlight', { bleed: 100, glow: 0, mura: 0, tn: 0, dim: 0 }, 1, flat([10, 10, 10]))); let up = true, gain = 0; for (let i = 0; i < o.length; i++) if ((i & 3) !== 3) { if (o[i] < 10) up = false; gain = Math.max(gain, o[i] - 10); } ok(up && gain > 20, 'edge bleed lightens a dark screen'); }
  { const o = D(run('backlight', { bleed: 0, glow: 0, mura: 0, tn: 100, dim: 0 }, 1, flat([200, 200, 200]))); ok(o[((SH - 1) * SW + 40) * 4] < 140 && o[(0 * SW + 40) * 4] >= 200, 'TN from below: bottom darkens/inverts, top washes out'); }
  // burn-in
  { const o = D(run('burnin', { source: 'ui', amt: 100, tint: 'oled' }, 1, flat([200, 200, 200]))), top = 4 * 40, mid = (30 * SW + 40) * 4;
    ok(o[top + 2] < o[top] && o[top] < 200 && o[mid] === 200, 'OLED burn-in: status bar ghost wears blue first, middle untouched');
    const B = readImgOf(encodeBMP(img(SW, SH, (x, y) => (x < 45 ? [255, 255, 255] : [0, 0, 0]))), SW, SH);
    const ob = D(run('burnin', { source: 'b', amt: 100, tint: 'grey', dx: 0, dy: 0 }, 1, flat([200, 200, 200]), { ...senv, partner: B }));
    ok(ob[(30 * SW + 10) * 4] < 150 && ob[(30 * SW + 80) * 4] === 200, 'burn-in from Image B: ghost where B was bright');
    ok(EFFECTS.burnin.usesB({ source: 'b' }) && !EFFECTS.burnin.usesB({ source: 'ui' }), 'burn-in reads B only when asked'); }
  // worst cases at 1200x900
  const BW = 1200, BH = 900, big = encodeBMP(img(BW, BH, (x, y) => [(x * 3) & 255, (y * 5) & 255, (x ^ y) & 255]));
  const benv = { fmt: 'bmp', W: BW, H: BH, off: 54, stride: geom(BW).stride, protect: true, scanStart: 0, base: big };
  const T = (fx, p) => { const t0 = performance.now(); applyStep(big, makeStep(fx, { ...defaultParams(EFFECTS[fx]), ...p }, 1), benv); return performance.now() - t0; };
  const worst = { 'crt all': T('crtdisplay', { glow: 100, curve: 100, mask: 'slot', maskS: 100 }), 'convergence magnet': T('crtconv', { magnet: 100, purity: 100, wobble: 100, conv: 30 }), 'screen photo': T('screenphoto', { blur: 100, glare: 100, band: 100, keystone: 100 }),
    'lcd glow': T('lcdsub', { size: 3, glow: 100 }), 'panel max': T('panelfaults', { dead: 500, stuck: 500, clusters: 20, lines: 30, bands: 8, tears: 12, dir: 'both' }),
    'crack max': T('screencrack', { impacts: 6, cracks: 40, branch: 100, bleed: 100, lines: 20 }), 'backlight max': T('backlight', { bleed: 100, glow: 100, mura: 100, tn: 100, dim: 100, zone: 'patch' }), 'burn-in': T('burnin', { source: 'self' }) };
  for (const [k, ms] of Object.entries(worst)) ok(ms < 4000, k + ' under 4 s (' + ms.toFixed(0) + ' ms)');
  console.log('screen worst-case ms @1200x900:', Object.entries(worst).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
}

// --- looks, Evolve and Surprise me: known effects, settings in range and on their step, and a picture for each look
{
  const { existsSync, readFileSync } = await import('node:fs');
  const ver = readFileSync(new URL('../main.js', import.meta.url), 'utf8').match(/VERSION = '([^']+)'/)[1], at = f => import(`../engine/${f}.js?v=${ver}`);
  const { LOOKS, PLAIN, lookNames, lookSteps } = await at('looks'), { PARTS, evolveSteps, surpriseSteps } = await at('evolve'), FX = (await at('effects')).EFFECTS, { samplePicture } = await at('sample');
  const inRange = steps => steps.every(s => FX[s.fx] && FX[s.fx].params.every(q => q.t === 'range' ? s.p[q.k] >= q.min - 1e-6 && s.p[q.k] <= q.max + 1e-6 && Math.abs((s.p[q.k] - q.min) / (q.step || 1) - Math.round((s.p[q.k] - q.min) / (q.step || 1))) < 1e-3 : !q.opts || q.opts.some(o => o[0] === s.p[q.k])));
  const usesB = s => ['partner', 'colour', 'source'].some(k => s.p[k] === 'b') || s.p.mode === 'phaseb';
  const names = lookNames(); ok(new Set(names).size === names.length && names[0] === PLAIN && lookSteps(PLAIN, 900, 600).length === 0, 'look names are unique and the first is the plain photo');
  for (const g of Object.values(LOOKS)) for (const [n, steps] of Object.entries(g)) {
    ok(existsSync(new URL('../thumbs/' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.jpg', import.meta.url)), 'picture for ' + n);
    ok(steps.every(([fx, p, px]) => FX[fx] && Object.keys({ ...p, ...px }).every(k => FX[fx].params.some(q => q.k === k))), n + ': known effects and settings');
    for (const [w, h] of [[320, 240], [1000, 667], [900, 1200]]) ok(inRange(lookSteps(n, w, h)), n + ' in range at ' + w + '×' + h);
    ok(JSON.stringify(lookSteps(n, 800, 600)) === JSON.stringify(lookSteps(n, 800, 600)), n + ' always comes out the same');
  }
  ok(Object.values(PARTS).flat().every(id => FX[id]), 'Surprise me draws from effects that exist');
  let bad = 0, same = 0, long = 0, moved = 0, b = 0;
  for (let i = 0; i < 4000; i++) {
    const p = i % 3 ? lookSteps(names[1 + i % (names.length - 1)], 1000, 667) : surpriseSteps(), was = JSON.stringify(p), e = evolveSteps(p, i / 4000);
    if (!inRange(e) || !inRange(p)) bad++; if (JSON.stringify(p) !== was) moved++; if (JSON.stringify(e) === was) same++; if (!e.length || e.length > 5) long++; if (e.some(usesB)) b++;
  }
  ok(!bad && !moved && !long && !b, `evolved stacks: ${bad} out of range, ${moved} changed the original, ${long} empty or too long, ${b} need Image B`); ok(same < 400, 'evolve nearly always changes something');
  ok([...Array(300)].every(() => [...surpriseSteps('jpeg'), ...evolveSteps(surpriseSteps('jpeg'), 1, 'jpeg')].every(s => FX[s.fx].kind === 'stream')), 'only byte effects on a JPEG scan');
  const masked = lookSteps('Datamosh', 800, 600); masked[0].sel = { x0: 0, y0: 0, x1: 0.5, y1: 1 }; masked.push({ ...masked[0], fx: 'poke', p: { offset: 60, value: 9 } });
  ok([...Array(300)].every(() => { const e = evolveSteps(masked, 1); return e.some(s => s.fx === 'poke' && s.p.offset === 60) && e.some(s => s.sel && s.sel.x1 === 0.5); }), 'selections and hand-edited bytes are kept');
  const pic = samplePicture(120, 80); ok(pic.data.length === 120 * 80 * 4, 'built-in picture');
}

// --- cache-busting: every relative module import carries ?v=<VERSION> (run tools/set-version.mjs to bump)
{
  const { readFileSync, readdirSync } = await import('node:fs');
  const here = new URL('..', import.meta.url), read = f => readFileSync(new URL(f, here), 'utf8');
  const ver = read('main.js').match(/export const VERSION = '([^']+)'/)[1];
  const files = ['main.js', ...['engine', 'ui'].flatMap(d => readdirSync(new URL(d + '/', here)).filter(f => f.endsWith('.js')).map(f => d + '/' + f))];
  const bad = [];
  for (const f of files) for (const m of read(f).matchAll(/(?:from|import|new URL)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) if (!m[1].endsWith('.js?v=' + ver)) bad.push(f + ' → ' + m[1]);
  ok(bad.length === 0, 'every module import is stamped ?v=' + ver + (bad.length ? ': ' + bad.slice(0, 3).join(', ') : ''));
  const html = read('index.html');
  ok(['styles.css', 'css/simple.css', 'kit/snicker-kit.css', 'kit/snicker-kit.js', 'main.js', 'ui/kit-glue.js'].every(f => html.includes(f + '?v=' + ver)), 'index.html loads styles, main and kit-glue at ?v=' + ver);
  ok(read('ui/kit-glue.js').includes("version: '" + ver + "'"), 'kit header version = ' + ver);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
