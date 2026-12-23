// Stacks run beside the page by a couple of workers, so nothing freezes while pictures are made. Without workers they
// run on the page, one at a time.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { runSteps } from '../engine/pipeline.js?v=3.13.0';
export class Renderer {
  constructor(n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))) { this.size = n; this.ws = []; this.queue = []; this.id = 0; this.env = null; this.base = null; this.plain = typeof Worker === 'undefined'; }
  get free() { return this.plain ? (this.busy || this.queue.length ? 0 : 1) : this.size - this.ws.filter((w) => w.job).length - this.queue.length; }
  // the photo's bytes and size; the workers get them again only when they change
  use(base, env) { if (this.base === base && this.env === env && this.partner === env.partner) return; this.base = base; this.env = env; this.partner = env.partner; this.ws.forEach((w) => { w.fresh = false; }); }
  run(steps) { return new Promise((res, rej) => { this.queue.push({ steps: JSON.parse(JSON.stringify(steps)), res, rej, base: this.base, env: this.env }); this.pump(); }); }
  drop() { this.queue.splice(0).forEach((j) => j.rej(new Error('dropped'))); }
  make() {
    const w = new Worker(new URL('../engine/worker.js?v=3.13.0', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { const d = e.data; if (d.ready) { w.ready = true; return; } const j = w.job; if (!j || j.id !== d.id) return; w.job = null; if (d.error) j.rej(new Error(d.error)); else j.res(d.bytes); this.pump(); };
    w.onerror = (e) => {   // module workers aren't there in every browser: carry on without
      e.preventDefault(); const j = w.job; w.job = null; w.terminate(); this.ws = this.ws.filter((x) => x !== w);
      if (!w.ready) { this.plain = true; for (const x of this.ws) { if (x.job) { this.queue.unshift(x.job); x.job = null; } x.terminate(); } this.ws = []; if (j) this.queue.unshift(j); } else if (j) j.rej(new Error('stopped'));
      this.pump();
    };
    this.ws.push(w); return w;
  }
  pump() {
    if (!this.queue.length) return;
    if (this.plain) {
      if (this.busy) return; this.busy = true; const j = this.queue.shift();
      setTimeout(() => { try { const b = runSteps(j.base, j.steps, j.env); j.res(b); } catch (e) { j.rej(e); } this.busy = false; this.pump(); }, 0); return;
    }
    while (this.queue.length) {
      const w = this.ws.find((x) => !x.job) || (this.ws.length < this.size ? this.make() : null); if (!w) return;
      const j = this.queue.shift(); j.id = ++this.id; w.job = j;
      if (!w.fresh || w.base !== j.base || w.env !== j.env) { w.postMessage({ env: j.env, base: j.base }); w.fresh = true; w.base = j.base; w.env = j.env; }
      w.postMessage({ id: j.id, steps: j.steps });
    }
  }
}
