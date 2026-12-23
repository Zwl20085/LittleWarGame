import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sectionShape } from '../src/audio/form';
import { SOUND_IDS } from '../src/audio/recipes';
import { credits, validateManifest, type AudioManifest } from '../src/audio/samples/manifest';
import { muxOggOpus, oggCrc, oggPage } from '../src/audio/samples/ogg';
import { SampleBank } from '../src/audio/samples/sampleBank';
import { clipStats, cutTake, onsets, rideGain, sealLoop } from '../src/audio/samples/prepCore';

const SHIPPED = 'public/assets/audio/manifest.json';

const good = (): AudioManifest => ({
  version: 1,
  sounds: { rifleCrack: { family: 'rifles', gain: 1, loop: false, takes: [{ file: 'sfx/rifleCrack_0.ogg', gain: 1, perspective: 'close', source: 'S1' }] } },
  music: { match: [{ file: 'music/track_0.ogg', title: 'T', gain: 1, seconds: 60, source: 'S2' }] },
  sources: {
    S1: { title: 'a', author: 'x', licence: 'CC0-1.0', page: 'https://e/1', url: 'https://e/1.wav', fetched: '2026-12-21' },
    S2: { title: 'b', author: 'y', licence: 'CC-BY-4.0', page: 'https://e/2', url: 'https://e/2.mp3', fetched: '2026-12-21' },
  },
});

describe('recorded-audio manifest', () => {
  it('accepts a valid manifest', () => {
    expect(validateManifest(good(), SOUND_IDS)).toEqual([]);
  });

  it('rejects bad licences, unknown ids, unsafe paths, dangling sources and bad loops', () => {
    const m = JSON.parse(JSON.stringify(good()));
    m.sources.S1.licence = 'CC-BY-NC-4.0';
    m.sounds.notASound = m.sounds.rifleCrack;
    m.sounds.rifleCrack.takes[0].file = '../../etc/passwd.ogg';
    m.sounds.rifleCrack.takes.push({ file: 'sfx/x.ogg', gain: 1, perspective: 'close', source: 'S9', loopStart: 2, loopEnd: 1 });
    const p = validateManifest(m, SOUND_IDS).join('\n');
    expect(p).toMatch(/licence CC-BY-NC-4.0 not accepted/);
    expect(p).toMatch(/notASound: not a bank sound id/);
    expect(p).toMatch(/bad file path/);
    expect(p).toMatch(/unknown source/);
    expect(p).toMatch(/bad loop points/);
    expect(validateManifest(null, SOUND_IDS)).toEqual(['manifest is not an object']);
  });

  it('credits list attribution-required items first', () => {
    const c = credits(good());
    expect(c.indexOf('CC-BY-4.0')).toBeLessThan(c.indexOf('CC0-1.0'));
    expect(c).toMatch(/\| b \| y \| CC-BY-4.0 \| https:\/\/e\/2 \|/);
  });

  it('the shipped manifest is valid and every file exists', () => {
    if (!existsSync(SHIPPED)) return;
    const m = JSON.parse(readFileSync(SHIPPED, 'utf8')) as AudioManifest;
    expect(validateManifest(m, SOUND_IDS)).toEqual([]);
    let bytes = 0;
    for (const f of [...Object.values(m.sounds).flatMap((s) => s.takes.map((t) => t.file)), ...Object.values(m.music).flat().map((t) => t!.file)]) {
      const p = `public/assets/audio/${f}`;
      expect(existsSync(p), p).toBe(true);
      expect(readFileSync(p).subarray(0, 4).toString()).toBe('OggS');
      bytes += statSync(p).size;
    }
    expect(bytes).toBeLessThan(70e6);
  });
});

describe('no synthesised sound in a build with recordings', () => {
  it('every sound the game plays has recorded takes', () => {
    const m = JSON.parse(readFileSync(SHIPPED, 'utf8')) as AudioManifest;
    // `tracks` is the synth clatter under a synth engine only; `noise` is an instrument of the generated score.
    const synthOnly = SOUND_IDS.filter((id) => !m.sounds[id]);
    expect(synthOnly.sort()).toEqual(['noise', 'tracks']);
  });

  it('a sound with recordings is silent until they are decoded, never the synth', () => {
    const b = new SampleBank({} as BaseAudioContext);
    expect(b.expects('ricochet')).toBe(true);
    b.settled = true;
    expect(b.expects('ricochet')).toBe(false);
    b.manifest = good();
    expect(b.expects('rifleCrack')).toBe(true);
  });
});

describe('ogg opus muxer', () => {
  it('crc of the empty string is 0 and pages carry a valid crc', () => {
    expect(oggCrc(new Uint8Array(0))).toBe(0);
    const page = oggPage([new Uint8Array([1, 2, 3])], 960n, 7, 2, 0);
    const v = new DataView(page.buffer);
    const crc = v.getUint32(22, true);
    const copy = page.slice();
    new DataView(copy.buffer).setUint32(22, 0, true);
    expect(oggCrc(copy)).toBe(crc);
    expect(String.fromCharCode(...page.subarray(0, 4))).toBe('OggS');
  });

  it('muxes headers, packet pages and a trimmed final granule', () => {
    const packets = Array.from({ length: 120 }, (_, i) => new Uint8Array(300 + (i % 7)));
    const out = muxOggOpus(packets, packets.map(() => 960), { channels: 1, inputRate: 48000, totalSamples: 100000 });
    const pages: { type: number; granule: bigint }[] = [];
    let o = 0;
    while (o < out.length) {
      expect(String.fromCharCode(...out.subarray(o, o + 4))).toBe('OggS');
      const v = new DataView(out.buffer, o);
      const nseg = out[o + 26];
      let body = 0;
      for (let k = 0; k < nseg; k++) body += out[o + 27 + k];
      pages.push({ type: out[o + 5], granule: v.getBigUint64(6, true) });
      o += 27 + nseg + body;
    }
    expect(o).toBe(out.length);
    expect(pages[0].type).toBe(2);
    expect(String.fromCharCode(...out.subarray(28, 36))).toBe('OpusHead');
    expect(pages[pages.length - 1].type).toBe(4);
    expect(pages[pages.length - 1].granule).toBe(BigInt(312 + 100000));
  });
});

describe('asset tool signal helpers', () => {
  const sr = 8000;
  const clicks = (): Float32Array => {
    const x = new Float32Array(sr * 4);
    for (const t of [0.5, 1.7, 3.0]) for (let i = 0; i < 800; i++) x[Math.floor(t * sr) + i] = Math.sin(i * 0.7) * Math.exp(-i / 200) * 0.8;
    for (let i = 0; i < x.length; i++) x[i] += (((i * 7919) % 1000) / 1000 - 0.5) * 0.001;
    return x;
  };

  it('finds onsets and measures the floor', () => {
    const x = clicks();
    const on = onsets(x, sr);
    expect(on.length).toBe(3);
    expect(on[0]).toBeCloseTo(0.5, 1);
    const st = clipStats(x, sr);
    expect(st.clipped).toBe(0);
    expect(st.floorDb).toBeLessThan(-50);
  });

  it('counts real clipping, not single peaks', () => {
    const x = new Float32Array(1000);
    x[10] = 1;
    for (let i = 100; i < 110; i++) x[i] = 1;
    expect(clipStats(x, sr).clipped).toBe(10);
  });

  it('cuts a take that ends on its decay with faded edges', () => {
    const x = clicks();
    const t = cutTake(x, sr, 0.5, 1.7, 2);
    expect(t.length).toBeLessThan(0.9 * sr);
    expect(Math.abs(t[0])).toBeLessThan(1e-6);
    expect(Math.abs(t[t.length - 1])).toBeLessThan(1e-6);
  });

  it('seals a loop so the seam is continuous', () => {
    const x = new Float32Array(sr * 3);
    for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 50 * i) / sr);
    const l = sealLoop(x, sr, 0.25, 1.37, 0.2);
    expect(Math.abs(l[l.length - 1] - l[0])).toBeLessThan(0.1);
  });
});

describe('music levelling', () => {
  it('brings a quiet passage up and a loud one down without changing a steady level', () => {
    const sr = 8000;
    const x = Float32Array.from({ length: sr * 60 }, (_, i) => Math.sin(i * 0.3) * (i < sr * 30 ? 0.02 : 0.4));
    const [y] = rideGain([x], sr);
    const rms = (a: Float32Array, s: number): number => 20 * Math.log10(Math.sqrt(a.subarray(s * sr, (s + 5) * sr).reduce((p, v) => p + v * v, 0) / (5 * sr)));
    const before = rms(x, 45) - rms(x, 10);
    const after = rms(y, 45) - rms(y, 10);
    expect(before).toBeGreaterThan(25);
    expect(after).toBeGreaterThan(8);
    expect(after).toBeLessThan(16);
    const steady = x.map((_, i) => Math.sin(i * 0.3) * 0.2);
    expect(rms(rideGain([steady], sr)[0], 20)).toBeCloseTo(rms(steady, 20), 1);
  });
});

describe('generated score form', () => {
  it('the generator form changes key, dynamics and texture across sections', () => {
    const calm = Array.from({ length: 16 }, (_, p) => sectionShape(p, 'aftermath', false));
    expect(new Set(calm.map((c) => c.transpose)).size).toBeGreaterThan(2);
    expect(Math.max(...calm.map((c) => c.dyn)) - Math.min(...calm.map((c) => c.dyn))).toBeGreaterThan(0.25);
    expect(calm.some((c) => c.sparse)).toBe(true);
    expect(sectionShape(5, 'battle', true)).toEqual({ transpose: 0, dyn: 1, tempo: 1, sparse: false });
  });
});
