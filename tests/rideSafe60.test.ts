import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { rideUnsafe } from '../src/sim/movement';
import { RIDE_SAFE, roadUnderFire } from '../src/sim/rideSafe';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** Riding is refused where a known enemy can FIRE AT THE ROAD (rideSafe.ts), not where one is merely near. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 700, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5300, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_ride60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
let w: World;
let me: Unit;
const foe = (id: string, x: number, z = 1500): Unit => { const u = w.spawnUnit(1, id, { x, z }, {}); w.spatial.rebuild(w.aliveUnits); return u; };
const range = (id: string): number => data.weapons.get(data.units.get(id)!.primaryWeapon!)!.range;
const unsafe = (ahead = 0): boolean => roadUnderFire(w, me, ahead, 5);

beforeEach(() => {
  w = emptyMatch(data, map, places, 10, 900, 1).world;
  me = w.spawnUnit(0, 'infantry', { x: 2000, z: 1500 }, {});
});

describe('6.0 a road under fire', () => {
  it('each enemy counts as far as his own direct weapon reaches', () => {
    for (const id of ['infantry', 'mg', 'at_gun', 'heavy_tank']) {
      const f = foe(id, 2000 + range(id) - 10);
      expect([id, unsafe()]).toEqual([id, true]);
      f.pos.x = 2000 + range(id) + 10;
      w.spatial.rebuild(w.aliveUnits);
      expect([id, unsafe()]).toEqual([id, false]);
      f.hp = 0;
      w.spatial.rebuild(w.aliveUnits);
    }
  });

  it('who flees or walks away does not count, who comes on counts by what he covers meanwhile; nor an indirect gun, nor who sees nothing', () => {
    const f = foe('infantry', 2000 + range('infantry') - 10);
    f.routing = true;
    expect(unsafe()).toBe(false);
    f.routing = false;
    Object.assign(f, { moving: true, speedNow: 6, heading: 0 }); // (east, away)
    expect(unsafe()).toBe(false);
    f.pos.x = 2000 + range('infantry') + 20;
    w.spatial.rebuild(w.aliveUnits);
    f.heading = Math.PI;
    expect(unsafe()).toBe(true);
    f.moving = false;
    expect(unsafe()).toBe(false);
    f.pos.x = 2050;
    const los = w.terrain.los;
    w.terrain.los = () => false; // (a wood between them)
    w.spatial.rebuild(w.aliveUnits);
    expect(unsafe()).toBe(false);
    w.terrain.los = los;
    expect(unsafe()).toBe(true);
    f.hp = 0;
    foe('mortar', 2150);
    expect(unsafe()).toBe(false);
  });

  it('the way ahead counts, as far as it is asked', () => {
    foe('infantry', 2250);
    me.path = [{ x: 2100, z: 1500 }, { x: 2600, z: 1500 }];
    me.pathIdx = 0;
    expect([unsafe(0), unsafe(100), unsafe(180)]).toEqual([false, false, true]);
    me.path = [{ x: 2000, z: 1900 }];
    expect(unsafe(180)).toBe(false);
  });
});

describe('getting on the trucks', () => {
  it('nobody on foot gets on with a known armed enemy near, seen from there or not; who rides already goes by the road alone', () => {
    const f = foe('infantry', 2000 + RIDE_SAFE.onM - 10);
    w.terrain.los = () => false;
    expect(rideUnsafe(w, me)).toBe(true);
    me.mounted = true;
    expect(rideUnsafe(w, me)).toBe(false);
    me.mounted = false;
    f.pos.x = 2000 + RIDE_SAFE.onM + 10;
    w.spatial.rebuild(w.aliveUnits);
    expect(rideUnsafe(w, me)).toBe(false);
  });
});
