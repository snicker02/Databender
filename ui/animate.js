// Animate section: a list of tracks, each sweeping one setting (or the seed) of one stack step over a
// frame range. Tracks can overlap (several effects at once, or several settings of one step) or run one
// after another. Preview in the view; export MP4 / WebM / GIF. The host renders frames and owns the stack.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { EFFECTS } from '../engine/effects.js?v=3.10.0';
import { EASES, SEED, paramOf, sequence } from '../engine/anim.js?v=3.10.0';

/**
 * host: {
 *   steps() -> steps, editIndex() -> i, toast(msg),
 *   renderFrames(plan, seq, w, h, push(canvas, k, n), isCancelled) -> Promise,
 *   viewSize() -> [w, h], drawPreview(bitmap|null), export(kind)
 * }
 */
export function createAnimate($, host) {
  let tracks = [];        // { step, fx, param, from, to, ease, start, end, auto }
  let sig = null, lastN = +$('anN').value, preview = null;
  const list = $('anTracks');
  const N = () => +$('anN').value;
  const ranged = d => d.params.filter(q => q.t === 'range');
  const usable = () => host.steps().map((s, i) => ({ s, i, d: EFFECTS[s.fx] })).filter(x => x.d && !x.d.raw);
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  // ---------- track model ----------
  function setDefaults(tr) {
    const st = host.steps()[tr.step], q = paramOf(EFFECTS[tr.fx], tr.param);
    if (!q) { tr.from = 0; tr.to = 0; return; }
    if (q.k === 'frames') { tr.from = Math.max(q.min, 1); tr.to = st.p.frames; }
    else {
      const cur = st.p[q.k];
      tr.from = cur; tr.to = cur <= (q.min + q.max) / 2 ? q.max : q.min;
    }
    if (tr.from === tr.to) { tr.from = q.min; tr.to = q.max; }
  }
  function newTrack(i) {
    const st = host.steps()[i], d = EFFECTS[st.fx], r = ranged(d);
    const used = new Set(tracks.filter(t => t.step === i).map(t => t.param));
    const pick = (r.find(q => q.k === 'frames' && !used.has('frames')) || r.find(q => !used.has(q.k)) || {}).k || SEED;
    const tr = { step: i, fx: st.fx, param: pick, ease: 'linear', start: 0, end: N() - 1, auto: false };
    setDefaults(tr);
    return tr;
  }
  function setN(n) {
    n = Math.max(2, Math.min(120, n | 0));
    $('anN').value = n;
    $('anN').dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** Keep tracks valid as the stack changes; seed a default build-up track for a new step. */
  function rebuild() {
    const steps = host.steps(), s = steps.map(x => x.fx).join(',');
    if (s !== sig) {
      const grew = sig !== null && steps.length > (sig ? sig.split(',').length : 0);
      tracks = tracks.filter(tr => {
        if (steps[tr.step] && steps[tr.step].fx === tr.fx) return true;
        const j = steps.findIndex(x => x.fx === tr.fx);
        if (j >= 0) { tr.step = j; return true; }
        return false;
      });
      const u = usable();
      // an untouched default track moves to a newly applied step, but a mosh build-up stays put
      // unless the new step is a mosh too
      const last = u.length ? u[u.length - 1] : null;
      const moveAuto = grew && tracks.length === 1 && tracks[0].auto && last &&
        (tracks[0].param !== 'frames' || !!paramOf(last.d, 'frames'));
      if (last && (!tracks.length || moveAuto)) {
        const tr = newTrack(last.i); tr.auto = true; tracks = [tr];
        if (tr.param === 'frames') { setN(tr.to - tr.from + 1); tr.end = N() - 1; }
      }
      sig = s; render();
    } else {
      // an untouched build-up track follows its step's own Frames value
      const a = tracks.length === 1 && tracks[0].auto && tracks[0].param === 'frames' ? tracks[0] : null;
      if (a && steps[a.step] && steps[a.step].p.frames !== a.to) { a.to = steps[a.step].p.frames; setN(a.to - a.from + 1); a.end = N() - 1; render(); }
    }
    info();
  }

  // ---------- track list UI ----------
  function render() {
    list.innerHTML = '';
    const steps = host.steps(), u = usable();
    tracks.forEach((tr, ti) => {
      const card = el('div', 'antrack');
      const head = el('div', 'antr-row');
      const num = el('span', 'antr-n', String(ti + 1));
      const stepSel = el('select', 'antr-step'); stepSel.title = 'Step';
      for (const x of u) { const o = el('option', null, (x.i + 1) + ' · ' + x.d.name); o.value = x.i; stepSel.appendChild(o); }
      stepSel.value = tr.step;
      const del = el('button', 'antr-del', '×'); del.type = 'button'; del.title = 'Remove track';
      head.append(num, stepSel, del);

      const row2 = el('div', 'antr-row');
      const pSel = el('select', 'antr-param'); pSel.title = 'Setting to animate';
      for (const q of ranged(EFFECTS[tr.fx])) { const o = el('option', null, q.label); o.value = q.k; pSel.appendChild(o); }
      const so = el('option', null, 'Seed (reroll)'); so.value = SEED; pSel.appendChild(so);
      pSel.value = tr.param;
      const eSel = el('select', 'antr-ease'); eSel.title = 'Easing';
      for (const [v, l] of EASES) { const o = el('option', null, l); o.value = v; eSel.appendChild(o); }
      eSel.value = tr.ease; eSel.disabled = tr.param === SEED;
      row2.append(pSel, eSel);

      const q = paramOf(EFFECTS[tr.fx], tr.param);
      const numI = (cls, v, title) => { const i = el('input', cls); i.type = 'number'; i.value = v; i.title = title; return i; };
      const row3 = el('div', 'antr-row');
      const fromI = numI('antr-from', tr.from, 'Value at the track start'), toI = numI('antr-to', tr.to, 'Value at the track end');
      if (q) [fromI, toI].forEach(i => { i.min = q.min; i.max = q.max; i.step = q.step || 1; });
      row3.append(el('span', 'antr-l', 'value'), fromI, el('span', 'antr-l', '→'), toI);
      row3.hidden = !q;

      const row4 = el('div', 'antr-row');
      const sI = numI('antr-start', tr.start + 1, 'First frame of this track'), eI = numI('antr-end', tr.end + 1, 'Last frame of this track');
      [sI, eI].forEach(i => { i.min = 1; i.max = N(); i.step = 1; });
      row4.append(el('span', 'antr-l', 'frames'), sI, el('span', 'antr-l', '–'), eI);

      const bar = el('div', 'antr-bar'), fill = el('i'); bar.appendChild(fill);
      const n1 = Math.max(1, N() - 1);
      fill.style.left = (tr.start / n1 * 100) + '%';
      fill.style.width = Math.max(1, (tr.end - tr.start) / n1 * 100) + '%';
      card.append(head, row2, row3, row4, bar);
      list.appendChild(card);

      const touched = () => { tr.auto = false; info(); };
      stepSel.addEventListener('change', () => {
        tr.step = +stepSel.value; tr.fx = steps[tr.step].fx;
        tracks.splice(ti, 1); const nt = newTrack(tr.step); tracks.splice(ti, 0, tr);
        tr.param = nt.param; setDefaults(tr); touched(); render();
      });
      pSel.addEventListener('change', () => { tr.param = pSel.value; setDefaults(tr); touched(); render(); });
      eSel.addEventListener('change', () => { tr.ease = eSel.value; touched(); });
      const onNum = (inp, set) => inp.addEventListener('change', () => { const v = +inp.value; if (inp.value !== '' && !isNaN(v)) set(v); touched(); render(); });
      onNum(fromI, v => { tr.from = q ? Math.min(q.max, Math.max(q.min, v)) : v; });
      onNum(toI, v => { tr.to = q ? Math.min(q.max, Math.max(q.min, v)) : v; });
      onNum(sI, v => { tr.start = Math.min(N() - 1, Math.max(0, Math.round(v) - 1)); if (tr.end < tr.start) tr.end = tr.start; });
      onNum(eI, v => { tr.end = Math.min(N() - 1, Math.max(0, Math.round(v) - 1)); if (tr.start > tr.end) tr.start = tr.end; });
      del.addEventListener('click', () => { tracks.splice(ti, 1); render(); info(); });
    });
    $('anAdd').disabled = !u.length;
  }

  $('anAdd').addEventListener('click', () => {
    const u = usable();
    if (!u.length) { host.toast('apply an effect first'); return; }
    const ei = host.editIndex(), have = new Set(tracks.map(t => t.step));
    const target = u.some(x => x.i === ei) ? ei : ([...u].reverse().find(x => !have.has(x.i)) || u[u.length - 1]).i;
    tracks.forEach(t => { t.auto = false; });
    tracks.push(newTrack(target)); render(); info();
  });

  function plan() {
    return { tracks: tracks.map(t => ({ ...t })), n: N(), fps: +$('anFps').value, loop: $('anLoop').value };
  }
  function info() {
    const has = tracks.length > 0;
    ['anPreview', 'anMp4', 'anWebm', 'anGif'].forEach(id => { $(id).disabled = !has; });
    if (!has) {
      $('anInfo').textContent = usable().length ? 'No tracks — + Add track to animate a setting.' : 'Apply an effect first — then sweep its settings over time.';
      $('anK').textContent = usable().length ? 'no tracks' : 'no steps';
      return;
    }
    const pl = plan(), frames = sequence(pl.n, pl.fps, pl.loop).length;
    $('anInfo').textContent = tracks.length + ' track' + (tracks.length > 1 ? 's' : '') + ' · ' + frames + ' frames · ' + (frames / pl.fps).toFixed(1) + ' s at ' + pl.fps + ' fps';
    const t0 = tracks[0];
    $('anK').textContent = tracks.length > 1 ? tracks.length + ' tracks' : t0.param === 'frames' ? 'mosh build-up' : t0.param === SEED ? 'seed' : (paramOf(EFFECTS[t0.fx], t0.param) || { label: '' }).label.toLowerCase();
  }

  $('anN').addEventListener('input', () => {
    const n = N(); $('anNV').textContent = n;
    if (n !== lastN) {
      for (const t of tracks) { if (t.end === lastN - 1) t.end = n - 1; t.end = Math.min(t.end, n - 1); t.start = Math.min(t.start, t.end); }
      lastN = n; render();
    }
    info();
  });
  $('anFps').addEventListener('input', () => { $('anFpsV').textContent = $('anFps').value; info(); });
  $('anLoop').addEventListener('change', info);

  // ---------- progress / cancel ----------
  let cancelled = false;
  const prog = (text, f) => { $('anProg').hidden = false; $('anProgT').textContent = text; $('anProgB').style.width = Math.round(f * 100) + '%'; };
  const progDone = () => { $('anProg').hidden = true; };
  $('anCancel').addEventListener('click', () => { cancelled = true; });

  async function run(label, w, h, consume) {
    stopPreview(); cancelled = false;
    const pl = plan(), seq = sequence(pl.n, pl.fps, pl.loop);
    try {
      await host.renderFrames(pl, seq, w, h, async (canvas, k, n) => { prog(label + ' · frame ' + (k + 1) + ' / ' + n, (k + 1) / n); await consume(canvas, k, n); }, () => cancelled);
      return cancelled ? null : pl;
    } finally { progDone(); }
  }

  async function startPreview() {
    const [w, h] = host.viewSize(), frames = [];
    const pl = await run('rendering preview', w, h, async canvas => { frames.push(await createImageBitmap(canvas)); });
    if (!pl || !frames.length) { frames.forEach(f => f.close && f.close()); return; }
    let k = 0;
    preview = { frames, timer: setInterval(() => { host.drawPreview(frames[k]); k = (k + 1) % frames.length; }, 1000 / pl.fps) };
    $('anPreview').hidden = true; $('anStop').hidden = false;
    host.toast('previewing ' + frames.length + ' frames — Stop (or Esc) to return');
  }
  function stopPreview() {
    if (!preview) return false;
    clearInterval(preview.timer); preview.frames.forEach(f => f.close && f.close()); preview = null;
    $('anPreview').hidden = false; $('anStop').hidden = true; host.drawPreview(null);
    return true;
  }
  $('anPreview').addEventListener('click', startPreview);
  $('anStop').addEventListener('click', stopPreview);
  $('anMp4').addEventListener('click', () => host.export('mp4'));
  $('anWebm').addEventListener('click', () => host.export('webm'));
  $('anGif').addEventListener('click', () => host.export('gif'));

  return { rebuild, plan, run, stopPreview, previewing: () => !!preview, tracks: () => tracks };
}
