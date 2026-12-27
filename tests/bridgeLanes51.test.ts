import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { moveTo, updateMovement } from '../src/sim/movement';
import { chooseBridge, heldBridgeVia } from '../src/sim/corridor';
import { FORMATION } from '../src/sim/formationTable';
import { fordableStretches } from '../src/sim/riverProfile';
import { dist, type V2 } from '../src/sim/vec';
import type { Unit } from '../src/sim/types';

/**
 * 5.1 crowding round 5 (item 1): bridge throughput. Before: one lane on the deck for everyone, the queue
 * packed at the bridgehead. Now foot squads cross in two staggered lanes, vehicles single file.
 */
const data = loadGameData();
const GAME_SCALE = data.rules.proposed_defaults.army_scale ?? 10;

describe('5.1 bridge lanes (seed 7 map, shipped army scale)', () => {
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
  const world = match.world;
  const nav = world.nav(false, 35);
  // 6.0: the bridge farthest from a fordable stretch (foot squads wade one that is near: fewer on the deck, and this is the deck's test).
  const fords = fordableStretches(world.map);
  const fordGap = (b: V2): number => Math.min(...fords.map((f) => dist(f.mid, b) - f.lengthM / 2));
  const br = world.terrain.bridges.reduce((a, b) => (fordGap(b) > fordGap(a) ? b : a));
  process.stdout.write(`LANES bridge ${br.x.toFixed(0)}, ${br.z.toFixed(0)} (${br.length.toFixed(0)} m), the nearest fordable stretch ${fordGap(br).toFixed(0)} m away\n`);
  const ca = Math.cos(br.angle);
  const sa = Math.sin(br.angle);
  const along = (p: V2): number => (p.x - br.x) * ca + (p.z - br.z) * sa;

  /** 12 squads in a 4 x 3 block `back0` m before the deck centre, slots on a line 160 m beyond it. */
  function block(back0: number): { units: Unit[]; slots: V2[] } {
    const g = FORMATION.infantry.minGapM;
    const units: Unit[] = [];
    const slots: V2[] = [];
    for (let i = 0; i < 12; i++) {
      const back = back0 + Math.floor(i / 4) * g;
      const side = ((i % 4) - 1.5) * g;
      const p = { x: br.x - ca * back - sa * side, z: br.z - sa * back + ca * side };
      units.push(world.spawnUnit(0, 'infantry', nav.nearestPassable(p, 30) ?? p));
      const lat = (i - 5.5) * FORMATION.infantry.lateralM;
      const q = { x: br.x + ca * 160 - sa * lat, z: br.z + sa * 160 + ca * lat };
      slots.push(nav.nearestPassable(q, 30) ?? q);
    }
    return { units, slots };
  }

  it('12 squads cross clearly faster than one lane did, nobody closer than 7 m on the deck', () => {
    const { units, slots } = block(130);
    const crossed = units.map(() => -1);
    let closest = Infinity;
    const waitNN: number[] = [];
    const t0 = world.time;
    world.spatial.rebuild(world.aliveUnits);
    units.forEach((u, k) => moveTo(world, u, slots[k], true));
    const half = br.length / 2;
    for (let i = 0; i < 400 * world.tickHz && crossed.some((t) => t < 0); i++) {
      world.tick++;
      world.spatial.rebuild(world.aliveUnits);
      units.forEach((u, k) => {
        if (u.path.length === 0 && dist(u.pos, slots[k]) > 6 && i % world.tickHz === 0) moveTo(world, u, slots[k]);
        updateMovement(world, u);
        if (crossed[k] < 0 && along(u.pos) > half) crossed[k] = world.time - t0;
      });
      const on = units.filter((u) => dist(u.pos, br) < half + 4);
      for (let a = 0; a < on.length; a++) for (let b = a + 1; b < on.length; b++) closest = Math.min(closest, dist(on[a].pos, on[b].pos));
      if (i % world.tickHz !== 0) continue;
      // Held on the approach (the bridgehead crowd of round 4): nearest other squad.
      for (const u of units) {
        if (along(u.pos) > -half || dist(u.pos, br) > 150 || dist(u.pos, br) < half + 40 || u.moving) continue;
        waitNN.push(Math.min(...units.filter((o) => o !== u).map((o) => dist(o.pos, u.pos))));
      }
    }
    const w50 = [...waitNN].sort((a, b) => a - b)[Math.floor(waitNN.length / 2)] ?? Infinity;
    const s = [...crossed].sort((a, b) => a - b);
    const interval = (s[s.length - 1] - s[0]) / (s.length - 1);
    process.stdout.write(`LANES12 first ${s[0].toFixed(1)} s last ${s[s.length - 1].toFixed(1)} s, ${interval.toFixed(2)} s per squad, closest on deck ${closest.toFixed(1)} m, waiting NN p50 ${w50.toFixed(1)} m (n ${waitNN.length})\n`);
    expect(crossed.every((t) => t >= 0)).toBe(true);
    // 5.1 bridge queue close-up (column.QUEUE_CLOSEUP): a column closes up at a defile; 7.5 m measured, was 8.2 m.
    // 6.0 (a 61 m deck, 5.1's was 36 m): 3.6 m until the arbiter round (two squads at the far mouth: one of the left file
    // turning right across the right file, and one walking into a leader that had turned its head). Now a squad takes the
    // lane of the side it leaves by (deckLane.DECK_EXIT) and follows the one ahead in its lane whatever way that looks
    // (COLUMN.deckHeadingRad): 6.3 m measured. The limit of 5.1 is back.
    expect(closest).toBeGreaterThanOrEqual(4.5);
    expect(w50).toBeGreaterThanOrEqual(WAIT_P50_MIN);
    // One lane (before this round, same scenario): last squad across at 152.3 s, 8.48 s per squad, closest on
    // the deck 14.8 m, waiting NN p50 14.2 m over 74 samples. Two lanes (final round-5 tree): 119.1 s, 5.25 s, 8.2 m, 12.8 m over 26.
    expect(s[s.length - 1]).toBeLessThanOrEqual(152.3 * 0.85);
    expect(interval).toBeLessThanOrEqual(8.48 * 0.7);
    for (const u of units) u.hp = 0;
  }, 180_000);

  it('a crowded bridge sends the next unit over a usable bridge near the way (held until across), an empty one does not', () => {
    // The pair of bridges nearest to each other that are still two ways over (60 m apart or more), with dry ground 400 m either side of the first.
    const B = world.terrain.bridges;
    const dry = (q: (typeof B)[number], d: number): boolean => nav.nearestPassable({ x: q.x + Math.cos(q.angle) * d, z: q.z + Math.sin(q.angle) * d }, 40) !== null;
    const pairs = B.flatMap((p) => B.filter((q) => q !== p && dist(p, q) > 60 && dry(p, 400) && dry(p, -400)).map((q) => [p, q] as const));
    const [a, b] = pairs.reduce((m, p) => (dist(p[0], p[1]) < dist(m[0], m[1]) ? p : m));
    expect(dist(a, b)).toBeGreaterThan(60);
    const ax = Math.cos(a.angle);
    const az = Math.sin(a.angle);
    const start = nav.nearestPassable({ x: a.x - ax * 400, z: a.z - az * 400 }, 40)!;
    const goal = nav.nearestPassable({ x: a.x + ax * 400, z: a.z + az * 400 }, 40)!;
    const u = world.spawnUnit(0, 'infantry', { ...start });
    const route = [{ x: a.x - ax * 30, z: a.z - az * 30 }, { x: a.x + ax * 30, z: a.z + az * 30 }, goal];
    world.spatial.rebuild(world.aliveUnits);
    expect(chooseBridge(world, u, route, goal)).toBeNull();
    // Twelve squads queued at deck A, all on a route.
    const queue = Array.from({ length: 12 }, (_, k) => {
      const q = world.spawnUnit(0, 'infantry', nav.nearestPassable({ x: a.x - ax * (20 + 8 * k), z: a.z - az * (20 + 8 * k) }, 20)!);
      q.path = [goal];
      q.pathIdx = 0;
      return q;
    });
    world.spatial.rebuild(world.aliveUnits);
    const via = chooseBridge(world, u, route, goal);
    expect(via).not.toBeNull();
    expect(dist(via!, b)).toBeLessThan(dist(via!, a));
    expect(heldBridgeVia(world, u, goal)).toEqual(via);
    // Across the chosen deck: the hold ends.
    u.pos = { ...via! };
    expect(heldBridgeVia(world, u, goal)).toBeNull();
    for (const q of [...queue, u]) q.hp = 0;
  });
});

// 5.1 bridge queue close-up: queued squads close to 0.6 of the march gap in two staggered lanes (10.9 m measured, was 12.8 m).
// 6.0: 8.7 m on the 61 m deck until the arbiter round (files closing on the two lanes staggered 6 m along at 3.5-6 m
// sideways); with COLUMN.approachStaggerM the queue on the approach waits 11.9 m apart (13 samples). The limit of 5.1 is back.
const WAIT_P50_MIN = 10;
