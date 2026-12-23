// Runs stacks beside the page, for the gallery, the grid and trying things out.
// in: { env, base } once, then { id, steps }; out: { ready }, { id, bytes } or { id, error }
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { runSteps } from './pipeline.js?v=3.13.0';
let env = null, base = null;
addEventListener('message', (e) => {
  const d = e.data;
  if (d.env) { env = d.env; base = d.base; return; }
  try { let b = runSteps(base, d.steps, env); if (b === base || b.byteLength !== b.buffer.byteLength) b = b.slice(); postMessage({ id: d.id, bytes: b }, [b.buffer]); } catch (x) { postMessage({ id: d.id, error: String(x && x.message || x) }); }
});
postMessage({ ready: true });
