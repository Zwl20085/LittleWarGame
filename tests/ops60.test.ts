import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { routeContract, AXES } from '../src/sim/sectorAxis';
import { capacityOf } from '../src/sim/supplyLines';
import { inOwnObstacle, standPoint } from '../src/sim/standPoint';
import { longRouteSlopeDeg } from '../src/sim/march';
import { type Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: the plan-time contract of a way (sectorAxis.routeContract), what a crossing lets over (supplyLines.capacityOf),
 * where a unit may stand, the shared long-route grid. The map of defence60.test.ts: one straight north-south line
 * between two columns of towns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_ops', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 });
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
describe('the plan-time contract (sectorAxis.routeContract)', () => {
  it('on open ground the whole force passes, with the march time of its slowest class', () => {
    const { world } = field();
    const us = [...blob(world, 0, { x: 1550, z: 800 }, 8), ...blob(world, 0, { x: 1550, z: 700 }, 2, 'medium_tank')];
    const c = routeContract(world, { x: 1600, z: 800 }, { x: 2300, z: 800 }, us);
    expect([c.ok, c.units.length, c.crossS]).toEqual([true, 10, 0]);
    expect(c.routeM).toBeGreaterThanOrEqual(700);
    const slow = Math.min(...us.map((u) => u.def.speed));
    expect(c.marchS).toBeGreaterThanOrEqual(700 / slow - 1);
  });

  it('a way that takes longer than arriveMaxS is refused; a crossing passes only what the crossing table lets over in time', () => {
    const { world } = field();
    const us = blob(world, 0, { x: 300, z: 800 }, 6);
    const far = routeContract(world, { x: 300, z: 800 }, { x: 3900, z: 800 }, us);
    const slow = Math.min(...us.map((u) => u.def.speed));
    expect(far.ok).toBe(3600 / slow <= AXES.arriveMaxS);
    if (!far.ok) expect(far.reason).toBe('tooFar');
    // The one crossing table: 40 squads over one deck take 40 x releaseS.
    const cap = capacityOf([{ kind: 'bridge' }]);
    expect(cap.secondsFor(40)).toBeCloseTo(40 * 5, 5);
    expect(capacityOf([]).secondsFor(40)).toBe(0);
    expect(capacityOf([{ kind: 'ford' }]).trucksPerMin).toBe(0);
  });

});

describe('compatibility review, items 2-11', () => {
  it('a ford is priced by its decks, a pontoon as a share of one; trucks never over a ford (supplyLines.capacityOf)', () => {
    const one = capacityOf([{ kind: 'ford' }]);
    const four = capacityOf([{ kind: 'ford', decks: 4 } as never]);
    expect(four.squadsPerMin).toBeCloseTo(one.squadsPerMin * 4, 5);
    expect(four.secondsFor(40)).toBeCloseTo(one.secondsFor(40) / 4, 5);
    expect(four.trucksPerMin).toBe(0);
    expect(capacityOf([{ kind: 'bridge', decks: 0.5 } as never]).secondsFor(10)).toBeCloseTo(capacityOf([{ kind: 'bridge' }]).secondsFor(10) * 2, 5);
  });

  it('the contract keeps the route it was made for; on open ground nothing waits for a deck', () => {
    const { world, f } = field();
    const us = [...blob(world, 0, { x: 1550, z: 800 }, 6), ...blob(world, 0, { x: 1550, z: 700 }, 2, 'medium_tank')];
    const c = routeContract(world, { x: 1600, z: 800 }, { x: 2300, z: 800 }, us, f);
    expect([c.ok, c.later.length, c.deckAt, c.deckS]).toEqual([true, 0, null, 0]);
    expect(c.route.length).toBeGreaterThanOrEqual(2);
    expect(dist(c.route[0], { x: 1600, z: 800 })).toBeLessThan(1);
    expect(dist(c.route[c.route.length - 1], { x: 2300, z: 800 })).toBeLessThan(45);
  });

  it('nobody is told to stand in its own wire or minefield (standPoint)', () => {
    const { world } = field();
    const [a] = blob(world, 0, { x: 1500, z: 800 }, 1);
    const at = { x: 1560, z: 800 };
    expect(inOwnObstacle(world, 0, at)).toBe(false);
    world.forts.push({ id: world.newId(), owner: 0, kind: 'wire', pos: { ...at }, facing: 0, hp: 100, maxHp: 100, progress: 1, occupant: null, length: 60, start: { x: 1560, z: 770 }, end: { x: 1560, z: 830 } } as never);
    world.tick += world.tickHz * 2;
    expect([inOwnObstacle(world, 0, at), inOwnObstacle(world, 1, at), inOwnObstacle(world, 0, { x: 1600, z: 800 })]).toEqual([true, false, false]);
    const sp = standPoint(world, a, at, { withinM: 60 });
    expect(sp.point).not.toBeNull();
    expect(inOwnObstacle(world, 0, sp.point!)).toBe(false);
    expect(dist(sp.point!, at)).toBeLessThan(60);
  });

  it('the shared long-route grid of the tracked classes is the least any of them climbs, read from the unit table', () => {
    const { world } = field();
    const tracked = ['light_tank', 'medium_tank', 'heavy_tank'].map((id) => world.data.units.get(id)!.maxSlopeDeg);
    expect(longRouteSlopeDeg(world)).toBe(Math.min(...tracked));
  });
});
