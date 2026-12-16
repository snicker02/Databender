// Minimal MP4 (H.264) and WebM (VP9 / VP8) muxers for WebCodecs output, no dependencies.
// chunks: [{ data: Uint8Array, key: bool }] in decode order, constant frame rate, no B-frames.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)

const enc = s => [...s].map(c => c.charCodeAt(0) & 255);
function cat(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const o = new Uint8Array(n); let k = 0;
  for (const p of parts) { o.set(p, k); k += p.length; }
  return o;
}
const U8 = a => (a instanceof Uint8Array ? a : Uint8Array.from(a));

// ---------------- MP4 ----------------
const u16 = v => [(v >> 8) & 255, v & 255];
const u32 = v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
function box(type, ...parts) { const body = cat(parts.map(U8)); return cat([U8(u32(8 + body.length)), U8(enc(type)), body]); }
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

/**
 * avcC: the decoderConfig.description from VideoEncoder (AVCDecoderConfigurationRecord).
 * Returns a complete .mp4 with moov before mdat (plays while downloading).
 */
export function muxMP4(chunks, { width, height, fps, avcC }) {
  const N = chunks.length, ts = Math.round(fps * 1000), delta = 1000, dur = N * delta, movieDur = Math.round(N * 1000 / fps);
  const sizes = chunks.map(c => c.data.length), keys = [];
  chunks.forEach((c, i) => { if (c.key) keys.push(i + 1); });
  const name = enc('Databender'), compressor = [name.length, ...name, ...new Array(31 - name.length).fill(0)];
  const avc1 = box('avc1', [0, 0, 0, 0, 0, 0], u16(1), u16(0), u16(0), new Array(12).fill(0), u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), u32(0), u16(1), compressor, u16(0x18), u16(0xFFFF), box('avcC', U8(avcC)));
  const stbl = mdatOffset => box('stbl',
    full('stsd', 0, 0, u32(1), avc1),
    full('stts', 0, 0, u32(1), u32(N), u32(delta)),
    full('stss', 0, 0, u32(keys.length), keys.flatMap(u32)),
    full('stsc', 0, 0, u32(1), u32(1), u32(N), u32(1)),
    full('stsz', 0, 0, u32(0), u32(N), sizes.flatMap(u32)),
    full('stco', 0, 0, u32(1), u32(mdatOffset)));
  const moov = mdatOffset => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieDur), u32(0x00010000), u16(0x0100), new Array(10).fill(0), MATRIX, new Array(24).fill(0), u32(2)),
    box('trak',
      full('tkhd', 0, 7, u32(0), u32(0), u32(1), u32(0), u32(movieDur), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16)),
      box('mdia',
        full('mdhd', 0, 0, u32(0), u32(0), u32(ts), u32(dur), u16(0x55C4), u16(0)),
        full('hdlr', 0, 0, u32(0), enc('vide'), new Array(12).fill(0), enc('VideoHandler'), [0]),
        box('minf',
          full('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)),
          box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          stbl(mdatOffset)))));
  const ftyp = box('ftyp', enc('isom'), u32(512), enc('isom'), enc('iso2'), enc('avc1'), enc('mp41'));
  const moovLen = moov(0).length;                            // stco offset doesn't change the box size
  const data = cat(chunks.map(c => c.data));
  return cat([ftyp, moov(ftyp.length + moovLen + 8), U8(u32(8 + data.length)), U8(enc('mdat')), data]);
}

// ---------------- WebM (Matroska) ----------------
function idBytes(id) { const o = []; while (id > 0) { o.unshift(id & 255); id = Math.floor(id / 256); } return o; }
function sizeVint(n) {
  for (let len = 1; len <= 8; len++) {
    if (n < 2 ** (7 * len) - 1) {
      const o = new Array(len); let v = n;
      for (let i = len - 1; i >= 0; i--) { o[i] = v % 256; v = Math.floor(v / 256); }
      o[0] |= 1 << (8 - len); return o;
    }
  }
  throw new Error('EBML size too large');
}
function el(id, payload) { const p = U8(payload); return cat([U8(idBytes(id)), U8(sizeVint(p.length)), p]); }
const uint = v => { const o = []; do { o.unshift(v % 256); v = Math.floor(v / 256); } while (v > 0); return o; };
const f64 = v => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return b; };
const masterOf = (id, ...kids) => el(id, cat(kids));

/** codec: 'V_VP9' | 'V_VP8'. Clusters start at each key frame (and at least every 30 s). */
export function muxWebM(chunks, { width, height, fps, codec = 'V_VP9' }) {
  const N = chunks.length, frameMs = 1000 / fps, durMs = N * frameMs;
  const header = masterOf(0x1A45DFA3, el(0x4286, uint(1)), el(0x42F7, uint(1)), el(0x42F2, uint(4)), el(0x42F3, uint(8)),
    el(0x4282, enc('webm')), el(0x4287, uint(4)), el(0x4285, uint(2)));
  const info = masterOf(0x1549A966, el(0x2AD7B1, uint(1000000)), el(0x4489, f64(durMs)), el(0x4D80, enc('Databender')), el(0x5741, enc('Databender')));
  const tracks = masterOf(0x1654AE6B, masterOf(0xAE, el(0xD7, uint(1)), el(0x73C5, uint(1)), el(0x83, uint(1)), el(0x86, enc(codec)),
    el(0x9C, uint(0)), el(0x23E383, uint(Math.round(1e6 * frameMs))), masterOf(0xE0, el(0xB0, uint(width)), el(0xBA, uint(height)))));
  const clusters = [];
  let cur = null, start = 0;
  const close = () => { if (cur) clusters.push(masterOf(0x1F43B675, el(0xE7, uint(start)), ...cur)); };
  chunks.forEach((c, i) => {
    const t = Math.round(i * frameMs);
    if (!cur || c.key || t - start > 30000) { close(); cur = []; start = t; }
    const rel = t - start, head = [0x81, (rel >> 8) & 255, rel & 255, c.key ? 0x80 : 0];
    cur.push(el(0xA3, cat([U8(head), c.data])));
  });
  close();
  return cat([header, masterOf(0x18538067, info, tracks, ...clusters)]);
}
