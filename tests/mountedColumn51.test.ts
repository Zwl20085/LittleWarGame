import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { FRONT_COLUMN_AB, MOUNTED_COLUMN_AB, columnMul } from '../src/sim/column';
import { COLUMN } from '../src/sim/formationTable';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/**
 * 5.1 closing round (.probe/5.1/close): a squad riding its trucks (motorized, lift ticket) counted as foot in the
 * column rule, so a lifted squad crawled behind every walking squad on its road. Riding, it is a vehicle there.
 */
const data = loadGameData();
const world = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: data.rules.proposed_defaults.army_scale ?? 10 }).world;
const OPEN: V2 = { x: 800, z: 2000 }; // (level open ground of this map)
for (const o of world.aliveUnits) if (dist(o.pos, OPEN) < 300) o.hp = 0;
world.removeDead();
const nav = world.nav(false, 35);

function squad(p: V2): Unit {
  const u = world.spawnUnit(0, 'infantry', nav.nearestPassable(p, 30) ?? p);
  u.heading = 0;
  u.path = [{ x: u.pos.x + 400, z: u.pos.z }];
  u.pathIdx = 0;
  u.moving = true;
  u.movedAt = world.time;
  return u;
}
function share(u: Unit): number {
  for (let k = 0; k < COLUMN.checkTicks; k++) {
    world.tick++;
    columnMul(world, u);
  }
  return u.columnMul ?? 1;
}

describe('5.1 mounted squads in the column rule', () => {
  it('a squad on its trucks is not held behind a walking squad 10 m ahead (it was), and does not hold it', () => {
    const walker = squad({ x: OPEN.x + 10, z: OPEN.z });
    const rider = squad({ x: walker.pos.x - 10, z: walker.pos.z });
    rider.mounted = true;
    world.spatial.rebuild(world.aliveUnits);
    const on = share(rider);
    MOUNTED_COLUMN_AB.on = false;
    const off = share(rider);
    MOUNTED_COLUMN_AB.on = true;
    expect(off).toBeLessThan(0.05);
    expect(on).toBe(1);
    walker.hp = 0;
    rider.hp = 0;
    world.removeDead();
  });

  it('two squads on their trucks keep a column between them', () => {
    const a = squad({ x: OPEN.x + 10, z: OPEN.z + 50 });
    const b = squad({ x: a.pos.x - 8, z: a.pos.z });
    a.mounted = true;
    b.mounted = true;
    world.spatial.rebuild(world.aliveUnits);
    expect(share(b)).toBeLessThan(0.05);
    a.hp = 0;
    b.hp = 0;
    world.removeDead();
  });
});

describe('5.1 closing round: other groups on open ground (column.FRONT_COLUMN_AB)', () => {
  it('a squad is not held behind a squad of another battle group on open ground (it was); of its own group it is', () => {
    const lead = squad({ x: OPEN.x + 10, z: OPEN.z - 60 });
    const tail = squad({ x: lead.pos.x - 12, z: lead.pos.z });
    const put = (u: Unit, groupId: number): void => { u.order6 = { groupId, role: 'line', purpose: 'move', area: { a: OPEN, b: OPEN, depthM: 40 }, facing: 0, revision: 1 }; };
    put(tail, 1);
    put(lead, 2);
    world.spatial.rebuild(world.aliveUnits);
    const on = share(tail);
    FRONT_COLUMN_AB.on = false;
    const off = share(tail);
    FRONT_COLUMN_AB.on = true;
    put(lead, 1);
    const same = share(tail);
    expect(off).toBeLessThan(0.5);
    expect(on).toBe(1);
    expect(same).toBeLessThan(0.5);
    lead.hp = 0;
    tail.hp = 0;
    world.removeDead();
  });
});
