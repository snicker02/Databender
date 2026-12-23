// Frame-exact video / GIF export. Frames are pushed one at a time (no real-time capture):
// WebCodecs VideoEncoder + engine/mux.js where available, MediaRecorder as a fallback, engine/gif.js for GIF.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { muxMP4, muxWebM } from '../engine/mux.js?v=3.13.0';
import { GifWriter } from '../engine/gif.js?v=3.13.0';

const CODECS = {
  mp4: ['avc1.640033', 'avc1.640028', 'avc1.4D4033', 'avc1.4D401F', 'avc1.42E01F'],   // High 5.1 … Baseline 3.1
  webm: ['vp09.00.41.08', 'vp09.00.10.08', 'vp8'],
  webm444: ['vp09.01.41.08.03', 'vp09.01.10.08.03'],   // VP9 profile 1: full-resolution colour (4:4:4)
};

// Glitched frames are close to noise and change almost completely from frame to frame, so a normal
// "web video" bitrate smears them. Constant-quality (quantizer) mode keeps every frame at a fixed
// quality whatever it costs; bits-per-pixel targets are the fallback where quantizer mode is missing.
// full444: WebM in VP9 4:4:4 (colour at full resolution; H.264 in browsers is always 4:2:0, which
// blurs the sharp colour edges glitch art is made of). mp4x2: the host doubles MP4 frames (nearest
// neighbour) so 4:2:0 colour lands back on the image's own pixels.
export const QUALITY = {
  standard: { avc: 30, vp9: 36, bpp: 0.4 },
  high: { avc: 20, vp9: 24, bpp: 1.0, full444: true },
  max: { avc: 12, vp9: 10, bpp: 1.6, full444: true, mp4x2: true },
};
const qOf = q => QUALITY[q] || QUALITY.high;

/** Best WebCodecs config for this kind, size and quality, or null. config.__q = per-frame quantizer, if any. */
export async function pickConfig(kind, w, h, fps, quality = 'high') {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const Q = qOf(quality);
  const bitrate = Math.round(Math.min(120e6, Math.max(2e6, w * h * fps * Q.bpp)));
  const list = kind === 'webm' && Q.full444 ? [...CODECS.webm444, ...CODECS.webm] : CODECS[kind];
  for (const codec of list) {
    const fam = codec.startsWith('avc') ? 'avc' : codec.startsWith('vp09') ? 'vp9' : null;
    const base = { codec, width: w, height: h, framerate: fps, latencyMode: 'quality', ...(fam === 'avc' ? { avc: { format: 'avc' } } : {}) };
    const tries = fam ? [{ ...base, bitrateMode: 'quantizer' }, { ...base, bitrate }] : [{ ...base, bitrate }];
    for (const config of tries) {
      try {
        const r = await VideoEncoder.isConfigSupported(config);
        if (r && r.supported) return config.bitrateMode === 'quantizer' ? { ...config, __q: { fam, value: Q[fam] } } : config;
      } catch { /* try the next */ }
    }
  }
  return null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * produce(push): the caller renders each frame onto a w×h canvas and awaits push(canvas).
 * Resolves to a Blob. kind: 'mp4' | 'webm'.
 */
export async function recordVideo(kind, w, h, fps, produce, quality = 'high') {
  const config = await pickConfig(kind, w, h, fps, quality);
  if (config) {
    const { __q, ...cfg } = config;
    return encodeWebCodecs(kind, cfg, __q, w, h, fps, produce);
  }
  return encodeMediaRecorder(kind, w, h, fps, produce, quality);
}

async function encodeWebCodecs(kind, config, q, w, h, fps, produce) {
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
    encoder.encode(frame, { keyFrame: k % gop === 0, ...(q ? { [q.fam]: { quantizer: q.value } } : {}) });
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

async function encodeMediaRecorder(kind, w, h, fps, produce, quality) {
  const types = kind === 'mp4' ? ['video/mp4;codecs=avc1', 'video/mp4'] : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = typeof MediaRecorder !== 'undefined' && types.find(t => MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error((kind === 'mp4' ? 'MP4' : 'WebM') + ' recording is not supported in this browser');
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), stream = cv.captureStream(0), track = stream.getVideoTracks()[0];
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.round(Math.min(100e6, Math.max(2e6, w * h * fps * qOf(quality).bpp))) });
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
