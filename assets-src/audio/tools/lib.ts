/**
 * Node-side helpers for the audio asset tools: WAV read/write (16-bit and 32-bit float), the
 * decode cache (raw files decoded and resampled to 48 kHz once by the browser tool, stored as
 * float WAV under assets-src/audio/raw/_cache/) and the Opus encoder (browser WebCodecs).
 * Raw downloads are data only: they are decoded, never executed.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';

export const RATE = 48000;
export const RAW = 'assets-src/audio/raw';
const CACHE = `${RAW}/_cache`;

export interface Pcm {
  readonly sr: number;
  readonly chs: Float32Array[];
}

/** 32-bit float or 16-bit PCM WAV (RIFF, fmt + data chunks). */
export function readWav(path: string): Pcm {
  const b = readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`not a WAV: ${path}`);
  let off = 12;
  let fmt = 1, ch = 1, sr = 44100, bits = 16;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const len = b.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = b.readUInt16LE(off + 8);
      ch = b.readUInt16LE(off + 10);
      sr = b.readUInt32LE(off + 12);
      bits = b.readUInt16LE(off + 22);
      if (fmt === 0xfffe) fmt = b.readUInt16LE(off + 32);
    } else if (id === 'data') {
      const bps = bits / 8;
      const n = Math.floor(Math.min(len, b.length - off - 8) / (bps * ch));
      const chs = Array.from({ length: ch }, () => new Float32Array(n));
      const d = off + 8;
      for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
        const p = d + (i * ch + c) * bps;
        chs[c][i] = fmt === 3 ? b.readFloatLE(p) : bits === 16 ? b.readInt16LE(p) / 32768 : bits === 24 ? b.readIntLE(p, 3) / 8388608 : b.readInt32LE(p) / 2147483648;
      }
      return { sr, chs };
    }
    off += 8 + len + (len & 1);
  }
  throw new Error(`no data chunk: ${path}`);
}

function header(n: number, ch: number, sr: number, bits: number, fmt: number): Buffer {
  const h = Buffer.alloc(44);
  const bytes = n * ch * (bits / 8);
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(fmt, 20); h.writeUInt16LE(ch, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * ch * (bits / 8), 28); h.writeUInt16LE(ch * (bits / 8), 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(bytes, 40);
  return h;
}

export function writeWav(path: string, p: Pcm, bits: 16 | 32 = 16): void {
  const n = p.chs[0].length;
  const ch = p.chs.length;
  const d = Buffer.alloc(n * ch * (bits / 8));
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const v = p.chs[c][i];
    if (bits === 32) d.writeFloatLE(v, (i * ch + c) * 4);
    else d.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), (i * ch + c) * 2);
  }
  writeFileSync(path, Buffer.concat([header(n, ch, p.sr, bits, bits === 32 ? 3 : 1), d]));
}

const f32 = (s: string): Float32Array => {
  const u = Buffer.from(s, 'base64');
  return new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength));
};
const b64 = (x: Float32Array): string => Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('base64');

/** One headless Chromium page on the prep tool (needs the render dev server on `port`). */
export class Tool {
  private constructor(private readonly browser: Browser, private readonly page: Page) {}

  static async open(port = 5291): Promise<Tool> {
    const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE });
    const page = await browser.newPage();
    await page.goto(`http://localhost:${port}/assets-src/audio/tools/prep.html`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForFunction(() => document.title === 'audio-prep-ready', null, { timeout: 120000 });
    return new Tool(browser, page);
  }

  /** Raw file (path under the repo) decoded at 48 kHz, cached as float WAV. */
  async decode(path: string): Promise<Pcm> {
    const key = createHash('sha1').update(path).digest('hex').slice(0, 16);
    const cached = `${CACHE}/${key}.wav`;
    if (existsSync(cached)) return readWav(cached);
    const data = readFileSync(path).toString('base64');
    const r = await this.page.evaluate((d) => (window as unknown as { audioPrep: { decodeBytes(d: string): Promise<{ rate: number; channels: string[] }> } }).audioPrep.decodeBytes(d), data);
    const pcm = { sr: r.rate, chs: r.channels.map(f32) };
    mkdirSync(CACHE, { recursive: true });
    writeWav(cached, pcm, 32);
    return pcm;
  }

  async encode(p: Pcm, bitrate: number, tags: readonly string[]): Promise<{ ogg: Buffer; lufs: number }> {
    const chans = p.chs.map(b64);
    const r = await this.page.evaluate(([c, br, t]) => (window as unknown as { audioPrep: { encodePcm(c: readonly string[], b: number, t: readonly string[]): Promise<{ oggB64: string; lufs: number }> } }).audioPrep.encodePcm(c, br, t), [chans, bitrate, [...tags]] as const);
    return { ogg: Buffer.from(r.oggB64, 'base64'), lufs: r.lufs };
  }

  /** A whole piece of music (raw file served by the dev server) as stereo Opus, with its loudness. */
  async track(path: string, bitrate: number, tags: readonly string[]): Promise<{ ogg: Buffer; seconds: number; lufs: number; loudest: number }> {
    const op = { mode: 'track', url: `/${path.split('/').map(encodeURIComponent).join('/')}`, stereo: true, peakDb: -1, highpass: 25, ride: true, bitrate, tags };
    const r = await this.page.evaluate((o) => (window as unknown as { audioPrep: { prep(o: unknown): Promise<{ oggB64: string; seconds: number; lufs: number; loudest: number }> } }).audioPrep.prep(o), op);
    return { ogg: Buffer.from(r.oggB64, 'base64'), seconds: r.seconds, lufs: r.lufs, loudest: r.loudest };
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}
