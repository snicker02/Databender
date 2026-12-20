// Mask panel + brush painting + eyedropper + rubylith overlay.
// The host owns the mask specs (new-step mask or the edited step's mask); this module edits copies.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { emptyMask, cloneMask, maskActive, keyActive, KEY_DEFAULT } from '../engine/mask.js?v=3.11.0';

/**
 * host: {
 *   getSpec() -> spec,                 // the mask being edited (never null)
 *   onChange(spec, kind),              // kind: 'controls' | 'stroke' | 'pick' | 'clear' | 'reset'
 *   computeMask() -> {M, W, H} | null, // effective mask for the overlay
 *   imageSize() -> {W, H} | null,      // working image size (null before an image is loaded)
 *   isJpeg() -> bool, toast(msg)
 * }
 */
export function createMaskUI(scope, cv, ov, ring, $, host) {
  const octx = ov.getContext('2d');
  let brush = 'off', size = 40, hard = 50, picking = false, stroke = null, lastPt = null, raf = 0;
  const hex = rgb => '#' + rgb.map(v => (v | 0).toString(16).padStart(2, '0')).join('');
  const unhex = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16));
  const RANGES = [['mTol', 'tol', '%'], ['mLo', 'lo', '%'], ['mHi', 'hi', '%'], ['mHue', 'hue', '°'], ['mHw', 'hw', '°'], ['mSmin', 'smin', '%'], ['mThr', 'thr', '%'], ['mSoft', 'soft', '%']];

  // ---------- controls ⇄ spec ----------
  function showRows() {
    const mode = $('mKey').value;
    document.querySelectorAll('#maskMod [data-mk]').forEach(el => {
      const ks = el.dataset.mk.split(' ');
      el.hidden = ks.includes('brush') ? brush === 'off' : !ks.includes(mode);
    });
    $('mHint').textContent = host.isJpeg() && mode !== 'none'
      ? 'JPEG mode: only the brush applies, by rows of the scan — color/brightness keys need the BMP container.'
      : 'New steps use this mask. Click a step in Stack to edit its own mask — painting then changes that step live.';
  }
  function setVal(id, v, unit) { $(id).value = v; $(id + 'V').textContent = v + unit; }
  function sync() {
    const m = host.getSpec(), k = { ...KEY_DEFAULT, ...m.key };
    $('mKey').value = k.mode; $('mColor').value = hex(k.rgb); $('mComb').value = m.comb; $('mInv').checked = !!m.inv;
    for (const [id, f, u] of RANGES) setVal(id, k[f], u);
    setVal('mFeather', m.feather || 0, ' px');
    showRows(); summary(); redraw();
  }
  function summary() {
    const m = host.getSpec(), parts = [];
    if (m.strokes && m.strokes.length) parts.push('brush');
    if (keyActive(m)) parts.push({ color: 'color', luma: 'brightness', hue: 'hue', sat: 'saturation', edges: 'edges' }[m.key.mode]);
    $('maskK').textContent = parts.length ? parts.join(' · ') + (m.inv ? ' · inverted' : '') : 'whole image';
  }
  function fromControls() {
    const m = cloneMask(host.getSpec()) || emptyMask();
    m.key.mode = $('mKey').value; m.key.rgb = unhex($('mColor').value);
    for (const [id, f] of RANGES) m.key[f] = +$(id).value;
    m.comb = $('mComb').value; m.inv = $('mInv').checked; m.feather = +$('mFeather').value;
    return m;
  }
  for (const [id, , u] of RANGES) $(id).addEventListener('input', () => { $(id + 'V').textContent = $(id).value + u; host.onChange(fromControls(), 'controls'); summary(); });
  $('mFeather').addEventListener('input', () => { $('mFeatherV').textContent = $('mFeather').value + ' px'; host.onChange(fromControls(), 'controls'); summary(); });
  ['mKey', 'mComb', 'mInv'].forEach(id => $(id).addEventListener('change', () => { showRows(); host.onChange(fromControls(), 'controls'); summary(); }));
  $('mColor').addEventListener('input', () => { if ($('mKey').value === 'none') { $('mKey').value = 'color'; showRows(); } host.onChange(fromControls(), 'controls'); summary(); });
  $('mShow').addEventListener('change', redraw);
  $('mBrush').addEventListener('change', () => setBrush($('mBrush').value, true));
  $('mSize').addEventListener('input', () => { size = +$('mSize').value; $('mSizeV').textContent = size + ' px'; });
  $('mHard').addEventListener('input', () => { hard = +$('mHard').value; $('mHardV').textContent = hard + '%'; });
  $('mPick').addEventListener('click', () => startPick());
  $('mClear').addEventListener('click', () => { const m = cloneMask(host.getSpec()); if (!m.strokes.length) return; m.strokes = []; host.onChange(m, 'clear'); summary(); });
  $('mReset').addEventListener('click', () => { host.onChange(emptyMask(), 'reset'); sync(); });

  function setBrush(v, fromSelect) {
    brush = v; if (!fromSelect) { $('mBrush').value = v; $('mBrush').dispatchEvent(new Event('change', { bubbles: true })); return; }
    picking = false; scope.classList.toggle('brushing', brush !== 'off'); scope.classList.remove('picking');
    if (brush === 'off') ring.hidden = true;
    showRows();
  }
  function setSize(v) { size = Math.max(2, Math.min(300, Math.round(v))); $('mSize').value = size; $('mSizeV').textContent = size + ' px'; $('mSize').dispatchEvent(new Event('change', { bubbles: true })); }
  function startPick() { if (!host.imageSize()) return; picking = true; scope.classList.add('picking'); host.toast('click the image to pick a color'); }

  // ---------- geometry ----------
  const norm = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  function place() {
    const r = cv.getBoundingClientRect(), s = scope.getBoundingClientRect();
    Object.assign(ov.style, { left: (r.left - s.left) + 'px', top: (r.top - s.top) + 'px', width: r.width + 'px', height: r.height + 'px' });
  }
  function moveRing(e) {
    const im = host.imageSize(); if (!im || brush === 'off' || cv.hidden) { ring.hidden = true; return; }
    const r = cv.getBoundingClientRect(), s = scope.getBoundingClientRect(), d = size * r.width / im.W;
    ring.hidden = false;
    Object.assign(ring.style, { width: d + 'px', height: d + 'px', left: (e.clientX - s.left - d / 2) + 'px', top: (e.clientY - s.top - d / 2) + 'px' });
    ring.classList.toggle('erase', brush === 'erase');
  }

  // ---------- overlay ----------
  function redraw() { if (!raf) raf = requestAnimationFrame(draw); }
  function draw() {
    raf = 0;
    const res = $('mShow').checked && !cv.hidden ? host.computeMask() : null;
    if (!res) { ov.hidden = true; return; }
    const { M, W, H } = res;
    if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
    const id = octx.createImageData(W, H), d = id.data;
    for (let j = 0; j < M.length; j++) { const a = (1 - Math.min(1, Math.max(0, M[j]))) * 150; if (a < 1) continue; const i = j * 4; d[i] = 255; d[i + 1] = 40; d[i + 2] = 80; d[i + 3] = a; }
    octx.putImageData(id, 0, 0);
    ov.hidden = false; place();
  }
  /** Instant preview of one dab while painting (the exact mask is recomputed on release). */
  function previewDab(x, y, W) {
    const r = Math.max(0.5, stroke.r * W), g = octx.createRadialGradient(x, y, 0, x, y, r), h = stroke.h;
    const col = stroke.m === 'erase' ? 'rgba(255,40,80,' : 'rgba(0,0,0,';
    g.addColorStop(0, col + '1)'); g.addColorStop(Math.min(0.999, h), col + '1)'); g.addColorStop(1, col + '0)');
    octx.globalCompositeOperation = stroke.m === 'erase' ? 'source-over' : 'destination-out';
    octx.globalAlpha = stroke.m === 'erase' ? 0.59 : 1;
    octx.fillStyle = g; octx.beginPath(); octx.arc(x, y, r, 0, 6.2832); octx.fill();
    octx.globalCompositeOperation = 'source-over'; octx.globalAlpha = 1;
  }

  // ---------- pointer: brush + eyedropper (capture phase, so the rectangle tool stays out of the way) ----------
  cv.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !host.imageSize()) return;
    if (picking) {
      e.preventDefault(); e.stopImmediatePropagation();
      const [nx, ny] = norm(e), x = Math.min(cv.width - 1, Math.max(0, Math.floor(nx * cv.width))), y = Math.min(cv.height - 1, Math.max(0, Math.floor(ny * cv.height)));
      const p = cv.getContext('2d').getImageData(x, y, 1, 1).data, m = cloneMask(host.getSpec());
      m.key.rgb = [p[0], p[1], p[2]]; if (m.key.mode !== 'color') m.key.mode = 'color';
      picking = false; scope.classList.remove('picking');
      host.onChange(m, 'pick'); sync(); host.toast('picked ' + hex(m.key.rgb));
      return;
    }
    if (brush === 'off') return;
    e.preventDefault(); e.stopImmediatePropagation();
    const im = host.imageSize(), [nx, ny] = norm(e);
    stroke = { m: brush, r: size / im.W, h: hard / 100, pts: [+nx.toFixed(5), +ny.toFixed(5)] }; lastPt = [nx, ny];
    try { cv.setPointerCapture(e.pointerId); } catch { /* pointer already gone (cancelled touch) — painting still works without capture */ }
    // first stroke on an empty mask: everything outside the brush becomes "untouched"
    if (ov.hidden && $('mShow').checked) {
      if (ov.width !== im.W || ov.height !== im.H) { ov.width = im.W; ov.height = im.H; }
      octx.clearRect(0, 0, im.W, im.H);
      if (brush === 'paint' && !maskActive(host.getSpec())) { octx.fillStyle = 'rgba(255,40,80,0.59)'; octx.fillRect(0, 0, im.W, im.H); }
      ov.hidden = false; place();
    }
    if (!ov.hidden) previewDab(nx * im.W, ny * im.H, im.W);
  }, true);
  cv.addEventListener('pointermove', e => {
    moveRing(e);
    if (!stroke) return;
    const im = host.imageSize(), [nx, ny] = norm(e), rpx = stroke.r * im.W;
    const dx = (nx - lastPt[0]) * im.W, dy = (ny - lastPt[1]) * im.H, L = Math.hypot(dx, dy);
    if (L < Math.max(1, rpx * 0.2)) return;
    if (!ov.hidden) { const n = Math.max(1, Math.ceil(L / Math.max(1, rpx * 0.3))); for (let j = 1; j <= n; j++) previewDab((lastPt[0] + (nx - lastPt[0]) * j / n) * im.W, (lastPt[1] + (ny - lastPt[1]) * j / n) * im.H, im.W); }
    stroke.pts.push(+nx.toFixed(5), +ny.toFixed(5)); lastPt = [nx, ny];
  }, true);
  const end = () => {
    if (!stroke) return;
    const m = cloneMask(host.getSpec()); m.strokes.push(stroke); stroke = null;
    host.onChange(m, 'stroke'); summary(); redraw();
  };
  cv.addEventListener('pointerup', end, true);
  cv.addEventListener('pointercancel', end, true);
  cv.addEventListener('pointerleave', () => { ring.hidden = true; });
  window.addEventListener('resize', () => { if (!ov.hidden) place(); });
  new ResizeObserver(() => { if (!ov.hidden) place(); }).observe(scope);

  showRows();
  return {
    sync, redraw, place, summary,
    capturing: () => brush !== 'off' || picking || !!stroke,
    brush: () => brush, setBrush: v => setBrush(v, false),
    toggleBrush() { setBrush(brush === 'off' ? 'paint' : 'off', false); host.toast(brush === 'off' ? 'brush off' : 'brush: paint'); },
    swapPaintErase() { if (brush === 'off') return; setBrush(brush === 'paint' ? 'erase' : 'paint', false); host.toast('brush: ' + brush); },
    grow(f) { setSize(size * f); host.toast('brush ' + size + ' px'); },
    startPick, cancelPick() { const was = picking; picking = false; scope.classList.remove('picking'); return was; },
  };
}
