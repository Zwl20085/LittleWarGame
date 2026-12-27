import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chooseClip } from '../src/render/units/animClips';
import { crewPosture, crewVariant, gunElevation, kitVariant, setupAmount } from '../src/render/units/kits';

const V = { rifle: 1, gunner: 2, leader: 4, crew: 8, loader: 16, engineer: 32, recon: 64 };

describe('soldier kit per unit type (stage 4)', () => {
  it('gives squads a leader, an MG gunner where they have one, and their role kit', () => {
    expect(kitVariant(V, 0, 'rifle', true)).toBe(4);
    expect(kitVariant(V, 1, 'rifle', true)).toBe(2);
    expect(kitVariant(V, 2, 'rifle', true)).toBe(1);
    expect(kitVariant(V, 1, 'engineer', false)).toBe(32);
    expect(kitVariant(V, 3, 'recon', false)).toBe(64);
    expect(kitVariant(V, 0, 'recon', false)).toBe(4);
  });

  it('gives one man of a squad with a rocket launcher the launcher (6.0), and only him', () => {
    const L = { ...V, launcher: 512 };
    expect([0, 1, 2, 3].map((k) => kitVariant(L, k, 'rifle', true, true))).toEqual([4, 2, 512, 1]);
    expect(kitVariant(L, 2, 'rifle', true, false)).toBe(1);
    expect(kitVariant(V, 2, 'rifle', true, true)).toBe(1); // an older asset
    const shipped = JSON.parse(readFileSync('public/assets/units/rifleman.json', 'utf8')) as { variants: Record<string, number> };
    expect(shipped.variants.launcher).toBe(512);
  });

  it('falls back to the rifleman on an older asset without the role kits', () => {
    const old = { rifle: 1, gunner: 2, leader: 4 };
    expect(kitVariant(old, 2, 'engineer', false)).toBe(1);
    expect(crewVariant(old, 1)).toBe(1);
  });

  it('dresses gun crews: number 2 is the loader, the rest serve', () => {
    expect(crewVariant(V, 0)).toBe(8);
    expect(crewVariant(V, 1)).toBe(16);
    expect(crewVariant(V, 3)).toBe(8);
  });
});

describe('crew-served gun state (stage 4)', () => {
  it('opens the trails as the sim sets the gun up and closes them as it packs', () => {
    expect(setupAmount('packed', 0, 4, 3)).toBe(0);
    expect(setupAmount('set', 0, 4, 3)).toBe(1);
    expect(setupAmount('setting', 4, 4, 3)).toBeCloseTo(0);
    expect(setupAmount('setting', 1, 4, 3)).toBeCloseTo(0.75);
    expect(setupAmount('packing', 3, 4, 3)).toBeCloseTo(1);
    expect(setupAmount('packing', 0.75, 4, 3)).toBeCloseTo(0.25);
    expect(setupAmount('setting', 9, 0, 0)).toBe(1);
  });

  it('drops a packed howitzer barrel to travelling elevation, other guns rest level', () => {
    expect(gunElevation('howitzer', 1)).toBeGreaterThan(gunElevation('howitzer', 0));
    expect(gunElevation('howitzer', 0)).toBeLessThan(0);
    expect(gunElevation('at_gun', 0)).toBeCloseTo(gunElevation('at_gun', 1));
  });

  it('puts the crew to work only on a set-up gun, the loader on the round after a shot', () => {
    expect(crewPosture(0, 1, false, 0)).toBe('serve');
    expect(crewPosture(1, 1, false, 0.6)).toBe('load');
    expect(crewPosture(1, 1, false, 0)).toBe('serve');
    expect(crewPosture(0, 0.2, false, 0)).toBe('stand');
    expect(crewPosture(2, 1, true, 0)).toBe('stand');
  });

  it('maps the crew postures to their clips', () => {
    expect(chooseClip({ speed: 0, posture: 'serve', firing: false })).toBe('serve');
    expect(chooseClip({ speed: 0, posture: 'load', firing: false })).toBe('load');
    expect(chooseClip({ speed: 2, posture: 'serve', firing: false })).toBe('walk');
    expect(chooseClip({ speed: 0, posture: 'lean', firing: false })).toBe('lean');
    expect(chooseClip({ speed: 0, posture: 'point', firing: false })).toBe('point');
    expect(chooseClip({ speed: 0, posture: 'slung', firing: false })).toBe('idleSlung');
  });
});

describe('authored upgrade parts (stage 5)', () => {
  it('shows skirts and plates cumulatively, the gun sleeve per level and one muzzle brake at its end', async () => {
    const { upgradeMask } = await import('../src/render/units/kits');
    expect(upgradeMask(0, 0)).toBe(0);
    expect(upgradeMask(1, 0)).toBe(1);
    expect(upgradeMask(2, 0)).toBe(1 | 2);
    expect(upgradeMask(3, 0)).toBe(1 | 2 | 4);
    expect(upgradeMask(0, 1)).toBe(8 | 64);
    expect(upgradeMask(0, 2)).toBe(8 | 16 | 128);
    expect(upgradeMask(3, 3)).toBe(1 | 2 | 4 | 8 | 16 | 32 | 256);
  });

  it('travels a packed howitzer with its tube near level, a laid one at its modelled angle', () => {
    expect(gunElevation('howitzer', 0)).toBeLessThan(-0.6);
    expect(gunElevation('howitzer', 1)).toBeCloseTo(0.03);
  });
});

describe('authored gun muzzle (stage 5)', () => {
  it('moves the howitzer flash to the authored tube tip', async () => {
    const { muzzleShift, setGunTip, GUN_SCALE } = await import('../src/render/unitModels');
    const before = muzzleShift('howitzer_shell')!;
    setGunTip('howitzer', [-0.15, 1.45, 0.75, 2.72]);
    const after = muzzleShift('howitzer_shell')!;
    expect(after[0]).toBeCloseTo((-0.15 + Math.cos(0.75) * 2.72) * GUN_SCALE - 0.5);
    expect(after[1]).toBeCloseTo((1.45 + Math.sin(0.75) * 2.72) * GUN_SCALE - 1.3);
    expect(after).not.toEqual(before);
  });
});

describe('command post staff group (stage 5)', () => {
  it('places the four figures round the post in its frame and dresses them by role', async () => {
    const { staffPlace, staffVariant } = await import('../src/render/units/staffView');
    const { SOLDIER_SCALE } = await import('../src/render/unitModels');
    const p = new Float64Array(3);
    staffPlace(100, 50, 0, 0, p);
    expect(p[0]).toBeCloseTo(100 - 0.95 * SOLDIER_SCALE);
    expect(p[2]).toBeCloseTo(0);
    // Turned a quarter: forward is +z, the commander stands behind the table on -z.
    staffPlace(100, 50, Math.PI / 2, 0, p);
    expect(p[1]).toBeLessThan(50);
    expect(p[2]).toBeCloseTo(Math.PI / 2);
    const W = { ...V, officer: 128, radio: 256 };
    expect(staffVariant(W, 0)).toBe(128);
    expect(staffVariant(W, 1)).toBe(128);
    expect(staffVariant(W, 2)).toBe(64);
    expect(staffVariant(W, 3)).toBe(8 | 256);
    // An asset without the staff kits: the leader for the officers, the crew kit for the radio.
    expect(staffVariant(V, 0)).toBe(4);
    expect(staffVariant(V, 3)).toBe(8);
    expect(staffVariant({ rifle: 1 }, 3)).toBe(1);
  });
});
