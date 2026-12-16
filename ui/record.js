// Frame-exact video / GIF export. Frames are pushed one at a time (no real-time capture):
// WebCodecs VideoEncoder + engine/mux.js where available, MediaRecorder as a fallback, engine/gif.js for GIF.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { muxMP4, muxWebM } from '../engine/mux.js';
import { GifWriter } from '../engine/gif.js';

const CODECS = {
  mp4: ['avc1.640033', 'avc1.640028', 'avc1.4D4033', 'avc1.4D401F', 'avc1.42E01F'],   // High 5.1 … Baseline 3.1
  webm: ['vp09.00.41.08', 'vp09.00.10.08', 'vp8'],
};

/** Best WebCodecs config for this kind and size, or null. */
export async function pickConfig(kind, w, h, fps) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const bitrate = Math.round(Math.min(60e6, Math.max(2e6, w * h * fps * 0.25)));
  for (const codec of CODECS[kind]) {
    const config = { codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality', ...(codec.startsWith('avc') ? { avc: { format: 'avc' } } : {}) };
    try { const r = await VideoEncoder.isConfigSupported(config); if (r && r.supported) return config; } catch { /* try the next */ }
  }
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * produce(push): the caller renders each frame onto a w×h canvas and awaits push(canvas).
 * Resolves to a Blob. kind: 'mp4' | 'webm'.
 */
export async function recordVideo(kind, w, h, fps, produce) {
  const config = await pickConfig(kind, w, h, fps);
  if (config) return encodeWebCodecs(kind, config, w, h, fps, produce);
  return encodeMediaRecorder(kind, w, h, fps, produce);
}

async function encodeWebCodecs(kind, config, w, h, fps, produce) {
  const chunks = []; let avcC = null, failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
      chunks.push({ data: d, key: chunk.type === 'key', ts: chunk.timestamp });
      const dc = meta && meta.decoderConfig;
      if (dc && dc.description && !avcC) { const x = dc.description; avcC = x instanceof ArrayBuffer ? new Uint8Array(x.slice(0)) : new Uint8Array(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)); }
    },
    error: e => { failure = e; },
  });
  encoder.configure(config);
  const gop = Math.max(1, Math.round(fps * 2));
  let k = 0;
  await produce(async canvas => {
    if (failure) throw failure;
    const frame = new VideoFrame(canvas, { timestamp: Math.round(k * 1e6 / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(frame, { keyFrame: k % gop === 0 });
    frame.close(); k++;
    while (encoder.encodeQueueSize > 4) await sleep(4);
  });
  await encoder.flush(); encoder.close();
  if (failure) throw failure;
  for (let i = 1; i < chunks.length; i++) if (chunks[i].ts < chunks[i - 1].ts) throw new Error('encoder reordered frames');
  const bytes = kind === 'mp4'
    ? muxMP4(chunks, { width: w, height: h, fps, avcC: avcC || new Uint8Array(0) })
    : muxWebM(chunks, { width: w, height: h, fps, codec: config.codec === 'vp8' ? 'V_VP8' : 'V_VP9' });
  return new Blob([bytes], { type: kind === 'mp4' ? 'video/mp4' : 'video/webm' });
}

async function encodeMediaRecorder(kind, w, h, fps, produce) {
  const types = kind === 'mp4' ? ['video/mp4;codecs=avc1', 'video/mp4'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = typeof MediaRecorder !== 'undefined' && types.find(t => MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error((kind === 'mp4' ? 'MP4' : 'WebM') + ' recording is not supported in this browser');
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), stream = cv.captureStream(0), track = stream.getVideoTracks()[0];
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.round(Math.min(40e6, Math.max(2e6, w * h * fps * 0.2))) });
  const parts = []; rec.ondataavailable = e => { if (e.data && e.data.size) parts.push(e.data); };
  const done = new Promise(r => { rec.onstop = r; });
  rec.start();
  await produce(async canvas => { g.drawImage(canvas, 0, 0); if (track.requestFrame) track.requestFrame(); await sleep(1000 / fps); });
  await sleep(1000 / fps); rec.stop(); await done;
  return new Blob(parts, { type: mimeType.split(';')[0] });
}

/** Animated GIF (loops forever). */
export async function recordGIF(w, h, fps, produce) {
  const gif = new GifWriter(w, h, { loop: 0 });
  await produce(async canvas => { gif.addFrame(canvas.getContext('2d').getImageData(0, 0, w, h).data, 100 / fps); await sleep(0); });
  return new Blob([gif.finish()], { type: 'image/gif' });
}
