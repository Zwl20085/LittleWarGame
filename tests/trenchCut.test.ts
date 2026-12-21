import { describe, expect, it } from 'vitest';
import { CUT_CREST, sweepCut } from '../src/render/trenchCut';
import { CUT } from '../src/render/fieldWorksBays';
import { PARAPET, parapetTopM, sweepParapet } from '../src/render/trenchParapet';

/** 5.1 trench cut geometry (trenchCut.ts): it lies on the ground on slopes, no tall outer walls. */

const DEG = Math.PI / 180;
/**
 * Max height of the cut above the ground under it (m): the enemy-side parapet crest. Was 0.55 for
 * the 0.36 m spoil bank; the trench-depth fix (men chest-deep from the enemy side) raised the earth
 * parapet to ~0.9 m drawn, topped by a sandbag course (trenchParapet.ts, checked below). Still a
 * bank, not a wall: no near-vertical facet (below) and a ~2 m glacis.
 */
const CREST_MAX = 0.95;
/** Drawn height of parapet earth + sandbag course (m): the brief's ~1.1-1.3 m. */
const PARAPET_MIN = 1.1;
const PARAPET_MAX = 1.35;

function zigzag(): { path: number[]; ks: number[] } {
  const path: number[] = [];
  const ks: number[] = [];
  for (let i = 0; i <= 12; i++) {
    path.push(i * 4, i % 4 === 2 ? 2.4 : i % 4 === 0 ? -2.4 : 0);
    ks.push(1);
  }
  return { path, ks };
}

function check(slopeDeg: number, dirX: number, dirZ: number, side: number): void {
  const g = Math.tan(slopeDeg * DEG);
  const h = (x: number, z: number): number => 40 + (x * dirX + z * dirZ) * g;
  const { path, ks } = zigzag();
  const a = sweepCut(path, ks, side, h, CUT.lateral, 7);
  expect(a.pos.length).toBeGreaterThan(0);
  let maxAbove = -Infinity;
  for (let i = 0; i < a.pos.length; i += 3) maxAbove = Math.max(maxAbove, a.pos[i + 1] - h(a.pos[i], a.pos[i + 2]));
  expect(maxAbove).toBeLessThanOrEqual(CREST_MAX);
  // No near-vertical facet anywhere (outer walls): every facet normal points well up.
  for (let i = 0; i < a.nor.length; i += 9) expect(a.nor[i + 1]).toBeGreaterThan(0.3);
}

describe('sweepCut on slopes', () => {
  for (const slope of [0, 10, 14]) {
    it(`stays within the crest height of the ground on a ${slope} degree slope, across and along, both sides`, () => {
      for (const side of [1, -1]) {
        check(slope, 0, 1, side); // falling across the trench (toward / away from the enemy)
        check(slope, 0, -1, side);
        check(slope, 1, 0, side); // falling along it
      }
    });
  }
});

describe('sweepParapet: the sandbag course on the enemy-side parapet', () => {
  const straight = (k: (i: number) => number): { path: number[]; ks: number[] } => {
    const path: number[] = [];
    const ks: number[] = [];
    for (let i = 0; i <= 10; i++) {
      path.push(i * 4, 0);
      ks.push(k(i));
    }
    return { path, ks };
  };

  it('is 1.1-1.3 m drawn above the ground, earth crest + one course of bags', () => {
    expect(parapetTopM()).toBeGreaterThanOrEqual(PARAPET_MIN);
    expect(parapetTopM()).toBeLessThanOrEqual(PARAPET_MAX);
    expect(CUT_CREST.y).toBeLessThanOrEqual(CREST_MAX);
  });

  for (const slope of [0, 10, 14]) {
    it(`stays within the parapet height of the ground on a ${slope} degree slope (both sides)`, () => {
      const g = Math.tan(slope * DEG);
      for (const side of [1, -1]) {
        for (const [dx, dz] of [[0, 1], [1, 0], [0, -1]]) {
          const h = (x: number, z: number): number => 40 + (x * dx + z * dz) * g;
          const { path, ks } = zigzag();
          const a = sweepParapet(path, ks, side, h, CUT.lateral, 3);
          expect(a.pos.length).toBeGreaterThan(0);
          expect(a.col.length).toBe((a.pos.length / 3) * 4);
          let top = -Infinity;
          for (let i = 0; i < a.pos.length; i += 3) top = Math.max(top, a.pos[i + 1] - h(a.pos[i], a.pos[i + 2]));
          // The bag's corners stand over ground up to ~0.5 m away from its centre: slope allowance.
          expect(top).toBeLessThanOrEqual(PARAPET_MAX + 0.04 + 0.5 * g);
        }
      }
    });
  }

  it('lies on the enemy side only, around the earth crest', () => {
    const { path, ks } = straight(() => 1);
    for (const side of [1, -1]) {
      const a = sweepParapet(path, ks, side, () => 0, CUT.lateral, 5);
      // Path runs +x; side +1 puts the enemy at (-dz, dx) = +z.
      for (let i = 2; i < a.pos.length; i += 3) {
        const lat = a.pos[i] * side;
        expect(lat).toBeGreaterThan(CUT_CREST.lat - 0.6);
        expect(lat).toBeLessThan(CUT_CREST.lat + 0.6);
      }
    }
  });

  it('is continuous along finished cut (one bag per pitch) and absent where the cut is not finished', () => {
    const per = 5 * 2 * 3 * 3; // floats per bag: 5 faces x 2 tris x 3 verts x xyz
    const full = sweepParapet(straight(() => 1).path, straight(() => 1).ks, 1, () => 0, CUT.lateral, 5);
    expect(full.pos.length / per).toBe(Math.floor((40 - PARAPET.pitchM / 2) / PARAPET.pitchM) + 1);
    const half = straight((i) => (i <= 5 ? 1 : 0.6));
    const a = sweepParapet(half.path, half.ks, 1, () => 0, CUT.lateral, 5);
    let maxX = -Infinity;
    for (let i = 0; i < a.pos.length; i += 3) maxX = Math.max(maxX, a.pos[i]);
    expect(a.pos.length).toBeGreaterThan(0);
    expect(maxX).toBeLessThanOrEqual(20 + PARAPET.lenM);
    const none = sweepParapet(half.path, half.ks.map(() => 0.5), 1, () => 0, CUT.lateral, 5);
    expect(none.pos.length).toBe(0);
  });

  it('faces point outward from each bag (no inside-out sacks)', () => {
    const { path, ks } = straight(() => 1);
    for (const side of [1, -1]) {
      const a = sweepParapet(path, ks, side, () => 0, CUT.lateral, 9);
      let up = 0;
      for (let i = 0; i < a.nor.length; i += 18) if (a.nor[i + 1] > 0.5) up++;
      // One top face per bag, wound up.
      expect(up).toBe(a.pos.length / 90);
    }
  });
});
