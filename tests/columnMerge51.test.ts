import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { columnMul } from '../src/sim/column';
import { COLUMN, FORMATION } from '../src/sim/formationTable';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/**
 * 5.1 column merge rule (column.ts pairMul): beside and just ahead, outside the cone, only the higher id
 * yielded. When the lower id was the one behind, nobody yielded (the one ahead does not see it at all):
 * two tanks merging onto one lane drove into each other (5.1 m apart on a deck in a movement51 run).
 */
const data = loadGameData();
const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: data.rules.proposed_defaults.army_scale ?? 10 });
const world = match.world;
const nav = world.nav(true, 18);
const OPEN: V2 = { x: 1420, z: 1260 };

/** Column share of `u` after one full check cycle (columnMul re-evaluates every COLUMN.checkTicks ticks per unit). */
function share(u: Unit): number {
  for (let k = 0; k < COLUMN.checkTicks; k++) {
    world.tick++;
    columnMul(world, u);
  }
  return u.columnMul ?? 1;
}

function tank(p: V2, heading: number): Unit {
  const u = world.spawnUnit(0, 'medium_tank', nav.nearestPassable(p, 30) ?? p, world.factions[0].mainFront);
  u.heading = heading;
  u.path = [{ x: u.pos.x + 400 * Math.cos(heading), z: u.pos.z + 400 * Math.sin(heading) }];
  u.pathIdx = 0;
  u.moving = true;
  u.movedAt = world.time;
  return u;
}

describe('column merge rule (column.ts)', () => {
  for (const o of world.aliveUnits) if (dist(o.pos, OPEN) < 300) o.hp = 0;
  world.removeDead();

  it('the lower id behind and beside a tank ahead yields; the one ahead is not held', () => {
    // Lower id first: `behind` is 6 m back and 4.5 m to the side (outside the cone, inside the lane share of the gap).
    const behind = tank({ x: OPEN.x, z: OPEN.z + 4.5 }, 0);
    const ahead = tank({ x: behind.pos.x + 6, z: behind.pos.z - 4.5 }, 0);
    expect(behind.id).toBeLessThan(ahead.id);
    world.spatial.rebuild(world.aliveUnits);
    const along = (ahead.pos.x - behind.pos.x);
    const lateral = Math.abs(ahead.pos.z - behind.pos.z);
    expect(lateral).toBeGreaterThan(along * Math.tan(COLUMN.coneRad));
    expect(lateral).toBeLessThan(FORMATION.tank.columnGapM * COLUMN.laneShare);
    expect(share(behind)).toBeLessThan(1);
    expect(share(ahead)).toBe(1);
    behind.hp = 0;
    ahead.hp = 0;
    world.removeDead();
  });

  it('two tanks merging side by side that each have the other ahead: exactly one yields (the higher id), no deadlock', () => {
    // Converging headings: each lies ahead of the other along its own heading, outside the other's cone.
    const a = tank({ x: OPEN.x, z: OPEN.z + 3 }, -0.35);
    const b = tank({ x: OPEN.x, z: OPEN.z - 3 }, 0.35);
    world.spatial.rebuild(world.aliveUnits);
    const sa = share(a);
    const sb = share(b);
    expect(a.id).toBeLessThan(b.id);
    expect(sa).toBe(1);
    expect(sb).toBeLessThan(1);
    a.hp = 0;
    b.hp = 0;
    world.removeDead();
  });
});
