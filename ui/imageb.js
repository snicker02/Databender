// Image B section: load a second picture (file, drop, shared shelf, or the current result),
// swap it with A, choose how it fits A's size. The host owns the state.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)

/**
 * host: {
 *   get() -> {img:{width,height,data}, name} | null,   fit() -> mode,
 *   loadFile(file), useResult(), swap(), clear(), setFit(mode), toast(msg)
 * }
 */
export function createImageB($, host) {
  const thumb = $('bThumb'), tctx = thumb.getContext('2d');

  function render() {
    const B = host.get();
    $('bName').textContent = B ? B.name + ' · ' + B.img.width + '×' + B.img.height : 'none — Combine effects use a mirrored copy of A';
    $('bK').textContent = B ? 'loaded' : 'empty';
    ['bSwap', 'bClear'].forEach(id => { $(id).disabled = !B; });
    $('bFit').value = host.fit();
    const tw = thumb.width, th = thumb.height;
    tctx.fillStyle = '#0d0f13'; tctx.fillRect(0, 0, tw, th);
    if (!B) { tctx.fillStyle = '#4a525d'; tctx.font = '12px ui-monospace, monospace'; tctx.textAlign = 'center'; tctx.fillText('drop an image here', tw / 2, th / 2 + 4); return; }
    const c = document.createElement('canvas'); c.width = B.img.width; c.height = B.img.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(B.img.data), B.img.width, B.img.height), 0, 0);
    const s = Math.min(tw / c.width, th / c.height), w = c.width * s, h = c.height * s;
    tctx.drawImage(c, (tw - w) / 2, (th - h) / 2, w, h);
  }

  $('bFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) host.loadFile(f); });
  $('bUse').addEventListener('click', () => host.useResult());
  $('bSwap').addEventListener('click', () => host.swap());
  $('bClear').addEventListener('click', () => host.clear());
  $('bFit').addEventListener('change', () => host.setFit($('bFit').value));
  ['dragenter', 'dragover'].forEach(ev => thumb.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); thumb.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => thumb.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); thumb.classList.remove('drag'); }));
  thumb.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) host.loadFile(f); });
  thumb.addEventListener('click', () => $('bFile').click());

  // ---- shared shelf picker ----
  const shelfBtn = $('bShelf');
  if (!window.SnickerShelf) shelfBtn.hidden = true;
  shelfBtn.addEventListener('click', async () => {
    const ov = $('bPick'), grid = ov.querySelector('.bgrid');
    let items = [];
    try { items = (await window.SnickerShelf.list()).filter(it => it.kind !== 'flame'); } catch (e) { host.toast('shelf unavailable: ' + e.message); return; }
    if (!items.length) { host.toast('the shelf is empty — send an image to it from any snicker02 app'); return; }
    grid.innerHTML = '';
    for (const it of items.slice(0, 60)) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btile'; b.title = (it.name || 'image') + (it.app ? ' · ' + it.app : '');
      const im = document.createElement('img'); if (it.thumb) im.src = URL.createObjectURL(it.thumb); b.appendChild(im);
      const lab = document.createElement('span'); lab.textContent = it.name || it.app || 'image'; b.appendChild(lab);
      b.addEventListener('click', async () => {
        ov.hidden = true;
        try { const f = await window.SnickerShelf.file(it.id); host.loadFile(f); } catch (e) { host.toast('could not read that shelf item: ' + e.message); }
      });
      grid.appendChild(b);
    }
    ov.hidden = false;
  });
  $('bPickClose').addEventListener('click', () => { $('bPick').hidden = true; });
  $('bPick').addEventListener('click', e => { if (e.target === $('bPick')) $('bPick').hidden = true; });

  render();
  return { render };
}
