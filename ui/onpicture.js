// Databender — the controls on the picture for Simple and My setup (kit-glue.js decides which show), the gallery of
// looks and the mutation grid. Every picture in them is the real thing: the full stack run on your photo, made smaller.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { h, buildBar, Gallery, MutationGrid, look, apart } from './simple.js?v=3.13.0';
import { Renderer } from './render.js?v=3.13.0';
import { LOOKS, PLAIN, lookSteps } from '../engine/looks.js?v=3.13.0';
import { evolveSteps, surpriseSteps } from '../engine/evolve.js?v=3.13.0';
import { cloneSteps } from '../engine/pipeline.js?v=3.13.0';

const $ = (id) => document.getElementById(id);
export const fileOf = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const spread = (l) => { let m = 0, v = 0; const q = l.px, N = q.length / 4; for (let i = 0; i < q.length; i += 4) { const y = (q[i] + q[i + 1] + q[i + 2]) / 765; m += y; v += y * y; } return Math.sqrt(Math.max(0, v / N - (m / N) ** 2)); };
const worth = (l) => l.mean > 0.05 && l.mean < 0.93 && l.hot < 0.75 && spread(l) > 0.05;   // neither nearly black, nor washed out, nor flat

/** app: { S, version, usePicture() (the built-in one), adopt(steps, bytes, msg), decodeFor, drawInto, setAB, toast } */
export class OnPicture {
  constructor(app) {
    this.app = app; this.rend = new Renderer(); this.made = new WeakMap(); this.busy = 0;
    const view = $('stage');
    const { bar, btn } = buildBar(view, [
      ['photo', 'photo', 'Photo', 'Use your own photo', () => { if (!app.S.src || !app.S.src.first) { $('file').click(); return; } this.stripEl.hidden = !this.stripEl.hidden; this.sync(); }],
      ['looks', 'pictures', 'Looks', 'Pick a look by its picture', () => this.openLooks()],
      ['more', 'more', 'More like this', 'See eight variations of this and pick the one you like', () => this.openGrid(true)],
      ['evolve', 'evolve', 'Evolve', 'Change this a little', () => this.evolve()],
      ['surprise', 'surprise', 'Surprise me', 'A brand-new look', () => this.surprise()],
      ['apply', 'apply', 'Apply', 'Make this picture your photo, and carry on from it', () => this.applyIt()],
      ['orig', 'eye', 'Before', 'Hold to see your photo without the effects', () => {}]
    ]);
    this.stripEl = h('div', { class: 'sb-strip', role: 'group', 'aria-label': 'Photo', hidden: true },
      h('button', { type: 'button', text: 'Choose a photo…', onclick: () => $('file').click() }), h('button', { type: 'button', text: 'Original photo', title: 'Go back to the photo you started from', onclick: () => this.original() }));
    this.bar = bar; this.btn = btn;
    const o = btn.orig, end = () => { app.setAB(false); o.classList.remove('on'); };
    o.addEventListener('pointerdown', (e) => { if (!app.S.base || e.button) return; try { o.setPointerCapture(e.pointerId); } catch { /* gone */ } o.classList.add('on'); app.setAB(true); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) o.addEventListener(t, end);
    o.addEventListener('contextmenu', (e) => e.preventDefault());
    o.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); app.setAB(true); } }); o.addEventListener('keyup', end);
    this.wait = h('div', { class: 'sb-wait', role: 'status', hidden: true, text: 'Working…' });
    this.start = h('div', { class: 'sb-start' }, h('b', { text: 'Start with a picture' }),
      h('div', {}, h('button', { type: 'button', class: 'go', text: 'Choose a photo…', onclick: () => $('file').click() }), h('button', { type: 'button', text: 'Use a sample', onclick: () => this.openLooks() })));
    view.append(this.stripEl, this.wait, this.start);
    this.gallery = new Gallery({ host: view, title: 'Looks', version: app.version, current: () => (this.now === app.S.steps ? this.current : null), onPick: (n) => this.pick(n),
      groups: () => Object.entries(LOOKS).map(([g, l]) => [g, Object.keys(l).map((n) => ({ key: n, name: n, file: fileOf(n) }))]) });
    const open = this.gallery.open.bind(this.gallery), close = this.gallery.close.bind(this.gallery);
    this.gallery.open = () => { open(); if (!app.S.src.builtIn || this.gallery.list.querySelector('canvas')) this.redraw(); };
    this.gallery.close = () => { close(); this.token = null; this.rend.drop(); };
    this.grid = new MutationGrid({ host: view, aspect: () => app.S.env.W / app.S.env.H, parent: () => this.mine(), breed: (p, s) => ({ steps: evolveSteps(p.steps, s, app.S.fmt) }),
      apply: (p) => { app.adopt(p.steps, this.made.get(p)); }, begin: () => { this.rend.drop(); }, end: () => { this.rend.drop(); this.home = null; }, frame: () => this.tiles() });
    // the picture fills the room there is
    this.fit = () => {
      const cv = $('cv'), sc = $('scope'); if (!this.inUse() || cv.hidden) { cv.style.width = cv.style.height = ''; return; }
      const cs = getComputedStyle(sc), w = sc.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), hh = sc.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), k = Math.min(w / cv.width, hh / cv.height, 3);
      if (k > 0) { cv.style.width = Math.round(cv.width * k) + 'px'; cv.style.height = Math.round(cv.height * k) + 'px'; }
    };
    new ResizeObserver(() => { this.fit(); app.place(); }).observe($('scope'));
  }
  inUse() { return document.body.matches('.sk-simple, .sk-mysetup'); }
  loaded() { this.start.hidden = true; this.sync(); }
  sync() { const s = this.app.S.src; if (!s || !s.first) this.stripEl.hidden = true; this.btn.photo.classList.toggle('on', !this.stripEl.hidden); }
  // Apply: this picture becomes the photo, ready for the next look
  applyIt() { this.job(async () => { if (await this.app.applyPicture()) { this.stripEl.hidden = false; this.sync(); } }); }
  original() { this.job(() => this.app.originalPhoto()); }
  async ready() { if (!this.app.S.base) await this.app.usePicture(); return !!this.app.S.base; }
  use() { const S = this.app.S; this.rend.use(S.base, S.env); }
  mine() { const S = this.app.S; if (!this.home || this.home.of !== S.steps) this.home = { steps: cloneSteps(S.steps), of: S.steps }; return this.home; }
  // Runs one thing at a time, and says so when it takes a moment
  async job(fn) {
    if (this.busy) return; this.busy = 1; const t = setTimeout(() => { this.wait.hidden = false; }, 250);
    try { if (await this.ready()) { this.use(); await fn(); } } catch (e) { if (e.message !== 'dropped') { console.error(e); this.app.toast('That did not work: ' + e.message); } } finally { clearTimeout(t); this.wait.hidden = true; this.busy = 0; }
  }
  // draws bytes small: the whole picture, or (cover) cut to the canvas's shape. The checks look at the same small picture.
  async draw(bytes, cv, cover) {
    const res = await this.app.decodeFor(bytes); if (!res) return false;
    const t = this.tmp || (this.tmp = h('canvas')); this.app.drawInto(t, res);
    const k = (cover ? Math.max : Math.min)(cv.width / t.width, cv.height / t.height), w = t.width * k, hh = t.height * k, g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); g.imageSmoothingQuality = 'high'; g.drawImage(t, (cv.width - w) / 2, (cv.height - hh) / 2, w, hh); return true;
  }
  async seen(bytes) { const c = this.probe || (this.probe = h('canvas', { width: 96, height: 96 })); return (await this.draw(bytes, c, true)) ? look(c) : null; }

  openLooks() { if (!this.gallery.isOpen) this.job(async () => this.gallery.open()); }
  async redraw() {   // the gallery's pictures from your own photo, the ones in sight first
    const me = this.token = {}, S = this.app.S, all = [...this.gallery.list.querySelectorAll('.sb-t')], box = this.gallery.list.getBoundingClientRect();
    const seen = (b) => { const r = b.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; }, order = [...all.filter(seen), ...all.filter((b) => !seen(b))];
    this.use(); this.left = order.length;
    await Promise.all(order.map(async (b) => {
      try {
        const bytes = await this.rend.run(lookSteps(b.dataset.key, S.env.W, S.env.H)); if (this.token !== me) return;
        const cv = h('canvas', { width: 240, height: 150 }); if (await this.draw(bytes, cv, true) && this.token === me) { const old = b.querySelector('img, canvas'); if (old) old.replaceWith(cv); else b.prepend(cv); }
      } catch (e) { if (e.message !== 'dropped') console.error(e); } finally { if (this.token === me) this.left--; }
    }));
  }
  pick(n) { this.job(async () => {
    const S = this.app.S, steps = lookSteps(n, S.env.W, S.env.H); await this.app.plainView(); this.use();
    this.app.adopt(steps, await this.rend.run(steps), n === PLAIN ? 'Your photo, untouched' : n); this.current = n; this.now = S.steps;
  }); }
  // tries a few and takes the first that shows something new
  async best(make, was, n = 7) {
    let steps, bytes, ok = null;
    for (let i = 0; i < n; i++) { const st = make(i), b = await this.rend.run(st), l = await this.seen(b); if (!l) continue; steps = st; bytes = b; if (worth(l) && apart(l, was) > 0.03) { ok = true; break; } }
    if (!bytes) throw new Error('no picture came out');
    return [steps, bytes, ok];
  }
  evolve() { this.job(async () => { const S = this.app.S, was = await this.seen(S.bytes); const [s, b] = await this.best((i) => evolveSteps(S.steps, 0.4 + i * 0.08, S.fmt), was); this.app.adopt(s, b); }); }
  surprise() { this.job(async () => { const S = this.app.S; await this.app.plainView(); this.use(); const was = await this.seen(S.base), [s, b] = await this.best(() => surpriseSteps(S.fmt), was); this.app.adopt(s, b); }); }
  openGrid(simple) { this.job(async () => { this.grid.open(simple); }); }
  tiles() {
    const g = this.grid, S = this.app.S, home = g.tiles.find((t) => t.mine); if (!home) return;
    if (this.on !== S.base) { this.on = S.base; } this.use();
    for (const t of home.seen ? g.tiles : [home]) {
      if (t.ready || !t.look || t.job === t.look) continue; if (this.rend.free < 1) return;
      const L = t.job = t.look;
      (async () => {
        try {
          const b = t.mine && S.bytes && this.home && this.home.of === S.steps ? S.bytes : await this.rend.run(L.steps); if (!g.isOpen || t.look !== L) return;
          this.made.set(L, b); const shown = await this.draw(b, t.cv), l = shown ? look(t.cv) : null; if (!g.isOpen || t.look !== L) return;
          if (t.mine) { t.seen = l || { px: [] }; g.ready(t); return; }
          if (t.tries < 4 && !(l && worth(l) && (!home.seen.px.length || apart(l, home.seen) > 0.025))) g.again(t); else g.ready(t);
        } catch (e) { if (e.message !== 'dropped') { console.error(e); if (t.look === L) { if (t.tries < 4) g.again(t); else g.ready(t); } } else if (t.look === L) t.job = null; }
      })();
    }
  }
}
