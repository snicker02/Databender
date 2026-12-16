// Headless engine tests: node test/engine.test.mjs
import { encodeBMP, decodeBMP, geom, bmpInfo, BMP_HEADER } from '../engine/bmp.js';
import { jpegLayout, sanitizeJPEG, scanEnd } from '../engine/jpeg.js';
import { EFFECTS, EFFECT_LIST, GROUPS, defaultParams, randomParams, summarize } from '../engine/effects.js';
import { applyStep, replay, runSteps, makeStep, randomSteps, serializeRecipe, parseRecipe, cloneSteps } from '../engine/pipeline.js';
import { mulberry32 } from '../engine/util.js';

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
