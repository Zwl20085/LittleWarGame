import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { buildGameData } from '../src/data/loader';
import { MOVE_SCALE_AB } from '../src/data/moveScale';
import { marchClock, moveScale, scaledLead } from '../src/sim/moveScale';
import { MAX_STEP_M, MOTOR, motorSpeed, moveTo, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 movement-speed scale (data/moveScale.ts, sim/moveScale.ts): one factor on every unit's speed, nothing else. */
const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const dataAt = (k?: number): ReturnType<typeof buildGameData> => {
  const { move_speed_scale: _drop, ...rest } = JSON.parse(rd('rules.json')) as Record<string, unknown>;
  return buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify(k === undefined ? rest : { ...rest, move_speed_scale: k }));
};
const worldAt = (k: number): World => createMatch(dataAt(k), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true }).world;

afterEach(() => { MOVE_SCALE_AB.on = true; });

describe('movement-speed scale', () => {
  it('ships at 2 or more', () => {
    expect(loadGameData().moveScale).toBeGreaterThanOrEqual(2);
  });

  it('multiplies the speed of every unit type once and nothing else', () => {
    const a = dataAt();
    const b = dataAt(3);
    expect(a.moveScale).toBe(1);
    for (const [id, u] of a.units) expect(b.units.get(id)).toEqual({ ...u, speed: u.speed * 3 });
    expect([...b.weapons]).toEqual([...a.weapons]);
  });

  it('is 1 when switched off, and refuses a value that is not a positive number', () => {
    MOVE_SCALE_AB.on = false;
    expect(dataAt(3).moveScale).toBe(1);
    expect(dataAt(3).units).toEqual(dataAt().units);
    for (const k of [0, -1]) expect(() => dataAt(k)).toThrow();
  });

  it('scales the truck-borne speed and march time in the sim', () => {
    const w = worldAt(3);
    expect(moveScale(w)).toBe(3);
    expect(motorSpeed(w)).toBeCloseTo(MOTOR.speed * 3);
    expect(marchClock(w, 100)).toBe(300);
  });

  it('leads a faster target so that what is not led stays as at scale 1', () => {
    const lead1 = (d: number): number => Math.min(60, d * 0.8);
    expect(scaledLead(50, 1, lead1)).toBe(40);
    for (const k of [2, 3]) for (const d of [10, 50, 120]) expect(d * k - scaledLead(d * k, k, lead1)).toBeCloseTo(d - lead1(d));
    expect(scaledLead(20, 2, () => 0)).toBe(10);
  });
});

/** Drive one unit alone along `goal`; per tick the distance moved, and the ticks taken. */
function drive(w: World, u: Unit, goal: V2, maxTicks: number): { ticks: number; biggest: number; end: V2; blocked: number } {
  moveTo(w, u, goal);
  let biggest = 0; let blocked = 0; let ticks = 0;
  // (A partial route is continued stretch by stretch: done once it has stood for 3 s.)
  for (let still = 0; ticks < maxTicks && still < 60; ticks++) {
    w.tick++;
    const was = { ...u.pos };
    updateMovement(w, u);
    biggest = Math.max(biggest, dist(was, u.pos));
    still = dist(was, u.pos) > 0.001 ? 0 : still + 1;
    if (!w.navFor(u).walkableXZ(u.pos.x, u.pos.z)) blocked++;
  }
  return { ticks: ticks - 60, biggest, end: { ...u.pos }, blocked };
}

describe('fast movement stays on its route', () => {
  it.each([['light_tank', 2], ['light_tank', 3], ['infantry', 3]])('%s at scale %d reaches the same goal in proportionally less time', (id, k) => {
    const res = [1, k].map((scale) => {
      const w = worldAt(scale);
      for (const o of [...w.units.values()]) { o.hp = 0; w.units.delete(o.id); }
      w.spatial.rebuild([]);
      const hq = w.hqPos(0);
      const nav = w.nav(id !== 'infantry', id === 'infantry' ? 35 : 22);
      const from = nav.nearestPassable(w.cityOf(0).exit, 80)!;
      const to = nav.nearestPassable({ x: (hq.x + w.hqPos(1).x) / 2, z: (hq.z + w.hqPos(1).z) / 2 }, 200)!;
      return drive(w, w.spawnUnit(0, id, from, 0), to, 40_000);
    });
    const [slow, fast] = res;
    expect(slow.ticks).toBeGreaterThan(1000);
    expect(dist(slow.end, fast.end)).toBeLessThan(8);
    expect(slow.ticks / fast.ticks).toBeGreaterThan(k * 0.85);
    expect(slow.ticks / fast.ticks).toBeLessThan(k * 1.15);
    expect(fast.blocked).toBeLessThanOrEqual(slow.blocked + 2);
    expect(slow.biggest).toBeLessThanOrEqual(MAX_STEP_M);
  });
});
