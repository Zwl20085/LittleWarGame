/**
 * Ogg Opus muxing (pure, RFC 3533 + RFC 7845), so the asset tool can wrap the raw Opus
 * packets that the browser's WebCodecs AudioEncoder produces into .ogg files that
 * decodeAudioData and <audio> play. No codec code here: packets come in already encoded.
 */

const CRC_TABLE = ((): Uint32Array => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** Ogg page CRC (polynomial 0x04c11db7, not reflected, initial 0). */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

/** Opus decoder delay the encoder adds (samples at 48 kHz) when none is reported. */
export const DEFAULT_PRE_SKIP = 312;

/** OpusHead identification header. */
export function opusHead(channels: number, inputRate: number, preSkip = DEFAULT_PRE_SKIP): Uint8Array {
  const b = new Uint8Array(19);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); // "OpusHead"
  const v = new DataView(b.buffer);
  b[8] = 1;
  b[9] = channels;
  v.setUint16(10, preSkip, true);
  v.setUint32(12, inputRate, true);
  v.setInt16(16, 0, true);
  b[18] = 0;
  return b;
}

/** OpusTags comment header with a vendor string and `KEY=value` comments. */
export function opusTags(vendor: string, comments: readonly string[]): Uint8Array {
  const enc = new TextEncoder();
  const vend = enc.encode(vendor);
  const cs = comments.map((c) => enc.encode(c));
  const size = 8 + 4 + vend.length + 4 + cs.reduce((n, c) => n + 4 + c.length, 0);
  const b = new Uint8Array(size);
  const v = new DataView(b.buffer);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73]); // "OpusTags"
  let o = 8;
  v.setUint32(o, vend.length, true);
  b.set(vend, o + 4);
  o += 4 + vend.length;
  v.setUint32(o, cs.length, true);
  o += 4;
  for (const c of cs) {
    v.setUint32(o, c.length, true);
    b.set(c, o + 4);
    o += 4 + c.length;
  }
  return b;
}

/** One Ogg page carrying whole packets (header type: 2 = first page, 4 = last page). */
export function oggPage(packets: readonly Uint8Array[], granule: bigint, serial: number, seq: number, headerType: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  if (lacing.length > 255) throw new Error('ogg page: too many segments');
  const body = packets.reduce((n, p) => n + p.length, 0);
  const b = new Uint8Array(27 + lacing.length + body);
  const v = new DataView(b.buffer);
  b.set([0x4f, 0x67, 0x67, 0x53]); // "OggS"
  b[4] = 0;
  b[5] = headerType;
  v.setBigUint64(6, granule, true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  v.setUint32(22, 0, true);
  b[26] = lacing.length;
  b.set(lacing, 27);
  let o = 27 + lacing.length;
  for (const p of packets) {
    b.set(p, o);
    o += p.length;
  }
  v.setUint32(22, oggCrc(b), true);
  return b;
}

/** Segments a packet needs on a page. */
const segs = (p: Uint8Array): number => Math.floor(p.length / 255) + 1;

/**
 * A complete Ogg Opus file from encoded packets. `frameSamples[i]` is the duration of
 * packet i at 48 kHz; the last page's granule is trimmed to the real length (+ pre-skip).
 */
export function muxOggOpus(packets: readonly Uint8Array[], frameSamples: readonly number[], opts: { channels: number; inputRate: number; totalSamples: number; preSkip?: number; serial?: number; tags?: readonly string[] }): Uint8Array {
  const serial = opts.serial ?? 0x4c57;
  const pre = opts.preSkip ?? DEFAULT_PRE_SKIP;
  const pages: Uint8Array[] = [oggPage([opusHead(opts.channels, opts.inputRate, pre)], 0n, serial, 0, 2), oggPage([opusTags('lwg-audio-tool', opts.tags ?? [])], 0n, serial, 1, 0)];
  let seq = 2;
  let granule = pre;
  let i = 0;
  const end = pre + opts.totalSamples;
  while (i < packets.length) {
    const group: Uint8Array[] = [];
    let n = 0;
    while (i < packets.length && n + segs(packets[i]) <= 255 && group.length < 50) {
      n += segs(packets[i]);
      granule += frameSamples[i];
      group.push(packets[i++]);
    }
    const last = i >= packets.length;
    pages.push(oggPage(group, BigInt(last ? Math.min(granule, end) : granule), serial, seq++, last ? 4 : 0));
  }
  const size = pages.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of pages) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
