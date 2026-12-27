import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { MARCH } from '../src/sim/formationTable';
import { goalState } from '../src/sim/goalState';
import { GOAL, MOVE_CONTRACT_AB } from '../src/sim/goalTable';
import { isMarching, longRouteNav, MARCH_AB } from '../src/sim/march';
import { moveTo, speedOf } from '../src/sim/movement';
import { beltRules } from '../src/sim/beltTable';
import { beltSecond } from '../src/sim/beltWorks';
import { newBay } from '../src/sim/fieldworks';
import type { NavGrid } from '../src/sim/nav';
import { completeTail, ROUTE_TAIL_AB } from '../src/sim/routeTail';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.2 routes that say when they end short, enter / leave limits, foot slots, failed goals. */
let w: World;
beforeAll(() => {
  w = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 13, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
});
beforeEach(() => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.spatial.rebuild(w.aliveUnits);
});
afterEach(() => {
  MARCH_AB.hold = true;
  MARCH_AB.mounted = true;
  ROUTE_TAIL_AB.on = true;
  MOVE_CONTRACT_AB.slots = true;
});

const spawn = (kind: string, p: V2, owner = 0): Unit => {
  const u = w.spawnUnit(owner, kind, { ...p });
  u.pos = { ...p };
  return u;
};

describe('the last leg of a flow-field route', () => {
  /** A closed cell with open ground of the main region beside it. */
  const closed = (nav: NavGrid, from: V2): V2 => {
    const r = nav.regionFrom(from);
    for (let x = 200; x < w.terrain.width - 200; x += 8) for (let z = 200; z < w.terrain.depth - 200; z += 8) {
      if (nav.regionAt({ x, z }) === 0 && nav.reachableNear({ x, z }, r, 16) && dist(from, { x, z }) > 300) return { x, z };
    }
    throw new Error('none');
  };

  it('ends short of a closed goal cell: partial, not complete (complete with the switch off)', () => {
    const nav = w.nav(true, 15);
    const from = nav.nearestPassable(w.cityOf(0).exit, 200)!;
    const goal = closed(nav, from);
    const on = nav.pathByField(from, goal);
    expect(on).toMatchObject({ ok: true, partial: true, bestEffort: true, tail: true });
    ROUTE_TAIL_AB.on = false;
    expect(nav.pathByField(from, goal)).toMatchObject({ ok: true, partial: false });
  });

  it('is finished on the unit\'s own grid when that can', () => {
    const leg = { ok: true as const, points: [{ x: 9, z: 0 }], partial: false };
    const short = { ok: true as const, points: [{ x: 0, z: 0 }], partial: true, bestEffort: true as const, tail: true as const };
    const goal = { x: 9, z: 0 };
    expect(completeTail({ passable: () => true, findPath: () => leg }, short, goal)).toEqual({ ok: true, points: [{ x: 0, z: 0 }, goal], partial: false });
    expect(completeTail({ passable: () => true, findPath: () => ({ ...leg, partial: true }) }, short, goal)).toBe(short);
    expect(completeTail({ passable: () => false, findPath: () => leg }, short, goal)).toBe(short);
  });
});

describe('a failed goal', () => {
  it('is blocked and not planned again unchanged before GOAL.retryS', () => {
    const u = spawn('infantry', w.nav(false, 35).nearestPassable(w.cityOf(0).exit, 200)!);
    const nav = w.navFor(u);
    const goal = { x: u.pos.x + 60, z: u.pos.z };
    const real = nav.findPath.bind(nav);
    let asked = 0;
    nav.findPath = () => { asked++; return { ok: false, reason: 'UNREACHABLE' }; };
    const detour = w.terrain.detour;
    w.terrain.detour = () => null;
    try {
      moveTo(w, u, goal);
      expect(goalState(u)).toMatchObject({ state: 'blocked', reason: 'route' });
      const n = asked;
      for (let i = 0; i < (GOAL.retryS - 1) * w.tickHz; i++) { w.tick++; moveTo(w, u, goal); }
      expect(asked).toBe(n);
      for (let i = 0; i < 2 * w.tickHz; i++) { w.tick++; moveTo(w, u, goal); }
      expect(asked).toBeGreaterThan(n);
    } finally {
      nav.findPath = real;
      w.terrain.detour = detour;
    }
  });
});

describe('enter and leave limits', () => {
  it('posture: deployed at contactRadiusM, marching again only beyond contactLeaveM', () => {
    const p = w.nav(true, 18).nearestPassable({ x: w.terrain.width / 2, z: w.terrain.depth / 2 }, 200)!;
    const u = spawn('medium_tank', p);
    const foe = spawn('infantry', p, 1);
    const far = (m: number): boolean => {
      foe.pos = { x: p.x + m, z: p.z };
      w.spatial.rebuild(w.aliveUnits);
      return isMarching(w, u);
    };
    const between = (MARCH.contactRadiusM + MARCH.contactLeaveM) / 2;
    expect(far(between)).toBe(true);
    expect(far(MARCH.contactRadiusM - 20)).toBe(false);
    expect(far(between)).toBe(false);
    expect(far(MARCH.contactLeaveM + 20)).toBe(true);
    expect(far(between)).toBe(true);
    far(MARCH.contactRadiusM - 20);
    MARCH_AB.hold = false;
    expect(far(between)).toBe(true);
  });

  it('a squad on its trucks takes the wheeled march grid, on foot its own', () => {
    const u = spawn('infantry', w.cityOf(0).exit);
    const own = w.navFor(u);
    expect(longRouteNav(w, u, own, 900)).toBe(own);
    u.mounted = true;
    expect(longRouteNav(w, u, own, 900)).toBe(w.nav(true, 22, true, true));
    MARCH_AB.mounted = false;
    expect(longRouteNav(w, u, own, 900)).toBe(own);
  });

});

describe('wire of a level 4 belt', () => {
  it('slows a squad and a tank of the enemy by its table values', () => {
    const p = w.nav(true, 15).nearestPassable({ x: w.terrain.width / 2, z: w.terrain.depth / 2 }, 200)!;
    const bay = newBay(w, 0, { x: p.x - 8, z: p.z }, { x: p.x + 8, z: p.z }, Math.PI / 2, 1);
    bay.tier = 3;
    const wire = beltRules(w)!.levels[3].wire!;
    const at = { x: bay.pos.x + Math.cos(bay.facing) * wire.front_m, z: bay.pos.z + Math.sin(bay.facing) * wire.front_m };
    const units = (['infantry', 'medium_tank'] as const).map((k) => spawn(k, at, 1));
    const before = units.map((u) => speedOf(w, u, 0));
    w.forts.push(bay);
    w.spatial.rebuild(w.aliveUnits);
    beltSecond(w, () => true);
    expect(wire.foot_mul).toBeLessThan(1);
    expect(speedOf(w, units[0], 0)).toBeCloseTo(before[0] * wire.foot_mul);
    expect(speedOf(w, units[1], 0)).toBeCloseTo(before[1] * wire.vehicle_mul);
    w.forts.splice(w.forts.indexOf(bay), 1);
  });
});
