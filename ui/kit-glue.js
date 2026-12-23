/* Databender on snicker-kit, the snicker02 desktop controls (kit/: Databender's own copy, with the Simple / My setup /
   Full setups).
   The image column (scope, file info, the action bar, terrain view and raw feed) is the kit's view; the Stack,
   Container, Seed and every effect module become kit sections (floating palettes on desktop, tabs on phones).
   The kit turns their sliders, toggles, selects and colors into compact fields that drive the original inputs,
   so main.js and ui/*.js keep working. The kit's top bar drives Load, Random, Undo / Redo, Reset, Shelf, Export.
   MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
import { lookNames } from '../engine/looks.js?v=3.13.0';
const $ = (id) => document.getElementById(id);
if (!window.SnickerKit) {
  document.body.insertAdjacentHTML('afterbegin', '<p style="padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load.</p>');
} else {
  const nameOf = (d) => {
    const sum = d.querySelector(':scope > summary');
    const t = sum ? [...sum.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim() : '';
    return t || 'Section';
  };
  const ICONS = { Stack: 'layers', Mask: 'brush', 'Image B': 'swap', Animate: 'anim', Container: 'render', Seed: 'random', Combine: 'layers', Sensor: 'camera', Analog: 'strip', Feedback: 'lens', Screen: 'full' };
  const sections = [...document.querySelectorAll('#rack > details.mod, #fxRack > details.mod')].map((d, i) => {
    const t = nameOf(d);
    return { id: d.id || 'm' + i, title: t === 'Image B' ? t : t.charAt(0) + t.slice(1).toLowerCase(), icon: ICONS[t] || (i > 2 ? 'warp' : 'dot'), el: d };
  });
  const D = window.databender, B = D.pic.btn;
  // Name what's in the sections for the setups: each effect is one item, and so is each row of buttons or custom list.
  // Sliders, lists and ticks elsewhere are items by themselves.
  document.querySelectorAll('#fxRack .fx').forEach((n) => { n.dataset.item = 'fx.' + n.dataset.fx; n.dataset.itemLabel = n.querySelector('.fxname').textContent; });
  const name = (n, id, label) => { n.dataset.item = id; n.dataset.itemLabel = label; };
  name($('stack'), 'stack', 'List of steps'); name(document.querySelector('#maskMod > .modbody'), 'mask', 'All of Mask');   // its settings come and go with the two lists in it
   name($('anTracks'), 'an.tracks', 'Tracks'); name($('bThumb'), 'b.picture', 'Image B picture'); name($('fmtSeg').parentElement, 'fmt', 'BMP or JPEG'); name($('seed').closest('.ctl'), 'seed', 'Seed');
  document.querySelectorAll('#rack > details.mod .row').forEach((r) => {
    const b = [...r.querySelectorAll('button, .filebtn')]; if (!b.length || r.querySelector('select, input[type=checkbox], input[type=number]') || r.closest('[data-item]')) return;
    name(r, 'b.' + (b[0].id || b[0].querySelector('input').id), b.map((x) => x.textContent.replace(/[…▶■⌖+]/g, '').trim()).join(', '));
  });
  const on = 'On the picture', under = 'Under the picture';
  const levels = {
    simple: ['top.undo', 'top.export', 'bar.photo', 'bar.looks', 'bar.more', 'bar.evolve', 'bar.surprise', 'bar.apply', 'bar.orig'],
    labels: { export: 'Save' },
    save: (kit) => { if (!D.loaded()) { kit.toast('Choose a picture first'); return; } const [w, h] = D.size(); D.exportImage({ w, h, ext: 'png', mime: 'image/png' }); kit.toast('Saved ' + w + ' × ' + h); },
    items: [
      { id: 'bar.photo', label: 'Photo', group: on, tip: 'Use your own photo', els: [B.photo] },
      { id: 'bar.looks', label: 'Looks', group: on, tip: 'Every look as a picture', els: [B.looks] },
      { id: 'bar.more', label: 'More like this', group: on, tip: 'Eight variations to pick from', els: [B.more] },
      { id: 'bar.evolve', label: 'Evolve', group: on, tip: 'Change it a little', els: [B.evolve] },
      { id: 'bar.surprise', label: 'Surprise me', group: on, tip: 'A brand-new look', els: [B.surprise] },
      { id: 'bar.apply', label: 'Apply', group: on, tip: 'The picture becomes your photo; Photo has the way back', els: [B.apply] },
      { id: 'bar.orig', label: 'Before', group: on, tip: 'Hold to see the photo without the effects', els: [B.orig] },
      { id: 'pic.sel', label: 'Select by dragging', group: on, tip: 'Drag a box to glitch only that part', els: [$('selhint'), $('selbox')] },
      { id: 'pic.meta', label: 'File info', group: under, tip: 'Size, format and bytes changed', els: [$('meta')] },
      { id: 'pic.var', label: 'Variations', group: under, tip: 'The 3 × 3 grid: extend, reseed or start fresh', els: [$('btnVar')] },
      { id: 'pic.ab', label: 'Hold: source', group: under, els: [$('btnAB')] },
      { id: 'pic.raw', label: 'Save .bmp', group: under, tip: 'The real corrupted file', els: [$('btnRaw')] },
      { id: 'pic.bake', label: 'Bake', group: under, tip: 'The result becomes the new source', els: [$('btnBake')] },
      { id: 'pic.original', label: 'Original photo', group: under, tip: 'Back to the picture you loaded', els: [$('btnOriginal')] },
      { id: 'pic.3d', label: '3D terrain', group: under, els: [$('btn3D')] },
      { id: 'pic.hex', label: 'Raw feed', group: under, tip: 'The bytes, to edit by hand', els: [$('hexwrap')] }
    ],
    note: false,   // most looks use effects that are hidden: "hidden in use" would always be on
    onChange: () => { if (document.body.classList.contains('v3') && document.body.classList.contains('sk-simple')) $('btn3D').click(); D.setLevel(); }
  };
  const kit = window.SnickerKit.create({
    app: 'Databender', version: '3.13.0', levels,
    viewer: $('stage'),
    sections,
    presets: lookNames().map((n) => ({ name: n, run: () => D.pic.pick(n) })), presetFiles: false,
    history: {
      undo: () => $('btnUndo').click(),
      redo: () => $('btnRedo').click(),
      state: () => ({ undo: !$('btnUndo').disabled, redo: !$('btnRedo').disabled }),
      keys: false   // main.js handles Ctrl+Z / Ctrl+Shift+Z itself
    },
    actions: {
      open: () => $('file').click(),
      random: () => $('btnRandom').click(),
      reset: () => $('btnReset').click(),
      shelf: window.SnickerShelf ? () => $('btnShelf').click() : null
    },
    export: {
      formats: ['png', 'jpg', 'webp'],
      source: () => (D && D.loaded() ? D.size() : null),
      run: (o) => {
        if (!D || !D.loaded()) { kit.toast('Load an image first'); return; }
        D.exportImage(o); kit.toast('Exported ' + o.w + ' × ' + o.h + ' ' + o.ext.toUpperCase());
      },
      extra: [
        { label: 'Animation MP4', icon: 'anim', run: (o) => (D && D.loaded() ? D.exportAnim('mp4', o) : kit.toast('Load an image first')) },
        { label: 'Animation WebM', icon: 'anim', run: (o) => (D && D.loaded() ? D.exportAnim('webm', o) : kit.toast('Load an image first')) },
        { label: 'Animated GIF', icon: 'anim', run: (o) => (D && D.loaded() ? D.exportAnim('gif', o) : kit.toast('Load an image first')) }
      ]
    },
    keys: [['B', 'Brush on / off (paint the mask)'], ['X', 'Brush: swap paint / erase'], ['[  ]', 'Brush size'], ['I', 'Pick a mask color from the image'], ['R', 'Corrupt (random)'], ['V', 'Variations'], ['\\ (hold)', 'See the source'], ['Esc', 'Clear the selection / stop editing a step']],
    about: 'Databends images by corrupting their raw bytes, as a real BMP or a real JPEG scan, with a non-destructive effect stack. Load an image, open effects from the list on the left and apply them; each becomes a step in Stack that you can click to edit live.'
  });
  ['btnUndo', 'btnRedo'].forEach((id) => new MutationObserver(() => kit.syncHistory()).observe($(id), { attributes: true, attributeFilter: ['disabled'] }));
  kit.syncHistory();
  // Load, Random, Undo / Redo, Reset, Save PNG and Shelf now live in the kit's top bar
  ['btnRandom', 'btnUndo', 'btnRedo', 'btnReset', 'btnPng', 'btnShelf'].forEach((id) => { $(id).style.display = 'none'; });
  $('file').closest('label').style.display = 'none';
  document.querySelector('body > header:not(.sk-top)').style.display = 'none';
  $('footer').style.display = 'none';
  document.querySelector('.layout').style.display = 'none';
  window.__kit = kit;
  D.setLevel();
}
