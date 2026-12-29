import { describe, expect, it } from 'vitest';
import { bridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { generateMap } from '../src/sim/mapgen';
import { segDist } from '../src/sim/roadnet';
import { Terrain } from '../src/sim/terrain';
import type { V2 } from '../src/sim/vec';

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
    // Every town still lies on a road.
    const near = (p: V2, r: number): boolean => map.roads.some((l) => l.some((b, i) => i > 0 && segDist(p, l[i - 1], b) < r));
    for (const t of map.towns) expect(near(t, t.r + 20)).toBe(true);
  });
});
