/* Databender on snicker-kit, the shared snicker02 desktop controls (loaded from the site root).
   The image column (scope, file info, the action bar, terrain view and raw feed) is the kit's view; the Stack,
   Container, Seed and every effect module become kit sections (floating palettes on desktop, tabs on phones).
   The kit turns their sliders, toggles, selects and colors into compact fields that drive the original inputs,
   so main.js and ui/*.js keep working. The kit's top bar drives Load, Random, Undo / Redo, Reset, Shelf, Export.
   MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
const $ = (id) => document.getElementById(id);
if (!window.SnickerKit) {
  document.body.insertAdjacentHTML('afterbegin', '<p style="padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load from snicker02.github.io.</p>');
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
  const D = window.databender;
  const kit = window.SnickerKit.create({
    app: 'Databender', version: '3.11.0',
    viewer: document.querySelector('.leftcol'),
    sections,
    presets: false,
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
}
