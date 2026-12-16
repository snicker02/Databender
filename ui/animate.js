// Animate section: sweep one parameter (or the seed) of one stack step over N frames,
// preview it in the view, export MP4 / WebM / GIF. The host renders frames and owns the stack.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { EFFECTS } from '../engine/effects.js';

/**
 * host: {
 *   steps() -> steps, editIndex() -> i, toast(msg),
 *   renderFrames(plan, w, h, push(canvas, k, n), isCancelled) -> Promise   (plan from this module)
 *   viewSize() -> [w, h], drawPreview(bitmap|null), export(kind, o?)
 * }
 */
export function createAnimate($, host) {
  let preview = null;     // { frames: ImageBitmap[], timer }
  const stepSel = $('anStep'), paramSel = $('anParam');

  const ranged = def => def.params.filter(q => q.t === 'range');
  function rebuild() {
    const steps = host.steps(), keep = stepSel.value, keepParam = paramSel.value;
    stepSel.innerHTML = '';
    steps.forEach((s, i) => { const d = EFFECTS[s.fx]; if (!d || d.raw) return; const o = document.createElement('option'); o.value = i; o.textContent = (i + 1) + ' · ' + d.name; stepSel.appendChild(o); });
    const has = stepSel.options.length > 0;
    ['anPreview', 'anMp4', 'anWebm', 'anGif'].forEach(id => { $(id).disabled = !has; });
    if (!has) { paramSel.innerHTML = '<option value="">—</option>'; delete paramSel.dataset.fx; $('anK').textContent = 'no steps'; info(); return; }
    const ei = host.editIndex(), want = ei >= 0 && stepSel.querySelector('option[value="' + ei + '"]') ? String(ei) : stepSel.querySelector('option[value="' + keep + '"]') ? keep : stepSel.options[stepSel.options.length - 1].value;
    if (stepSel.value !== want) { stepSel.value = want; fillParams(); }
    else if (!paramSel.options.length || paramSel.dataset.fx !== steps[+want].fx) fillParams();
    else if (keepParam) paramSel.value = keepParam;
    info();
  }
  function fillParams() {
    const st = host.steps()[+stepSel.value]; if (!st) return;
    const def = EFFECTS[st.fx]; paramSel.innerHTML = ''; paramSel.dataset.fx = st.fx;
    for (const q of ranged(def)) { const o = document.createElement('option'); o.value = q.k; o.textContent = q.label; paramSel.appendChild(o); }
    const so = document.createElement('option'); so.value = '@seed'; so.textContent = 'Seed (reroll each frame)'; paramSel.appendChild(so);
    paramSel.value = ranged(def).some(q => q.k === 'frames') ? 'frames' : (ranged(def)[0] ? ranged(def)[0].k : '@seed');
    defaults();
  }
  function defaults() {
    const st = host.steps()[+stepSel.value]; if (!st) return;
    const q = EFFECTS[st.fx].params.find(x => x.k === paramSel.value);
    const seed = paramSel.value === '@seed';
    $('anRange').hidden = seed;
    if (q) {
      // mosh build-up: Frames from 1 to the step's own value; anything else sweeps its full range
      const from = q.k === 'frames' ? Math.max(q.min, 1) : q.min, to = q.k === 'frames' ? st.p[q.k] : q.max;
      $('anFrom').value = from; $('anTo').value = to; $('anFrom').step = $('anTo').step = q.step || 1;
      $('anFrom').min = $('anTo').min = q.min; $('anFrom').max = $('anTo').max = q.max;
      if (q.k === 'frames') { const n = Math.max(2, Math.min(120, to - from + 1)); $('anN').value = n; $('anNV').textContent = n; }
    }
    info();
  }
  function plan() {
    const i = +stepSel.value, k = paramSel.value, n = +$('anN').value;
    const from = +$('anFrom').value, to = +$('anTo').value;
    return { step: i, param: k, from, to, n, fps: +$('anFps').value, loop: $('anLoop').value, ease: $('anEase').value };
  }
  /** Frame k of the sequence → the parameter value (or a seed index). */
  function sequence(pl) {
    const idx = [...Array(pl.n).keys()];
    if (pl.loop === 'pingpong' && pl.n > 2) for (let k = pl.n - 2; k >= 1; k--) idx.push(k);
    if (pl.loop === 'hold') for (let k = 0; k < pl.fps; k++) idx.push(pl.n - 1);
    return idx;
  }
  function info() {
    const pl = plan(), frames = stepSel.options.length ? sequence(pl).length : 0;
    $('anInfo').textContent = frames ? frames + ' frames · ' + (frames / pl.fps).toFixed(1) + ' s at ' + pl.fps + ' fps' : 'Apply an effect first — then sweep one of its settings over time.';
    $('anK').textContent = frames ? (paramSel.value === 'frames' ? 'mosh build-up' : paramSel.selectedOptions[0] ? paramSel.selectedOptions[0].textContent.toLowerCase() : '') : 'no steps';
  }

  stepSel.addEventListener('change', fillParams);
  paramSel.addEventListener('change', defaults);
  ['anFrom', 'anTo'].forEach(id => $(id).addEventListener('input', info));
  $('anN').addEventListener('input', () => { $('anNV').textContent = $('anN').value; info(); });
  $('anFps').addEventListener('input', () => { $('anFpsV').textContent = $('anFps').value; info(); });
  ['anLoop', 'anEase'].forEach(id => $(id).addEventListener('change', info));

  // ---- progress / cancel ----
  let cancelled = false;
  const prog = (text, f) => { $('anProg').hidden = false; $('anProgT').textContent = text; $('anProgB').style.width = Math.round(f * 100) + '%'; };
  const progDone = () => { $('anProg').hidden = true; };
  $('anCancel').addEventListener('click', () => { cancelled = true; });

  async function run(label, w, h, consume) {
    stopPreview(); cancelled = false;
    const pl = plan(), seq = sequence(pl);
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

  return { rebuild, plan, sequence, run, stopPreview, previewing: () => !!preview };
}
