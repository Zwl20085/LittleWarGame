import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { BRIDGE_REQUEUE_AB } from '../src/sim/corridor';
import { moveTo, updateMovement } from '../src/sim/movement';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/**
 * 5.1 frozen assault clusters (soak seed 3, 263-600 s: 25 of 29 stuck episodes). Diagnosis
 * (.probe/5.1/eng2/chain3_b.log): faction 2's assault front, ~40 squads, queued in one column chain at
 * the deck at (1737, 2689) while a second deck 100 m west (1640, 2736) stood empty; the routes were
 * horizon stretches (partial = true is normal there), the head of the chain was moving, and the back of
 * the queue waited minutes. Every squad had chosen its deck while the queue was short, the deck load
 * counted the same crowd for both decks, and nobody in the queue weighed the decks again.
 */
describe('5.1 bridge queue re-choice (seed 5 map)', () => {
  const data = loadGameData();
  const run = (on: boolean): { across: number; deckB: number; longestHold: number } => {
    BRIDGE_REQUEUE_AB.on = on;
    const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 5, difficulty: 'normal', playerSlot: 0, spectate: true });
    const world = match.world;
    const near = (p: V2): typeof world.terrain.bridges[number] => world.terrain.bridges.reduce((a, b) => (dist(b, p) < dist(a, p) ? b : a));
    const deckA = near({ x: 2547, z: 3344 });
    const deckB = near({ x: 2559, z: 3265 });
    expect(dist(deckA, deckB)).toBeGreaterThan(60);
    expect(dist(deckA, deckB)).toBeLessThan(110);
    const ahead = { x: Math.cos(deckA.angle), z: Math.sin(deckA.angle) };
    /** `f` m on from deck A over it, `l` m to its right. */
    const at = (f: number, l: number): V2 => ({ x: deckA.x + ahead.x * f - ahead.z * l, z: deckA.z + ahead.z * f + ahead.x * l });
    // An empty stage: the opening armies stay where they are; only the queue moves.
    for (const o of world.aliveUnits) if (dist(o.pos, deckA) < 500) o.hp = 0;
    world.removeDead();
    const nav = world.navFor(world.spawnUnit(2, 'infantry', at(-120, 0)));
    world.removeDead();
    // The two decks of the soak are gone from the maps since. The same scene at two decks of another map that stand side by side over one river, 80 m apart:
    // the queue starts 90 m and more short of deck A in fours, the goal lies 320 m beyond it.
    const goal = nav.nearestPassable(at(320, 0), 60)!;
    const units: Unit[] = [];
    for (let k = 0; k < 32; k++) {
      const p = nav.nearestPassable(at(-90 - Math.floor(k / 4) * 14, (k % 4) * 14 - 21), 30)!;
      units.push(world.spawnUnit(2, 'infantry', p));
    }
    world.spatial.rebuild(world.aliveUnits);
    for (const u of units) moveTo(world, u, goal, true);
    const side = (p: V2): number => Math.sign((p.x - deckA.x) * Math.cos(deckA.angle) + (p.z - deckA.z) * Math.sin(deckA.angle));
    const goalSide = side(goal);
    const heldFor = new Map<number, number>();
    const usedB = new Set<number>();
    let longestHold = 0;
    let across = -1;
    for (let i = 0; i < 400 * world.tickHz; i++) {
      world.tick++;
      world.spatial.rebuild(world.aliveUnits);
      for (const u of units) {
        // The order is re-given every second while the unit stands short of its goal (as the AI's think does).
        if (u.path.length === 0 && dist(u.pos, goal) > 12 && i % world.tickHz === 0) moveTo(world, u, goal);
        updateMovement(world, u);
        if (dist(u.pos, deckB) < deckB.length / 2 + 4) usedB.add(u.id);
        const held = (u.columnMul ?? 1) < 0.05 && side(u.pos) !== goalSide;
        const h = held ? (heldFor.get(u.id) ?? 0) + world.dt : 0;
        heldFor.set(u.id, h);
        longestHold = Math.max(longestHold, h);
      }
      if (units.every((u) => side(u.pos) === goalSide && Math.min(dist(u.pos, deckA), dist(u.pos, deckB)) > 40)) {
        across = world.time;
        break;
      }
    }
    BRIDGE_REQUEUE_AB.on = true;
    return { across, deckB: usedB.size, longestHold };
  };

  it('a squad held in a long queue at one deck re-weighs the decks and the front splits over both', () => {
    const off = run(false);
    const on = run(true);
    process.stdout.write(`REQUEUE off: all across ${off.across.toFixed(1)} s, ${off.deckB} over deck B, longest hold ${off.longestHold.toFixed(1)} s; on: ${on.across.toFixed(1)} s, ${on.deckB} over deck B, longest hold ${on.longestHold.toFixed(1)} s\n`);
    expect(on.across).toBeGreaterThan(0);
    expect(on.deckB).toBeGreaterThanOrEqual(8);
    expect(on.longestHold).toBeLessThan(off.longestHold);
    expect(on.across).toBeLessThan(off.across);
  }, 240_000);
});
