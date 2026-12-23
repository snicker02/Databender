// DATABENDER v2 — app wiring. Engine lives in ./engine, UI pieces in ./ui.
import { encodeBMP, decodeBMP, bmpInfo, isBMP, geom, BMP_HEADER } from './engine/bmp.js?v=3.13.0';
import { isJPEG, jpegLayout, sanitizeJPEG } from './engine/jpeg.js?v=3.13.0';
import { EFFECTS, randomParams } from './engine/effects.js?v=3.13.0';
import { replay, runSteps, makeStep, cloneSteps, randomSteps, serializeRecipe, parseRecipe, regionOf, stepActive } from './engine/pipeline.js?v=3.13.0';
import { mulberry32, mixSeed } from './engine/util.js?v=3.13.0';
import { buildRack } from './ui/panel.js?v=3.13.0';
import { createStack } from './ui/stack.js?v=3.13.0';
import { createHex } from './ui/hex.js?v=3.13.0';
import { createTerrain } from './ui/terrain.js?v=3.13.0';
import { createSelection } from './ui/selection.js?v=3.13.0';
import { createVariations } from './ui/variations.js?v=3.13.0';
import { createMaskUI } from './ui/mask.js?v=3.13.0';
import { emptyMask, cloneMask, maskActive, buildMask } from './engine/mask.js?v=3.13.0';
import { fitPartner } from './engine/combine.js?v=3.13.0';
import { createImageB } from './ui/imageb.js?v=3.13.0';
import { createAnimate } from './ui/animate.js?v=3.13.0';
import { recordVideo, recordGIF, QUALITY } from './ui/record.js?v=3.13.0';
import { frameSteps } from './engine/anim.js?v=3.13.0';
import { samplePicture } from './engine/sample.js?v=3.13.0';
import { OnPicture } from './ui/onpicture.js?v=3.13.0';

export const VERSION = '3.13.0';
const MAXDIM = 1200, UNDO_CAP = 100;
const $ = id => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d', { willReadFrequently: true });
const VIEW_DEFAULT = { dw: 0, fmt: 'bgr24', pad: true, flip: true, fill: false, nudge: 0, trustDims: false };

const S = {
  src: null,                 // { img:{width,height,data}, W, H, name, raw:{bmp?,jpeg?}, enc:{bmp?,jpeg?:{q,bytes}} }
  fmt: 'bmp', jq: 80, useRawJpeg: true, jsafe: true, protect: true,
  base: null, env: null, steps: [], cache: [], bytes: null,
  edit: -1, sel: null, mask: emptyMask(), seed: 1337, counter: 0,
  view: { ...VIEW_DEFAULT },
  undo: [], redo: [], ab: false, lastEditUndo: 0,
  pendingFrom: Infinity, raf: 0, renderTok: 0, baseTok: 0, frameOk: true,
  B: null, fit: 'cover',     // Image B { img:{width,height,data RGBA}, name } and how it fits A's size
  busy: false,               // an animation export is running
};
window.__databender = S;   // handy for console poking / tests

// ---------- small utils ----------
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 1700); }
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500); }
const stem = () => ((S.src && S.src.name) || 'databend').replace(/\.[^.]+$/, '');
const def = fx => EFFECTS[fx];

function loadImageEl(blob) {
  return new Promise(res => {
    const url = URL.createObjectURL(blob), im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); res(im.naturalWidth ? im : null); };
    im.onerror = () => { URL.revokeObjectURL(url); res(null); };
    im.src = url;
  });
}
function rgbaFrom(el, maxDim = 0) {
  let w = el.naturalWidth || el.width, h = el.naturalHeight || el.height;
  const s = maxDim ? Math.min(1, maxDim / Math.max(w, h)) : 1;
  w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.drawImage(el, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h);
  return { img: { width: w, height: h, data: d.data }, scaled: s < 1 };
}
function encodeJPEG(img, q) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return new Promise((res, rej) => c.toBlob(b => (b ? b.arrayBuffer().then(a => res(new Uint8Array(a))) : rej(new Error('jpeg encode failed'))), 'image/jpeg', q));
}

// ---------- decode (bytes → drawable) ----------
async function decodeFor(bytes) {
  if (!bytes || !S.env) return null;
  if (S.fmt === 'bmp') {
    const d = decodeBMP(bytes, S.env.W, S.env.H, S.view);
    return { data: new ImageData(d.data, d.width, d.height) };
  }
  const b = S.jsafe ? sanitizeJPEG(bytes, S.env.scanStart) : bytes;
  const el = await loadImageEl(new Blob([b], { type: 'image/jpeg' }));
  return el ? { el } : null;
}
function drawInto(canvas, res) {
  const w = res.data ? res.data.width : res.el.naturalWidth, h = res.data ? res.data.height : res.el.naturalHeight;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const x = canvas === cv ? ctx : canvas.getContext('2d');
  if (res.data) x.putImageData(res.data, 0, 0); else { x.clearRect(0, 0, w, h); x.drawImage(res.el, 0, 0); }
}
async function renderMain() {
  const tok = ++S.renderTok;
  const res = await decodeFor(S.ab ? S.base : S.bytes);
  if (tok !== S.renderTok) return;
  S.frameOk = !!res;
  $('decfail').hidden = S.frameOk;
  if (res) drawInto(cv, res);
  terrain.markDirty();
  pic.fit();
  selection.place();
  maskUI.redraw();
  $('mDim').textContent = cv.width + '×' + cv.height;
}
async function renderThumb(bytes, canvas) {
  const res = await decodeFor(bytes), x = canvas.getContext('2d');
  x.fillStyle = '#0a0c10'; x.fillRect(0, 0, canvas.width, canvas.height);
  if (!res) return false;
  const tmp = document.createElement('canvas'); drawInto(tmp, res);
  const s = Math.min(canvas.width / tmp.width, canvas.height / tmp.height), w = tmp.width * s, h = tmp.height * s;
  x.imageSmoothingQuality = 'high';
  x.drawImage(tmp, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  return true;
}

// ---------- base / env / replay ----------
async function getBase() {
  const src = S.src;
  if (S.fmt === 'bmp') return src.raw.bmp || (src.enc.bmp || (src.enc.bmp = encodeBMP(src.img)));
  if (src.raw.jpeg && S.useRawJpeg) return src.raw.jpeg;
  if (src.enc.jpeg && src.enc.jpeg.q === S.jq) return src.enc.jpeg.bytes;
  const bytes = await encodeJPEG(src.img, S.jq / 100);
  src.enc.jpeg = { q: S.jq, bytes };
  return bytes;
}
function buildEnv(base) {
  const src = S.src;
  if (S.fmt === 'jpeg') return { fmt: 'jpeg', W: src.W, H: src.H, off: 0, stride: src.W * 3, protect: S.protect, scanStart: jpegLayout(base).scanStart };
  let W = src.W, H = src.H, off = BMP_HEADER;
  if (src.raw.bmp) { const inf = bmpInfo(base); W = inf.w; H = inf.h; off = inf.off; }
  return { fmt: 'bmp', W, H, off, stride: geom(W).stride, protect: S.protect, scanStart: 0, base };
}
async function rebase() {
  if (!S.src) return;
  const tok = ++S.baseTok;
  let base;
  try { base = await getBase(); } catch (e) { toast(e.message); return; }
  if (tok !== S.baseTok) return;
  S.base = base; S.env = buildEnv(base); S.env.partner = partnerFor(S.env); S.cache = [];
  schedule(0);
}
// ---------- Image B ----------
const partnerFor = env => (S.B && env ? fitPartner(S.B.img, env.W, env.H, S.fit) : null);
const usesB = st => { const d = def(st.fx); return !!(d && (typeof d.usesB === 'function' ? d.usesB(st.p) : d.usesB)); };
const firstUsesB = (steps = S.steps) => { const i = steps.findIndex(usesB); return i < 0 ? steps.length : i; };
/** Image B or its fit changed: refit it and replay from the first step that reads it. */
function partnerChanged() {
  imageB.render();
  if (!S.env) return;
  S.env.partner = partnerFor(S.env);
  const i = firstUsesB(); if (i < S.steps.length) schedule(i);
}
function setB(B, msg) {
  pushUndo(); S.B = B; partnerChanged(); renderUI();
  if (msg) toast(msg);
}
async function imageFromFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isBMP(bytes)) { const inf = bmpInfo(bytes); return decodeBMP(bytes, inf.w, inf.h, {}); }
  const el = await loadImageEl(new Blob([bytes], { type: file.type || 'image/*' }));
  return el ? rgbaFrom(el, MAXDIM).img : null;
}
const imageBHost = {
  get: () => S.B,
  fit: () => S.fit,
  async loadFile(file) {
    if (/\.json$/i.test(file.name || '')) { toast('Image B needs an image, not a recipe'); return; }
    const img = await imageFromFile(file);
    if (!img) { toast('could not decode that image'); return; }
    setB({ img, name: file.name || 'image' }, 'Image B · ' + img.width + '×' + img.height + (S.steps.some(usesB) ? ' · combine steps updated' : ''));
  },
  useResult() {
    if (!S.base || !S.frameOk) { toast('nothing to use yet — load an image first'); return; }
    const d = ctx.getImageData(0, 0, cv.width, cv.height);
    setB({ img: { width: d.width, height: d.height, data: d.data }, name: stem() + '-result' }, 'current result frozen as Image B');
  },
  async swap() {
    if (!S.B) return;
    const B = S.B;
    pushUndo();
    if (S.src) { S.B = { img: S.src.img, name: S.src.name }; } else S.B = null;
    if (!S.src) {   // no A yet: B simply becomes A
      S.undo.pop(); await setSource(newSource(B.img, B.name), 'Image B is now the source'); imageB.render(); return;
    }
    S.src = newSource(B.img, B.name); S.sel = null; selection.set(null); stopEdit(false); syncOriginal();
    syncFormatUI(); imageB.render();
    await rebase(); toast('swapped A ⇄ B');
  },
  clear() { if (S.B) setB(null, 'Image B cleared' + (S.steps.some(usesB) ? ' — combine steps use a mirrored copy of A' : '')); },
  setFit(mode) { if (mode === S.fit) return; pushUndo(); S.fit = mode; partnerChanged(); },
  toast,
};

function schedule(from) {
  S.pendingFrom = Math.min(S.pendingFrom, from);
  if (!S.raf) S.raf = requestAnimationFrame(flush);
}
function flush() {
  S.raf = 0;
  const from = S.pendingFrom; S.pendingFrom = Infinity;
  if (typeof animate !== 'undefined') animate.stopPreview();
  if (!S.base) return;
  S.bytes = replay(S.base, S.steps, S.env, S.cache, from === Infinity ? S.steps.length : from);
  renderMain();
  renderUI();
}

// ---------- UI refresh ----------
function renderUI() {
  const env = S.env || { fmt: S.fmt };
  stack.render(S.steps, env, S.edit);
  animate.rebuild();
  const active = S.steps.filter(s => stepActive(s, env)).length;
  $('stackK').textContent = S.steps.length + ' step' + (S.steps.length === 1 ? '' : 's');
  $('btnUndo').disabled = !S.undo.length; $('btnRedo').disabled = !S.redo.length;
  $('btnReset').disabled = !S.base;
  const sel = S.edit >= 0 && S.steps[S.edit] ? S.steps[S.edit].sel : S.sel;
  $('mSel').hidden = !sel; if (sel) $('mSelV').textContent = Math.round((sel.x1 - sel.x0) * 100) + '×' + Math.round((sel.y1 - sel.y0) * 100) + '%' + (S.edit >= 0 ? ' (step ' + (S.edit + 1) + ')' : '');
  if (!S.bytes) return;
  $('mFmt').textContent = S.fmt.toUpperCase();
  $('mLen').textContent = S.bytes.length.toLocaleString();
  $('mOffLab').firstChild.textContent = S.fmt === 'jpeg' ? 'scan@ ' : 'data@ ';
  $('mOff').textContent = '0x' + (S.fmt === 'jpeg' ? S.env.scanStart : S.env.off).toString(16);
  const d = S.bytes.length - S.base.length; $('mDelta').textContent = (d >= 0 ? '+' : '') + d;
  $('mSteps').textContent = active + (active !== S.steps.length ? ' / ' + S.steps.length : '');
  hex.render();
  updateReadouts();
}
function updateReadouts() {
  if (!S.bytes || !S.env) return;
  const [s, e] = regionOf(S.bytes, S.env);
  for (const id of rack.readoutIds()) rack.setReadout(id, def(id).readout(rack.get(id), { s, e }));
}
function syncFormatUI() {
  [...$('fmtSeg').children].forEach(b => b.classList.toggle('on', b.dataset.v === S.fmt));
  $('jpegOpts').hidden = S.fmt !== 'jpeg'; $('bmpOpts').hidden = S.fmt !== 'bmp';
  $('jrawWrap').hidden = !(S.src && S.src.raw.jpeg);
  $('btnRaw').textContent = S.fmt === 'jpeg' ? 'Save .jpg' : 'Save .bmp';
  $('jumpPix').textContent = S.fmt === 'jpeg' ? 'Jump to scan' : 'Jump to pixels';
  rack.setContainer(S.fmt);
}
function syncViewUI() {
  const v = S.view;
  $('dw').value = v.dw; $('dwV').textContent = v.dw; $('dfmt').value = v.fmt; $('dnudge').value = v.nudge; $('dnV').textContent = v.nudge;
  $('dpad').checked = v.pad; $('dflip').checked = v.flip; $('dfill').checked = v.fill; $('trustdims').checked = v.trustDims;
  $('protect').checked = S.protect; $('jsafe').checked = S.jsafe; $('jq').value = S.jq; $('jqV').textContent = S.jq;
}

// ---------- undo / redo ----------
const snapshot = () => ({ src: S.src, fmt: S.fmt, steps: cloneSteps(S.steps), view: { ...S.view }, mask: cloneMask(S.mask), B: S.B, fit: S.fit });
function pushUndo() { S.undo.push(snapshot()); if (S.undo.length > UNDO_CAP) S.undo.shift(); S.redo = []; }
function coalescedUndo() { const now = performance.now(); if (now - S.lastEditUndo > 700) pushUndo(); S.lastEditUndo = now; }
function firstDiff(a, b) { let i = 0; const n = Math.min(a.length, b.length); while (i < n && JSON.stringify(a[i]) === JSON.stringify(b[i])) i++; return i; }
async function restore(snap) {
  const needBase = snap.src !== S.src || snap.fmt !== S.fmt;
  let from = needBase ? 0 : firstDiff(S.steps, snap.steps);
  S.steps = cloneSteps(snap.steps); stopEdit(false);
  if (snap.B !== S.B || snap.fit !== S.fit) {
    S.B = snap.B; S.fit = snap.fit || 'cover'; imageB.render();
    if (S.env) { S.env.partner = partnerFor(S.env); from = Math.min(from, firstUsesB()); }
  }
  if (snap.mask) S.mask = cloneMask(snap.mask);
  maskUI.sync();
  if (snap.view && JSON.stringify(snap.view) !== JSON.stringify(S.view)) { S.view = { ...snap.view }; syncViewUI(); renderMain(); }
  if (needBase) { S.src = snap.src; S.fmt = snap.fmt; syncFormatUI(); syncOriginal(); await rebase(); } else schedule(from);
  renderUI();
}
// Bake and Apply: the result becomes the source. first: the picture that was loaded, for the way back.
function syncOriginal() { $('btnOriginal').disabled = !(S.src && S.src.first); pic.sync(); }
async function bakeResult(msg) {
  if (!S.bytes || !S.frameOk) { toast('nothing decodable to bake'); return false; }
  const d = ctx.getImageData(0, 0, cv.width, cv.height), first = S.src.first || S.src;
  pushUndo();
  S.src = newSource({ width: d.width, height: d.height, data: d.data }, stem().replace(/-baked$/, '') + '-baked.png'); S.src.first = first;
  S.steps = []; S.view = { ...VIEW_DEFAULT }; S.sel = null; selection.set(null); stopEdit(false); syncViewUI(); syncFormatUI(); syncOriginal();
  await rebase(); toast(msg || 'baked ' + d.width + '×' + d.height + ' → new source'); return true;
}
async function originalPhoto() {   // the steps you have now stay, and run on it
  if (!S.src || !S.src.first) return;
  pushUndo(); S.src = S.src.first; S.sel = null; selection.set(null); stopEdit(false); syncFormatUI(); syncOriginal(); await rebase(); toast('Back to the original photo');
}
function undo() { if (!S.undo.length) return; S.redo.push(snapshot()); restore(S.undo.pop()); toast('undo'); }
function redo() { if (!S.redo.length) return; S.undo.push(snapshot()); restore(S.redo.pop()); toast('redo'); }

// ---------- steps ----------
const nextSeed = () => mixSeed(S.seed, 0x51ED + S.counter++);
function addSteps(list, msg) {
  pushUndo();
  const from = S.steps.length;
  S.steps.push(...list);
  stopEdit(false);
  schedule(from);
  if (msg) toast(msg);
}
function onApply(fx, params) {
  if (!S.base) return;
  const d = def(fx);
  if (S.fmt === 'jpeg' && d.kind === 'pixel') { toast('pixel effects need the BMP container'); return; }
  const masked = maskActive(S.mask);
  const st = makeStep(fx, params, nextSeed(), S.sel, S.mask);
  addSteps([st], d.name + (S.sel ? ' · in selection' : '') + (masked ? ' · masked' : '') + (usesB(st) && !S.B ? ' · no Image B yet — using a mirrored copy of A' : ''));
}
function onParam(fx, params) {
  const st = S.steps[S.edit];
  if (st && st.fx === fx) { coalescedUndo(); st.p = params; schedule(S.edit); }
  else updateReadouts();
}
/** ⚄ on an effect: random settings; applies it as a new step, or rerolls the step of that effect being edited. */
function onDice(fx, onlyControls) {
  const d = def(fx);
  const r = mulberry32(mixSeed(S.seed, 0xD1CE + S.counter++)), cur = rack.get(fx);
  const p = randomParams(d, r);
  for (const q of d.params) if (q.t === 'text' || q.t === 'iris') { p[q.k] = cur[q.k]; if (q.t === 'iris') p.irisName = cur.irisName; }
  const st = S.steps[S.edit];
  if (onlyControls || !S.base) {
    rack.set(fx, p);
    if (st && st.fx === fx) { pushUndo(); st.p = { ...st.p, ...p }; schedule(S.edit); }
    else updateReadouts();
    toast(d.name + ' · random settings' + (S.base && !(st && st.fx === fx) ? ' — + Apply to use them' : ''));
    return;
  }
  if (st && st.fx === fx) {
    pushUndo(); rack.set(fx, p); st.p = rack.get(fx); st.seed = nextSeed(); schedule(S.edit);
    toast(d.name + ' · step ' + (S.edit + 1) + ' rerolled');
    return;
  }
  rack.set(fx, p);
  const n = S.steps.length;
  onApply(fx, rack.get(fx));
  if (S.steps.length > n) startEdit(S.steps.length - 1);
}
function startEdit(i) {
  const st = S.steps[i]; if (!st) return;
  const d = def(st.fx);
  S.edit = i;
  if (d.raw) { hex.goto(st.p.offset); rack.setEditing(null); }
  else { rack.set(st.fx, st.p); rack.setEditing(st.fx, i); rack.reveal(st.fx); }
  selection.set(st.sel); $('selbox').classList.add('edit');
  maskUI.sync();
  renderUI();
}
function stopEdit(render = true) {
  S.edit = -1; rack.setEditing(null); selection.set(S.sel); $('selbox').classList.remove('edit');
  if (typeof maskUI !== 'undefined') maskUI.sync();
  if (render) renderUI();
}
const stackHandlers = {
  select: i => (S.edit === i ? stopEdit() : startEdit(i)),
  toggle: i => { pushUndo(); S.steps[i].on = !S.steps[i].on; schedule(i); },
  remove: i => { pushUndo(); S.steps.splice(i, 1); stopEdit(false); schedule(i); },
  move: (i, dir) => { const j = i + dir; if (j < 0 || j >= S.steps.length) return; pushUndo(); [S.steps[i], S.steps[j]] = [S.steps[j], S.steps[i]]; stopEdit(false); schedule(Math.min(i, j)); },
  reseed: i => { pushUndo(); S.steps[i].seed = nextSeed(); schedule(i); toast('step ' + (i + 1) + ' reseeded'); },
};
function randomCorrupt() {
  if (!S.base) return;
  const k = S.counter++, r = mulberry32(mixSeed(S.seed, 0xA5A5 + k)), n = 2 + Math.floor(r() * 3);
  addSteps(randomSteps(r, n, S.fmt, mixSeed(S.seed, k * 7919 + 13), S.sel, S.mask), 'corrupted · seed ' + S.seed + ' #' + k + ' · +' + n + ' steps');
}

// ---------- the controls on the picture (ui/onpicture.js) ----------
const shows = id => !window.__kit || window.__kit.itemShown(id);
const pic = new OnPicture({
  S, version: VERSION, decodeFor, drawInto, toast,
  setAB: on => setAB(on),
  place: () => { selection.place(); maskUI.redraw(); },
  async usePicture() { const s = newSource(samplePicture(), 'sample.png'); s.builtIn = true; await setSource(s, 'sample picture'); },
  // looks are made for the BMP container, seen as it is; the change is part of the same undo step as the look
  async plainView() {
    const view = JSON.stringify(S.view) !== JSON.stringify(VIEW_DEFAULT);
    if (S.fmt === 'bmp' && !view) return;
    pushUndo(); S.held = true; S.view = { ...VIEW_DEFAULT }; syncViewUI();
    if (S.fmt !== 'bmp') { S.fmt = 'bmp'; syncFormatUI(); await rebase(); }
  },
  applyPicture: () => bakeResult('This is your photo now'), originalPhoto,
  // bytes: the finished picture, when it was already made beside the page
  adopt(steps, bytes, msg) {
    if (!S.held) pushUndo(); S.held = false;
    S.steps = cloneSteps(steps); stopEdit(false); S.cache = [];
    const n = S.steps.length; S.pendingFrom = Infinity;
    if (bytes && n) { S.cache.length = n; S.cache[n - 1] = bytes; schedule(n); flush(); } else { schedule(0); flush(); }
    if (msg) toast(msg);
  },
});

// ---------- loading ----------
function newSource(img, name, raw = {}) { return { img, W: img.width, H: img.height, name, raw, enc: {} }; }
async function setSource(src, msg) {
  if (S.src) pushUndo();
  if (S.src && !$('keepStack').checked) S.steps = [];
  S.src = src; S.sel = null; S.mask.strokes = []; stopEdit(false); selection.set(null);
  ['btnRandom', 'btnVar', 'btnReset', 'btnAB', 'btnPng', 'btnRaw', 'btnBake', 'btn3D'].forEach(id => { $(id).disabled = false; });
  $('empty').hidden = true; $('meta').hidden = false; $('hexwrap').hidden = false; $('selhint').hidden = false;
  if (!terrain.isOn()) cv.hidden = false;
  $('rack').classList.remove('locked'); pic.loaded(); syncOriginal();
  syncFormatUI();
  await rebase();
  toast(msg + (S.steps.length ? ' · stack re-applied (' + S.steps.length + ')' : ''));
}
async function handleFile(file) {
  if (!file) return;
  const name = file.name || 'image';
  if (/\.json$/i.test(name) || file.type === 'application/json') { loadRecipeText(await file.text()); return; }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isBMP(bytes)) {
    const inf = bmpInfo(bytes), img = decodeBMP(bytes, inf.w, inf.h, {});
    await setSource(newSource(img, name, { bmp: bytes }), 'loaded raw .bmp · ' + bytes.length.toLocaleString() + ' bytes' + (inf.bpp !== 24 ? ' · ' + inf.bpp + '-bit read as 24' : ''));
    return;
  }
  const el = await loadImageEl(new Blob([bytes], { type: file.type || 'image/*' }));
  if (!el) { toast('could not decode that image'); return; }
  const { img, scaled } = rgbaFrom(el, MAXDIM);
  const raw = {}; let note = scaled ? 'scaled to ' + img.width + '×' + img.height : 'loaded ' + img.width + '×' + img.height;
  if (isJPEG(bytes) && !scaled) {
    if (jpegLayout(bytes).progressive) note += ' · progressive JPEG → re-encoded as baseline';
    else { raw.jpeg = bytes; note += ' · original JPEG bytes kept'; }
  }
  await setSource(newSource(img, name, raw), note);
}

// ---------- recipes ----------
function saveRecipe() {
  const txt = serializeRecipe({ fmt: S.fmt, jq: S.jq, protect: S.protect, jsafe: S.jsafe, view: S.view, seed: S.seed, steps: S.steps });
  download(new Blob([txt], { type: 'application/json' }), stem() + '-recipe.json');
}
async function loadRecipeText(text) {
  let r;
  try { r = parseRecipe(text); } catch (e) { toast('recipe: ' + e.message); return; }
  pushUndo();
  S.steps = r.steps; stopEdit(false);
  if (r.view) S.view = { ...VIEW_DEFAULT, ...r.view };
  if (typeof r.protect === 'boolean') S.protect = r.protect;
  if (typeof r.jsafe === 'boolean') S.jsafe = r.jsafe;
  if (r.jq) S.jq = Math.max(5, Math.min(100, r.jq | 0));
  if (r.fmt === 'bmp' || r.fmt === 'jpeg') S.fmt = r.fmt;
  syncViewUI(); syncFormatUI();
  const msg = 'recipe · ' + r.steps.length + ' steps' + (r.dropped ? ' (' + r.dropped + ' unknown dropped)' : '') + (!S.B && r.steps.some(usesB) ? ' · uses Image B — load one' : '');
  if (S.src) { await rebase(); toast(msg); } else { renderUI(); toast(msg + ' — now load an image'); }
}

// ---------- build UI ----------
const rack = buildRack($('fxRack'), { onApply, onParam, onDice });
const stack = createStack($('stack'), stackHandlers);
const hex = createHex({
  scroll: $('hexscroll'), inner: $('hexinner'),
  getBytes: () => S.bytes,
  getHdrEnd: () => (!S.env || !S.protect ? 0 : S.fmt === 'jpeg' ? S.env.scanStart : S.env.off),
  onEdit: (o, v) => addSteps([makeStep('poke', { offset: o, value: v }, 0)], 'byte 0x' + o.toString(16) + ' = ' + v.toString(16).padStart(2, '0')),
});
const terrain = createTerrain($('gl'), cv, $, toast, download);
const imageB = createImageB($, imageBHost);
{ // video quality is remembered per browser
  const q = $('anQ'); try { const v = localStorage.getItem('databender.vq'); if (v && q.querySelector('option[value="' + v + '"]')) q.value = v; } catch { /* storage off */ }
  q.addEventListener('change', () => { try { localStorage.setItem('databender.vq', q.value); } catch { /* storage off */ } });
}
const animate = createAnimate($, {
  steps: () => S.steps,
  editIndex: () => S.edit,
  toast,
  viewSize: () => [cv.width, cv.height],
  drawPreview: bm => { if (bm) { ctx.imageSmoothingEnabled = false; ctx.drawImage(bm, 0, 0, cv.width, cv.height); } else renderMain(); },
  renderFrames,
  export: kind => exportAnim(kind),
});
const selection = createSelection($('scope'), cv, $('selbox'), rect => {
  if (!S.base) return;
  const st = S.steps[S.edit];
  if (st) { pushUndo(); st.sel = rect; schedule(S.edit); toast(rect ? 'step ' + (S.edit + 1) + ' limited to selection' : 'step ' + (S.edit + 1) + ' selection cleared'); }
  else S.sel = rect;
  renderUI();
}, () => !maskUI.capturing() && shows('pic.sel'));

// ---------- mask (brush / select by color, brightness, hue, saturation, edges) ----------
const editedStep = () => { const st = S.steps[S.edit]; return st && !def(st.fx).raw ? st : null; };
const maskUI = createMaskUI($('scope'), cv, $('maskov'), $('brushring'), $, {
  getSpec: () => { const st = editedStep(); return st ? (st.mask || emptyMask()) : S.mask; },
  onChange(spec, kind) {
    const st = editedStep();
    if (kind === 'controls') coalescedUndo(); else pushUndo();
    if (st) { st.mask = spec; schedule(S.edit); }          // inactive specs are kept (settings persist) but ignored by the engine
    else S.mask = spec;
    if (kind === 'stroke' && !st && !S.steps.length) toast('mask painted — now apply an effect');
    maskUI.redraw(); renderUI();
  },
  computeMask() {
    if (!S.env || !S.bytes) return null;
    const st = editedStep(), spec = st ? st.mask : S.mask;
    if (!maskActive(spec)) return null;
    const input = st ? (S.edit > 0 ? S.cache[S.edit - 1] : S.base) : S.bytes;
    const M = buildMask(spec, S.fmt === 'jpeg' ? null : input, S.env);
    return M ? { M, W: S.env.W, H: S.env.H } : null;
  },
  imageSize: () => (S.env ? { W: S.env.W, H: S.env.H } : null),
  isJpeg: () => S.fmt === 'jpeg',
  toast,
});
const variations = createVariations($('vover'), {
  nextBatchSeed: () => mixSeed(S.seed, 0xBEEF + S.counter++),
  make(mode, k, batch) {
    const r = mulberry32(mixSeed(batch, k + 1));
    const names = st => st.map(s => def(s.fx).name).join(' + ');
    if (mode === 'reseed' && S.steps.length) {
      const steps = cloneSteps(S.steps).map((s, i) => (def(s.fx).raw ? s : { ...s, seed: mixSeed(batch, k * 131 + i + 1) }));
      return { from: S.base, extra: steps, steps, label: 'reseed ' + (k + 1) };
    }
    if (mode === 'extend') {
      const extra = randomSteps(r, 1 + Math.floor(r() * 2), S.fmt, mixSeed(batch, 100 + k), S.sel, S.mask);
      return { from: S.bytes, extra, steps: [...cloneSteps(S.steps), ...extra], label: '+ ' + names(extra) };
    }
    const extra = randomSteps(r, 2 + Math.floor(r() * 3), S.fmt, mixSeed(batch, 200 + k), null);
    return { from: S.base, extra, steps: extra, label: names(extra) };
  },
  render: renderThumb,
  pick(c) { const from = firstDiff(S.steps, c.steps); pushUndo(); S.steps = cloneSteps(c.steps); stopEdit(false); schedule(from); toast('variation adopted'); },
}, (from, steps) => runSteps(from, steps, S.env));

// ---------- wiring ----------
$('ver').textContent = 'v' + VERSION;
$('rack').classList.add('locked');
syncFormatUI(); syncViewUI(); renderUI();

$('file').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
$('stLoad').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadRecipeText(await f.text()); });
const scopeEl = $('scope');
['dragenter', 'dragover'].forEach(ev => scopeEl.addEventListener(ev, e => { e.preventDefault(); scopeEl.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => scopeEl.addEventListener(ev, e => { e.preventDefault(); scopeEl.classList.remove('drag'); }));
scopeEl.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });

$('btnRandom').addEventListener('click', randomCorrupt);
$('btnVar').addEventListener('click', () => { if (S.base) variations.open(); });
$('btnUndo').addEventListener('click', undo);
$('btnRedo').addEventListener('click', redo);
$('btnReset').addEventListener('click', () => {
  if (!S.base) return;
  const viewDirty = JSON.stringify(S.view) !== JSON.stringify(VIEW_DEFAULT);
  if (!S.steps.length && !viewDirty && !S.sel && !maskActive(S.mask)) { toast('already at source'); return; }
  pushUndo();
  S.steps = []; S.sel = null; S.mask = emptyMask(); stopEdit(false); selection.set(null);
  if (viewDirty) { S.view = { ...VIEW_DEFAULT }; syncViewUI(); }
  schedule(0); toast('reset to source');
});
const setAB = on => { if (!S.base || S.ab === on) return; S.ab = on; scopeEl.classList.toggle('ab', on); renderMain(); };
$('btnAB').addEventListener('pointerdown', () => setAB(true));
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('btnAB').addEventListener(ev, () => setAB(false)));
$('btnPng').addEventListener('click', () => cv.toBlob(b => download(b, stem() + '-databend.png'), 'image/png'));
// ---------- animation: one step's parameter swept over frames ----------
async function renderFrames(pl, seq, w, h, push, cancelled) {
  const tracks = pl.tracks.filter(t => S.steps[t.step] && S.steps[t.step].fx === t.fx);
  if (!S.base || !tracks.length) throw new Error('nothing to animate');
  const steps = cloneSteps(S.steps), i0 = Math.min(...tracks.map(t => t.step));
  // steps before the first animated one never change: render them once
  const prefix = i0 === 0 ? S.base : (S.cache[i0 - 1] || runSteps(S.base, steps.slice(0, i0), S.env));
  const local = tracks.map(t => ({ ...t, step: t.step - i0 })), tail = steps.slice(i0);
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d'), tmp = document.createElement('canvas');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  const memo = new Map();   // ping-pong / hold revisit frames: reuse their bytes (up to ~150 MB)
  let memoBytes = 0;
  for (let k = 0; k < seq.length; k++) {
    if (cancelled()) return;
    const idx = seq[k];
    let bytes = memo.get(idx);
    if (!bytes) { bytes = runSteps(prefix, frameSteps(tail, local, idx, EFFECTS), S.env); if (pl.loop !== 'once' && memoBytes + bytes.length < 150e6) { memo.set(idx, bytes); memoBytes += bytes.length; } }
    const res = await decodeFor(bytes);
    if (res) {   // an undecodable frame repeats the last good one
      drawInto(tmp, res);
      g.imageSmoothingEnabled = w < tmp.width; g.imageSmoothingQuality = 'high';
      g.drawImage(tmp, 0, 0, w, h);
    }
    await push(out, k, seq.length);
    await new Promise(r => setTimeout(r, 0));
  }
}
const even = v => Math.max(2, v & ~1);
async function exportAnim(kind, o) {
  if (!S.base) { toast('load an image first'); return; }
  if (!S.steps.length) { toast('apply an effect first, then animate it'); return; }
  if (!animate.tracks().length) { toast('add an Animate track first'); return; }
  if (S.busy) { toast('an export is already running'); return; }
  let w = o ? o.w : cv.width, h = o ? o.h : cv.height;
  const cap = kind === 'gif' ? (o ? 1600 : 800) : 3840, s = Math.min(1, cap / Math.max(w, h));
  w = Math.round(w * s); h = Math.round(h * s);
  // MP4 at Max: pixel-double so H.264's half-resolution colour matches the image's own pixels
  const vq = $('anQ').value;
  if (kind === 'mp4' && QUALITY[vq] && QUALITY[vq].mp4x2 && Math.max(w, h) * 2 <= 4096 && w * h * 4 <= 8.9e6) { w *= 2; h *= 2; }
  if (kind !== 'gif') { w = even(w); h = even(h); }
  const pl = animate.plan();
  S.busy = true;
  try {
    let ok = null;
    const label = 'encoding ' + (kind === 'gif' ? 'GIF' : kind.toUpperCase());
    const produce = async push => { ok = await animate.run(label, w, h, push); };
    const blob = kind === 'gif' ? await recordGIF(w, h, pl.fps, produce) : await recordVideo(kind, w, h, pl.fps, produce, vq);
    if (!ok) { toast('export cancelled'); return; }
    download(blob, stem() + '-databend.' + kind);
    toast(kind.toUpperCase() + ' · ' + w + '×' + h + ' · ' + (blob.size / 1048576).toFixed(1) + ' MB');
  } catch (e) {
    console.warn(e); toast(kind.toUpperCase() + ' export failed: ' + e.message);
  } finally { S.busy = false; }
}

// the kit's Export panel: the result at a picked size (resampled with smoothing off, so the glitch pixels stay crisp)
window.databender = {
  pic,
  // a setup that hides the mask or the selection also puts the tool down
  setLevel() { if (!shows('mask') && maskUI.brush() !== 'off') maskUI.setBrush('off'); maskUI.redraw(); requestAnimationFrame(() => { pic.fit(); selection.place(); maskUI.redraw(); }); },
  loaded: () => !!S.base && !cv.hidden,
  size: () => [cv.width, cv.height],
  exportImage(o) {
    let out = cv;
    if (o.w !== cv.width || o.h !== cv.height) {
      out = document.createElement('canvas'); out.width = o.w; out.height = o.h;
      const g = out.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(cv, 0, 0, o.w, o.h);
    }
    out.toBlob(b => download(b, stem() + '-databend.' + o.ext), o.mime, o.quality);
  },
  exportAnim,
};

// ---------- shared image shelf (snicker02.github.io/shared/bridge.js) ----------
if (window.SnickerShelf) {
  window.SnickerShelf.mount({
    app: 'Databender',
    button: $('btnShelf'),
    onImage: file => handleFile(file),
    getImage: () => {
      if (!S.base) throw new Error('load an image first');
      return new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('encode failed'))), 'image/png'));
    },
    getMeta: () => ({ name: stem() + '-databend.png' }),
  });
} else {
  $('btnShelf').hidden = true;
}
$('btnRaw').addEventListener('click', () => {
  if (!S.bytes) return;
  if (S.fmt === 'jpeg') download(new Blob([S.jsafe ? sanitizeJPEG(S.bytes, S.env.scanStart) : S.bytes], { type: 'image/jpeg' }), stem() + '-databend.jpg');
  else download(new Blob([S.bytes], { type: 'image/bmp' }), stem() + '-databend.bmp');
});
$('btnBake').addEventListener('click', () => bakeResult());
$('btnOriginal').addEventListener('click', originalPhoto);
$('btn3D').addEventListener('click', () => { terrain.toggle(); selection.place(); });

$('stSave').addEventListener('click', saveRecipe);
$('stLooks').addEventListener('click', () => pic.openLooks());
$('stGrid').addEventListener('click', () => pic.openGrid(false));
$('stReseed').addEventListener('click', () => { if (!S.steps.length) return; pushUndo(); S.steps.forEach(s => { if (!def(s.fx).raw) s.seed = nextSeed(); }); schedule(0); toast('all steps reseeded'); });
$('stClear').addEventListener('click', () => { if (!S.steps.length) return; pushUndo(); S.steps = []; stopEdit(false); schedule(0); toast('stack cleared'); });

$('fmtSeg').addEventListener('click', async e => {
  const b = e.target.closest('[data-v]'); if (!b || b.dataset.v === S.fmt) return;
  pushUndo(); S.fmt = b.dataset.v; syncFormatUI();
  if (S.src) { await rebase(); const skipped = S.steps.filter(s => s.on && !stepActive(s, S.env)).length; toast(S.fmt.toUpperCase() + ' container' + (skipped ? ' · ' + skipped + ' pixel steps skipped' : '')); }
});
$('protect').addEventListener('change', e => { S.protect = e.target.checked; if (S.env) { S.env.protect = S.protect; S.cache = []; schedule(0); } });
$('jsafe').addEventListener('change', e => { S.jsafe = e.target.checked; renderMain(); });
$('jraw').addEventListener('change', e => { S.useRawJpeg = e.target.checked; rebase(); });
let jqT = 0;
$('jq').addEventListener('input', e => {
  S.jq = +e.target.value; $('jqV').textContent = S.jq;
  if (S.src && S.src.raw.jpeg && S.useRawJpeg) { S.useRawJpeg = false; $('jraw').checked = false; }
  clearTimeout(jqT); jqT = setTimeout(rebase, 160);
});
const viewCtl = (id, key, read, lab) => $(id).addEventListener('input', e => { S.view[key] = read(e.target); if (lab) $(lab).textContent = S.view[key]; renderMain(); });
viewCtl('dw', 'dw', t => +t.value, 'dwV');
viewCtl('dnudge', 'nudge', t => +t.value, 'dnV');
viewCtl('dpad', 'pad', t => t.checked);
viewCtl('dflip', 'flip', t => t.checked);
viewCtl('dfill', 'fill', t => t.checked);
viewCtl('trustdims', 'trustDims', t => t.checked);
$('dfmt').addEventListener('change', e => { S.view.fmt = e.target.value; renderMain(); });
$('dReset').addEventListener('click', () => { S.view = { ...VIEW_DEFAULT }; syncViewUI(); renderMain(); });

$('seed').addEventListener('input', e => { S.seed = (+e.target.value >>> 0) || 0; S.counter = 0; $('seedVal').textContent = S.seed; });
$('seedRnd').addEventListener('click', () => { S.seed = Math.floor(Math.random() * 1e6); S.counter = 0; $('seed').value = S.seed; $('seedVal').textContent = S.seed; });

$('gotoBtn').addEventListener('click', gotoOffset);
$('goto').addEventListener('keydown', e => { if (e.key === 'Enter') gotoOffset(); });
function gotoOffset() { const v = parseInt(($('goto').value || '').replace(/[^0-9a-fA-F]/g, ''), 16); if (!isNaN(v)) hex.goto(v); }
$('jumpPix').addEventListener('click', () => { if (S.env) hex.goto(S.fmt === 'jpeg' ? S.env.scanStart : S.env.off); });

const typing = t => t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && /^(text|number|search)$/.test(t.type)));
window.addEventListener('keydown', e => {
  if (typing(e.target)) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod || e.altKey) return;
  if (!$('vover').hidden || pic.gallery.isOpen || pic.grid.isOpen) return;
  if ('bxi[]'.includes(k) && !shows('mask')) return;
  if (document.body.classList.contains('sk-simple') && (k === 'r' || k === 'v')) { k === 'r' ? pic.surprise() : pic.openGrid(true); return; }
  if (k === 'b' && S.base) maskUI.toggleBrush();
  else if (k === 'x' && S.base) maskUI.swapPaintErase();
  else if (k === 'i' && S.base) maskUI.startPick();
  else if (e.key === '[' && S.base) maskUI.grow(0.8);
  else if (e.key === ']' && S.base) maskUI.grow(1.25);
  else if (k === 'r' && S.base) randomCorrupt();
  else if (k === 'v' && S.base && $('vover').hidden) variations.open();
  else if (e.key === '\\' && !e.repeat) setAB(true);
  else if (e.key === 'Escape') { if (animate.stopPreview()) return; if (maskUI.cancelPick()) return; if (S.edit >= 0) stopEdit(); else if (S.sel) { S.sel = null; selection.set(null); renderUI(); } }
});
window.addEventListener('keyup', e => { if (e.key === '\\') setAB(false); });

// ── Mobile: pinned mini preview ─────────────────────────────────────────────
// On narrow screens the effects rack sits far below the image, so once the
// image scrolls out of view a small live copy stays in the corner. Tap it to
// jump back up.
(function miniPreview() {
  const scope = $('scope'), narrow = matchMedia('(max-width: 960px)');
  const mini = document.createElement('button');
  mini.id = 'miniPrev'; mini.type = 'button'; mini.hidden = true;
  mini.title = 'Back to image'; mini.setAttribute('aria-label', 'Scroll back to the image');
  const mc = document.createElement('canvas'), mctx = mc.getContext('2d');
  mini.appendChild(mc); document.body.appendChild(mini);
  let inView = true, timer = 0;
  const draw = () => {
    if (cv.hidden || cv.width < 2 || cv.height < 2) return;
    const s = 96 / Math.max(cv.width, cv.height);
    const w = Math.max(1, Math.round(cv.width * s)), h = Math.max(1, Math.round(cv.height * s));
    if (mc.width !== w || mc.height !== h) { mc.width = w; mc.height = h; }
    mctx.drawImage(cv, 0, 0, w, h);
  };
  const update = () => {
    const show = narrow.matches && !inView && !cv.hidden && !document.body.classList.contains('v3');
    mini.hidden = !show;
    clearInterval(timer);
    if (show) { draw(); timer = setInterval(draw, 300); }
  };
  new IntersectionObserver(es => { inView = es[es.length - 1].isIntersecting; update(); }, { threshold: 0.15 }).observe(scope);
  if (narrow.addEventListener) narrow.addEventListener('change', update);
  mini.addEventListener('click', () => scope.scrollIntoView({ behavior: 'smooth', block: 'start' }));
})();

