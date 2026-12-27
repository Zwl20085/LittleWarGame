import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { distToRoute, feedRoute, routeCapacity, vulnerablePoints } from '../src/sim/supplyLines';
import type { Match } from '../src/sim/sim';
import type { Faction } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: the supply-line interface (supplyLines.ts). The map of
 * sectors60.test.ts: one straight north-south line of about 1.66 km between two columns of towns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_defence', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}

describe('supply lines (supplyLines.ts)', () => {
  it('feedRoute runs from the capital to the point; capacity and distance read off it', () => {
    const { world } = field();
    const p = { x: 1700, z: 600 };
    const r = feedRoute(world, 0, p);
    expect(r.ok).toBe(true);
    expect(r.lengthM).toBeGreaterThan(1500);
    expect(dist(r.path[0], world.hqPos(0))).toBeLessThan(120);
    expect(distToRoute(r, p)).toBeLessThan(60);
    expect(distToRoute(r, { x: 1700, z: 1500 })).toBeGreaterThan(300);
    // No river on this map: nothing to cut it at but its junctions; the road is the limit.
    expect(vulnerablePoints(r).every((v) => v.kind !== 'bridge' && v.kind !== 'ford')).toBe(true);
    const c = routeCapacity(r);
    expect([c.squadsPerMin, c.secondsFor(20)]).toEqual([Infinity, 0]);
    // One crossing on the way: it sets the flow, and the time for a force to pass.
    const one = routeCapacity({ ...r, crossings: [{ kind: 'bridge', pos: { x: 900, z: 800 } } as never] });
    expect(one.squadsPerMin).toBeGreaterThan(0);
    expect(one.secondsFor(20)).toBeGreaterThan(one.secondsFor(5));
  });
});
