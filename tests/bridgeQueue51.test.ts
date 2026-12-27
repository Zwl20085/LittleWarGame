import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { QUEUE_CLOSEUP_AB, columnMul, crossingState } from '../src/sim/column';
import { DECK_LANE_AB } from '../src/sim/deckLane';
import { COLUMN } from '../src/sim/formationTable';
import { moveTo, updateMovement } from '../src/sim/movement';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 5.1 frozen units on the way to an assault (.probe/5.1/frozen): every frozen episode to 900 s on seeds 7 / 3 / 11
 * was a squad held in the column queue at its army's home-exit bridge (75-150 foot units, one deck, ~11 squads a
 * minute across). Foot kept the 22 m march gap on the approach and exit (crossing state 1) and 17.6 m on the deck,
 * and a column's flow is its speed / its interval. Fix (column.ts QUEUE_CLOSEUP_AB): foot closes up on the approach,
 * deck and exit to QUEUE_CLOSEUP.footGapShare of its march gap.
 */
const data = loadGameData();
const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
const world: World = match.world;
const deck = world.terrain.bridges.reduce((a, b) => (dist(b, { x: 1726, z: 2658 }) < dist(a, { x: 1726, z: 2658 }) ? b : a));
/** Heading across the deck from the bank the queue stands on. */
const WEST = deck.angle;
const nav = world.nav(false, 35);
/** A 24-squad queue is across the shipped deck within this (s; on the 5.1 map 51.7 measured, 72.5 without the close-up). */
// 6.1 (mountains with ridges: this map's rivers and roads lie elsewhere): a deck of 65 m, measured 50.6 s with the deck lanes
// (49.4 s without, 89.3 s with the close-up off). 6.3 (roads joined up): another deck of 65 m, 55.2 s (53.2 s, 90.3 s);
// again with the great wonders, which move the towns: a deck of 63 m, 54.8 s (53.7 s, 77.6 s).
const SHIPPED_QUEUE_S = 60;
for (const o of world.aliveUnits) if (dist(o.pos, deck) < 600) o.hp = 0;
world.removeDead();

/** Column share of `u` after one full check cycle (columnMul re-evaluates every COLUMN.checkTicks ticks per unit). */
function share(u: Unit): number {
  for (let k = 0; k < COLUMN.checkTicks; k++) {
    world.tick++;
    columnMul(world, u);
  }
  return u.columnMul ?? 1;
}

/** A moving infantry squad at `along` m before the deck centre (east bank) and `across` m to the side, heading over the deck. */
function squad(along: number, across: number, heading = WEST): Unit {
  const p = { x: deck.x - Math.cos(WEST) * along - Math.sin(WEST) * across, z: deck.z - Math.sin(WEST) * along + Math.cos(WEST) * across };
  const u = world.spawnUnit(0, 'infantry', p);
  u.pos = { x: p.x, z: p.z };
  u.heading = heading;
  u.path = [{ x: p.x + Math.cos(heading) * 300, z: p.z + Math.sin(heading) * 300 }];
  u.pathIdx = 0;
  u.moving = true;
  u.movedAt = world.time;
  return u;
}

function pair(lead: [number, number], follow: [number, number], heading = WEST): { on: number; off: number; state: number } {
  const a = squad(lead[0], lead[1], heading);
  const b = squad(follow[0], follow[1], heading);
  world.spatial.rebuild(world.aliveUnits);
  const on = share(b);
  QUEUE_CLOSEUP_AB.on = false;
  const off = share(b);
  QUEUE_CLOSEUP_AB.on = true;
  const state = crossingState(world, b);
  a.hp = 0;
  b.hp = 0;
  world.removeDead();
  return { on, off, state };
}

describe('5.1 bridge queue close-up (seed 11)', () => {
  it('on the approach a squad in the other deck file (6 m aside), 10 m behind, is not held (it was: one column)', () => {
    const r = pair([90, -COLUMN.footLaneM], [100, COLUMN.footLaneM]);
    expect(r.state).toBe(1);
    expect(r.off).toBeLessThan(0.05);
    expect(r.on).toBe(1);
  });

  it('on the approach a squad 15 m behind in the same lane walks on at the closed-up interval (it stood at the march gap)', () => {
    const r = pair([90, 0], [105, 0]);
    expect(r.state).toBe(1);
    expect(r.off).toBeLessThan(0.05);
    expect(r.on).toBe(1);
  });

  it('bank traffic (walking along the river past the deck, not through it) keeps the round-5 approach rule', () => {
    // Both 90 m off the deck centre on the approach, walking along the bank (across the deck axis); 15 m apart.
    const along = WEST + Math.PI / 2;
    const a = squad(90, 0, along);
    const p = { x: a.pos.x - Math.cos(along) * 15, z: a.pos.z - Math.sin(along) * 15 };
    a.hp = 0;
    world.removeDead();
    const lead = squad(90, 0, along);
    const b = world.spawnUnit(0, 'infantry', p);
    b.pos = { ...p };
    b.heading = along;
    b.path = [{ x: p.x + Math.cos(along) * 300, z: p.z + Math.sin(along) * 300 }];
    b.pathIdx = 0;
    b.moving = true;
    b.movedAt = world.time;
    world.spatial.rebuild(world.aliveUnits);
    expect(crossingState(world, b)).toBe(1);
    const on = share(b);
    QUEUE_CLOSEUP_AB.on = false;
    const off = share(b);
    QUEUE_CLOSEUP_AB.on = true;
    expect(off).toBeLessThan(0.05);
    expect(on).toBe(off);
    lead.hp = 0;
    b.hp = 0;
    world.removeDead();
  });

  it('a squad 6 m behind in the same lane is still held (the column rule stands)', () => {
    const r = pair([90, 0], [96, 0]);
    expect(r.on).toBeLessThan(0.05);
  });

  it('a 24-squad queue crosses the deck in well under the time it took', () => {
    const run = (on: boolean, deckLanes: boolean): number => {
      QUEUE_CLOSEUP_AB.on = on;
      DECK_LANE_AB.on = deckLanes;
      const goal = nav.nearestPassable({ x: deck.x + Math.cos(WEST) * 220, z: deck.z + Math.sin(WEST) * 220 }, 60)!;
      const units: Unit[] = [];
      for (let k = 0; k < 24; k++) {
        const q: V2 = { x: deck.x - Math.cos(WEST) * (90 + Math.floor(k / 4) * 16) + (k % 4) * 10, z: deck.z - Math.sin(WEST) * (90 + Math.floor(k / 4) * 16) };
        units.push(world.spawnUnit(0, 'infantry', nav.nearestPassable(q, 30)!));
      }
      world.spatial.rebuild(world.aliveUnits);
      for (const u of units) moveTo(world, u, goal, true);
      const t0 = world.time;
      let done = -1;
      for (let i = 0; i < 400 * world.tickHz && done < 0; i++) {
        world.tick++;
        world.spatial.rebuild(world.aliveUnits);
        for (const u of units) {
          if (u.path.length === 0 && dist(u.pos, goal) > 12 && i % world.tickHz === 0) moveTo(world, u, goal);
          updateMovement(world, u);
        }
        if (units.every((u) => dist(u.pos, goal) < dist(deck, goal) - deck.length / 2 - 10)) done = world.time - t0;
      }
      for (const u of units) u.hp = 0;
      world.removeDead();
      QUEUE_CLOSEUP_AB.on = true;
      DECK_LANE_AB.on = true;
      return done;
    };
    // The close-up's own share is measured without the deck lanes (deckLane.ts), which shorten the queue with and
    // without it; the shipped pair is held to an absolute time, so both cases getting slow does not pass.
    const off = run(false, false);
    const on = run(true, false);
    const shipped = run(true, true);
    process.stdout.write(`QUEUE CLOSEUP 24 squads all across: off ${off.toFixed(1)} s, on ${on.toFixed(1)} s, on with deck lanes ${shipped.toFixed(1)} s\n`);
    expect(on).toBeGreaterThan(0);
    expect(off < 0 || on < off * 0.7).toBe(true);
    expect(shipped).toBeGreaterThan(0);
    expect(shipped).toBeLessThanOrEqual(SHIPPED_QUEUE_S);
  }, 240_000);
});
