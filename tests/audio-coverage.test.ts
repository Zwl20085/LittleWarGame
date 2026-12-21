import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AudioManifest } from '../src/audio/samples/manifest';
import { loopCut } from '../assets-src/audio/tools/cutTake';

const SHIPPED = 'public/assets/audio/manifest.json';

/** Weapon, vehicle and impact families: repetition is audible below three distinct takes. */
const VARIED = [
  'rifleCrack', 'rifleVolley', 'mgFast', 'mgSlow', 'mortarTube', 'mortarWhistle', 'expMortar', 'shellArrival',
  'cannonL', 'cannonM', 'atGun', 'cannonH', 'howReport', 'howFar', 'expSmall', 'expMedium', 'expHeavy',
  'bridgeBlow', 'collapse', 'buildingHit', 'brewUp', 'engTankIdle', 'engTankDrive', 'engTruck', 'trainWhistle',
] as const;

describe('recorded take coverage', () => {
  const m: AudioManifest | null = existsSync(SHIPPED) ? (JSON.parse(readFileSync(SHIPPED, 'utf8')) as AudioManifest) : null;

  it('every weapon / vehicle / impact family ships at least three takes', () => {
    if (!m) return;
    const thin = VARIED.filter((id) => (m.sounds[id]?.takes.length ?? 0) < 3).map((id) => `${id}:${m.sounds[id]?.takes.length ?? 0}`);
    expect(thin).toEqual([]);
  });

  it('tank loops ship exactly one take per class (light, medium, heavy)', () => {
    if (!m) return;
    expect(m.sounds.engTankIdle?.takes.length).toBe(3);
    expect(m.sounds.engTankDrive?.takes.length).toBe(3);
  });

  it('the winter and town beds carry no take from the replaced recordings', () => {
    if (!m) return;
    const src = (id: string): string[] => (m.sounds[id]?.takes ?? []).map((t) => m.sources[t.source]?.url ?? '');
    expect(src('ambWindWinter').some((u) => /strong-wind|1452|0625/.test(u))).toBe(false);
    expect(src('ambTown').some((u) => /2728|outdoor-market/.test(u))).toBe(false);
  });
});

describe('mono source widened into a stereo bed', () => {
  it('keeps the seam sealed on both channels and decorrelates them', () => {
    const sr = 8000;
    let s = 12345;
    const noise = new Float32Array(sr * 12).map(() => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296 - 0.5;
    });
    const cut = loopCut({ sr, chs: [noise] }, { len: 4, at: 2, fade: 0.5, widen: 0.5 }, true, true);
    expect(cut.chs.length).toBe(2);
    const [l, r] = cut.chs;
    expect(r.length).toBe(l.length);
    const half = Math.round(0.5 * l.length) % l.length;
    // R is L read from half the loop on (circular), so its seam is L's interior.
    expect(r[0]).toBeCloseTo(l[half], 6);
    expect(r[r.length - 1]).toBeCloseTo(l[half - 1], 6);
    let lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < l.length; i++) { lr += l[i] * r[i]; ll += l[i] * l[i]; rr += r[i] * r[i]; }
    expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.2);
  });
});
