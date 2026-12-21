import { describe, expect, it } from 'vitest';
import { bedTargets } from '../src/audio/ambience';
import { bedLevel } from '../src/audio/battle';
import { C, CATS, heCategory, shellCategory, weaponCategory } from '../src/audio/battleCats';
import { cutoffAt, delayAt, DISTANCE, farness, hear, levelAt, newEar, newHeard, zoomBand } from '../src/audio/distance';
import { ceilingCurve, CEILING, limit, softCeiling } from '../src/audio/limiter';
import { menuIntensity, MENU_PERIOD } from '../src/audio/menu';
import { integratedLufs } from '../src/audio/offline/loudness';
import { encodeWav16, masterTo } from '../src/audio/offline/wav';
import { RECIPES, SOUND_IDS } from '../src/audio/recipes';
import { PRIO, VoicePool } from '../src/audio/voices';

const SR = 16000;

describe('battle recipes', () => {
  const sample = ['rifleCrack', 'mgFast', 'cannonH', 'expHeavy', 'engTankDrive', 'ambBirds'] as const;

  it('are deterministic for a variant and differ between variants', () => {
    for (const id of sample) {
      const a = RECIPES[id].make(SR, 0);
      const b = RECIPES[id].make(SR, 0);
      expect(Array.from(a.subarray(0, 4000))).toEqual(Array.from(b.subarray(0, 4000)));
      if (RECIPES[id].variants > 1) {
        const c = RECIPES[id].make(SR, 1);
        let diff = 0;
        for (let i = 0; i < Math.min(a.length, c.length); i++) diff += Math.abs(a[i] - c[i]);
        expect(diff).toBeGreaterThan(1);
      }
    }
  });

  it('every sound in the bank is finite, non-silent and below full scale', () => {
    for (const id of SOUND_IDS) {
      const b = RECIPES[id].make(SR, RECIPES[id].variants - 1);
      let peak = 0;
      for (const x of b) {
        expect(Number.isFinite(x)).toBe(true);
        peak = Math.max(peak, Math.abs(x));
      }
      expect(peak, id).toBeGreaterThan(0.05);
      expect(peak, id).toBeLessThanOrEqual(1);
    }
  }, 60000);

  it('maps every weapon and blast to a category with a sound', () => {
    expect(weaponCategory('rifle', false)).toBe(C.Rifle);
    expect(weaponCategory('mg', false)).toBe(C.MgSlow);
    expect(weaponCategory('coax_mg', false)).toBe(C.MgFast);
    expect(weaponCategory('heavy_cannon', true)).toBe(C.CannonH);
    expect(weaponCategory('howitzer_shell', true)).toBe(C.How);
    expect(shellCategory(18)).toBe(C.ExpH);
    expect(shellCategory(12)).toBe(C.ExpMortar);
    expect(heCategory(10)).toBe(C.Collapse);
    expect(CATS.length).toBe(C.Count);
    for (const c of CATS) expect(c.close ?? c.mid ?? c.far).not.toBeNull();
  });
});

describe('distance model', () => {
  it('falls off, darkens and delays with distance', () => {
    expect(levelAt(10)).toBe(1);
    expect(levelAt(1000)).toBeLessThan(levelAt(100));
    expect(cutoffAt(50)).toBeGreaterThan(15000);
    expect(cutoffAt(1500)).toBeLessThan(1000);
    expect(delayAt(50)).toBe(0);
    expect(delayAt(463)).toBeCloseTo(1, 2);
    expect(delayAt(1e6)).toBe(DISTANCE.maxDelay);
  });

  it('zooming out moves a source away (ear height follows the view)', () => {
    const ear = newEar();
    const h = newHeard();
    ear.halfH = 14;
    const close = { ...hear(ear, 5, 0, h) };
    ear.halfH = 900;
    const far = { ...hear(ear, 5, 0, h) };
    expect(close.gain).toBeGreaterThan(far.gain * 5);
    expect(far.cutoff).toBeLessThan(2000);
    expect(far.delay).toBeGreaterThan(2);
    expect(far.wet).toBe(1);
    expect(zoomBand(14)).toBe('close');
    expect(zoomBand(90)).toBe('mid');
    expect(zoomBand(900)).toBe('far');
    expect(farness(14)).toBe(0);
    expect(farness(900)).toBe(1);
  });

  it('pans by screen position and clamps', () => {
    const ear = newEar();
    ear.halfH = 50;
    expect(hear(ear, 60, 0, newHeard()).pan).toBeGreaterThan(0.4);
    expect(hear(ear, -60, 0, newHeard()).pan).toBeLessThan(-0.4);
    expect(hear(ear, 1e5, 0, newHeard()).pan).toBe(DISTANCE.panMax);
  });

  it('battle bed follows the fighting and the zoom', () => {
    expect(bedLevel(0, 0.6, 1)).toBe(0);
    expect(bedLevel(50, 0.6, 1)).toBeGreaterThan(bedLevel(5, 0.6, 1));
    expect(bedLevel(1e6, 0.6, 0.5)).toBe(0.5);
  });

  it('ambience: birds in summer only and silent under fire', () => {
    const s = { water: 0, town: 0, forest: 0.6, open: 0.4 };
    expect(bedTargets(s, 'summer', 'clear', 0, 0).birds).toBeGreaterThan(0.05);
    expect(bedTargets(s, 'summer', 'clear', 0, 1).birds).toBe(0);
    expect(bedTargets(s, 'winter', 'clear', 0, 0).birds).toBe(0);
    expect(bedTargets(s, 'winter', 'clear', 0, 0).snow).toBeGreaterThan(0);
  });
});

describe('voice budget', () => {
  it('fills free slots, caps categories and steals only lower priority', () => {
    const p = new VoicePool(4, 3);
    for (let i = 0; i < 4; i++) {
      const c = p.claim(0, PRIO.near, 1, 99, 0.5);
      expect(c.slot).toBe(i);
      p.commit(c.slot, 1 + i, PRIO.near, 1);
    }
    expect(p.claim(0, PRIO.distant, 2, 99, 0.5).slot).toBe(-1);
    const own = p.claim(0, PRIO.own, 2, 99, 0.5);
    expect(own.victim).toBe(0);
    p.commit(own.slot, 5, PRIO.own, 2);
    expect(p.claim(0, PRIO.near, 2, 1, 0.5).slot).toBe(-1);
    expect(p.stolen).toBe(1);
    expect(p.dropped).toBe(2);
  });

  it('refuses faint background sounds when busy', () => {
    const p = new VoicePool(8, 2);
    for (let i = 0; i < 2; i++) p.commit(p.claim(0, PRIO.near, 0, 99, 1).slot, 9, PRIO.near, 0);
    expect(p.claim(0, PRIO.near, 0, 99, 0.01).slot).toBe(-1);
    expect(p.claim(0, PRIO.own, 0, 99, 0.01).slot).toBeGreaterThanOrEqual(0);
    expect(p.active(0)).toBe(2);
    expect(p.active(10)).toBe(0);
  });
});

describe('output protection and delivery master', () => {
  it('soft ceiling never reaches the ceiling and is transparent below the knee', () => {
    expect(softCeiling(0.5)).toBe(0.5);
    for (const x of [0.9, 1, 2, 10, 1e6, -1e6]) expect(Math.abs(softCeiling(x))).toBeLessThan(CEILING + 1e-9);
    const c = ceilingCurve(1024);
    for (const x of c) expect(Math.abs(x)).toBeLessThanOrEqual(CEILING);
  });

  it('limiter: no sample above 1.0 even for a +12 dB overload', () => {
    const n = SR * 2;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const burst = i % 4000 < 200 ? 4 : 0.3;
      l[i] = Math.sin(i * 0.05) * burst;
      r[i] = Math.cos(i * 0.031) * burst;
    }
    const s = limit([l, r], SR);
    expect(s.peakIn).toBeGreaterThan(3);
    expect(s.peakOut).toBeLessThanOrEqual(1);
    for (let i = 0; i < n; i++) expect(Math.abs(l[i]) <= 1 && Math.abs(r[i]) <= 1).toBe(true);
  });

  it('measures loudness of a reference sine (-20 dBFS stereo 1 kHz ≈ -20 LUFS)', () => {
    const sr = 48000;
    const a = Math.pow(10, -20 / 20);
    const l = new Float32Array(sr * 3);
    for (let i = 0; i < l.length; i++) l[i] = a * Math.sin((2 * Math.PI * 1000 * i) / sr);
    expect(integratedLufs([l, l.slice()], sr)).toBeCloseTo(-20, 0);
  });

  it('masters to the target and writes a valid 16-bit stereo WAV', () => {
    const sr = 44100;
    const l = new Float32Array(sr * 2);
    for (let i = 0; i < l.length; i++) l[i] = 0.05 * Math.sin((2 * Math.PI * 440 * i) / sr);
    const chs = [l, l.slice()];
    const rep = masterTo(chs, sr, -16);
    expect(rep.lufs).toBeCloseTo(-16, 0);
    expect(rep.peakDb).toBeLessThan(0);
    const wav = encodeWav16(chs, sr);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint16(34, true)).toBe(16);
    expect(wav.length).toBe(44 + l.length * 4);
  });
});

describe('menu theme arc', () => {
  it('starts calm, peaks mid-period and repeats', () => {
    expect(menuIntensity(0)).toBeLessThan(0.1);
    expect(menuIntensity(MENU_PERIOD / 2)).toBeGreaterThan(0.6);
    expect(menuIntensity(MENU_PERIOD)).toBeCloseTo(menuIntensity(0), 6);
  });
});
