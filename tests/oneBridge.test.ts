import { describe, expect, it } from 'vitest';
import { bridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { generateMap } from '../src/sim/mapgen';
import { segDist } from '../src/sim/roadnet';
import { shapeRoads, type RoadGround, type RoadPlace } from '../src/sim/roadShape';
import { Terrain } from '../src/sim/terrain';
import { dist, type V2 } from '../src/sim/vec';

// roadShape.ts, step 5: where two roads met at a river each had its own bridge, one lying on the other.

/** The least distance between the middle lines of two bridges. */
function gap(p: BridgeSite, q: BridgeSite): number {
  const at = (b: BridgeSite, k: number): V2 => ({ x: b.x + Math.cos(b.angle) * b.length * k, z: b.z + Math.sin(b.angle) * b.length * k });
  let least = Infinity;
  for (let k = -0.5; k <= 0.5; k += 0.02) least = Math.min(least, segDist(at(p, k), at(q, -0.5), at(q, 0.5)));
  return least;
}

describe('roads that meet at a river share a bridge', () => {
  // Before: decks across each other at 14, 45, 45 and 8 degrees; the road of seed 6 ended at the water beside the other.
  it.each([[2, 11], [2, 6], [4, 15], [4, 10]])('%i sides, seed %i: no two road bridges lie on each other, and every town has its road', (factions, seed) => {
    const map = generateMap({ seed, factions, size: 'medium' });
    const roads = bridgeSites(new Terrain(map)).filter((b) => b.kind === 'road');
    expect(roads.length).toBeGreaterThan(4);
    for (const p of roads) for (const q of roads) if (p !== q) expect(gap(p, q)).toBeGreaterThan(p.halfWidth + q.halfWidth);
    expect(new Set(map.roads.map((l) => JSON.stringify(l))).size).toBe(map.roads.length); // (none laid twice)
    // Every town still lies on a road.
    const near = (p: V2, r: number): boolean => map.roads.some((l) => l.some((b, i) => i > 0 && segDist(p, l[i - 1], b) < r));
    for (const t of map.towns) expect(near(t, t.r + 20)).toBe(true);
  });

  // A river 40 m wide down the middle (x = 0), and roads across it.
  const ground: RoadGround = { ok: (p) => Math.abs(p.x) > 34, water: (p) => Math.abs(p.x) - 20, rivers: [{ points: [{ x: 0, z: -500 }, { x: 0, z: 500 }], width: 40, fords: [] }] };
  const flat: V2[] = [{ x: -300, z: 0 }, { x: 300, z: 0 }];
  const steep: V2[] = [{ x: -150, z: -220 }, { x: 150, z: 240 }];
  const lay = (roads: V2[][], places: RoadPlace[] = []): readonly V2[][] => shapeRoads(roads, places, ground).roads;
  const over = (roads: readonly (readonly V2[])[]): number => roads.filter((l) => l.some((p) => p.x < 0) && l.some((p) => p.x > 0)).length;
  const onRoad = (p: V2, l: readonly V2[]): boolean => l.some((b, i) => i > 0 && segDist(p, l[i - 1], b) < 1);

  it.each([['', steep], [', laid the other way', [...steep].reverse()]])('the later of two crossing roads ends on the earlier one, a part on each bank%s', (_, line) => {
    const [first, ...parts] = lay([flat, line]);
    expect(over([first, ...parts])).toBe(1);
    expect(parts).toHaveLength(2);
    for (const l of parts) {
      expect(onRoad(l[0], first)).toBe(true);
      expect(Math.sign(l[0].x)).toBe(Math.sign(l[l.length - 1].x));
    }
    expect(parts.map((l) => l[l.length - 1])).toEqual(expect.arrayContaining([steep[0], steep[1]]));
  });

  it('three roads through one place share the bridge', () => {
    const roads = lay([flat, steep, [{ x: -150, z: 240 }, { x: 150, z: -220 }]]);
    expect(over(roads)).toBe(1);
    expect(roads).toHaveLength(5);
  });

  it('roads that cross apart keep their bridges', () => {
    expect(over(lay([flat, [{ x: -300, z: 90 }, { x: 300, z: 90 }]]))).toBe(2);
  });

  it('a short way over that leads nowhere else is left out, once and for all its copies', () => {
    const pocket: V2[] = [{ x: -28, z: -13 }, { x: 28, z: 34 }];
    expect(shapeRoads([flat, pocket, pocket, pocket], [], { ...ground, ok: (p) => Math.abs(p.x) > 27 }).roads).toHaveLength(1);
  });

  it('no stretch is lost where there is no room for a road beyond the bridge', () => {
    const narrow: RoadGround = { ...ground, ok: (p) => p.x < -34 || (p.x > 34 && Math.abs(p.z) < 20) };
    const roads = shapeRoads([flat, steep], [], narrow).roads;
    expect(roads.some((l) => l.some((p) => dist(p, steep[1]) < 1))).toBe(true);
  });

  it('a village the road runs through near the bridge keeps its road', () => {
    const village: RoadPlace = { x: 60, z: 102, r: 48, kind: 'village' };
    expect(lay([flat, steep], [village]).some((l) => l.some((p, i) => i > 0 && segDist(village, l[i - 1], p) < 14))).toBe(true);
  });
});
