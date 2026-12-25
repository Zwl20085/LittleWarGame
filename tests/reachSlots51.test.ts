import { afterEach, describe, expect, it } from 'vitest';
import { REACH_SLOTS_AB, sameGround, type Reach } from '../src/sim/reachSlots';
import { dist, type V2 } from '../src/sim/vec';


afterEach(() => { REACH_SLOTS_AB.on = true; REACH_SLOTS_AB.goal = true; REACH_SLOTS_AB.hold = true; });

/** Open ground (region 1) with a closed pocket (region 2) for 100 < x < 200 and rock (0) for x >= 900. */
const regionAt = (p: V2): number => (p.x >= 900 ? 0 : p.x > 100 && p.x < 200 ? 2 : 1);
const nav = (reach: number, small = 20): Reach => ({
  regionAt, regionFrom: regionAt, regionCells: (r: number) => (r === 1 ? 10_000 : r === 2 ? small : 0),
  reachableNear: (p: V2, region: number, maxDist = 48) => {
    if (regionAt(p) === region) return p;
    const q = { x: p.x < 150 ? 100 : 200, z: p.z };
    return region === 1 && dist(p, q) <= Math.min(reach, maxDist) ? q : null;
  },
});

describe('the shared goal of a long route (sameGround)', () => {
  const cellOf = (n: V2): V2 => n;

  it('drops a cell in a pocket and keeps one on the goal\'s ground', () => {
    const f = sameGround(nav(500), { x: 300, z: 0 }, cellOf);
    expect(f({ x: 150, z: 0 })).toBeNull();
    expect(f({ x: 256, z: 0 })).toEqual({ x: 256, z: 0 });
  });

  it('keeps any cell for a goal in a pocket, and with the switch off', () => {
    expect(sameGround(nav(500), { x: 150, z: 0 }, cellOf)).toBe(cellOf);
    REACH_SLOTS_AB.goal = false;
    expect(sameGround(nav(500), { x: 300, z: 0 }, cellOf)).toBe(cellOf);
  });
});



