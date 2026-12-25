import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { routeContract } from '../src/sim/sectorAxis';
import { SECTOR_COUNT } from '../src/sim/sectorTable';
import { TOW_AB } from '../src/sim/tow';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: the plan-time contract prices each class on its own grid and speed.
 */
const data = loadGameData();
const W = 3600;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 3000, z: 800 }, kind: 'town', owner: 1 },
];
const flat = labMap({ id: 'lab_review', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: 1700, z: 800 }]], rivers: [] });
// A river down x = 2000 with one ford at z = 500 and no bridge (the road ends short of it).
const river = labMap({ id: 'lab_review_ford', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: 1700, z: 800 }]],
  rivers: [{ points: [{ x: 2000, z: -50 }, { x: 2000, z: D + 50 }], width: 40, fords: [{ x: 2000, z: 500 }] }] });

function field(def = flat): { match: Match; world: World; f: Faction } {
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
const count = (k: string): number => SECTOR_COUNT[k] ?? 0;

afterEach(() => {
  TOW_AB.on = true;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('the plan-time contract prices each class by its own grid and speed (sectorAxis.routeContract)', () => {
  it('a gun towed is in time where a gun by hand is not; the slow class is left out, the plan stands', () => {
    const { world } = field();
    const inf = blob(world, 0, { x: 700, z: 800 }, 6);
    const gun = blob(world, 0, { x: 700, z: 860 }, 1, 'at_gun')[0];
    const tail = { x: 700, z: 800 };
    const head = { x: 1650, z: 800 };
    // towed: everybody, whichever unit is first in the list
    for (const force of [[gun, ...inf], [...inf, gun]]) {
      const con = routeContract(world, tail, head, force);
      expect(con.ok).toBe(true);
      expect(con.units.length).toBe(7);
    }
    // by hand the gun is too slow for 950 m: it is left out, the six squads go (before: the whole plan was `tooFar`)
    TOW_AB.on = false;
    const hand = 950 / Math.max(0.3, gun.def.speed);
    for (const force of [[gun, ...inf], [...inf, gun]]) {
      const con = routeContract(world, tail, head, force);
      expect(con.ok).toBe(true);
      expect(con.units.includes(gun)).toBe(hand <= 480);
      expect(con.units.length).toBe(hand <= 480 ? 7 : 6);
      expect(con.marchS).toBeLessThanOrEqual(480);
    }
    if (hand > 480) expect(count('contract:slowLeftOut')).toBe(2);
  });

  it('over a ford: the squads that wade go, the gun that cannot is left out, whichever is first in the list', () => {
    const { world } = field(river);
    const inf = blob(world, 0, { x: 1800, z: 500 }, 6);
    const gun = blob(world, 0, { x: 1800, z: 560 }, 1, 'at_gun')[0];
    const tail = { x: 1800, z: 500 };
    const head = { x: 2250, z: 500 };
    const a = routeContract(world, tail, head, [gun, ...inf]);
    const b = routeContract(world, tail, head, [...inf, gun]);
    for (const con of [a, b]) {
      expect(con.ok).toBe(true);
      expect(con.units.includes(gun)).toBe(false);
      expect(con.units.filter((u) => u.def.id === 'infantry').length).toBeGreaterThan(0);
    }
    expect(a.units.map((u) => u.id).sort()).toEqual(b.units.map((u) => u.id).sort());
  });
});
