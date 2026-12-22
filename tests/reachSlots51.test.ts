import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { assemblySlots, type AssemblyPlan } from '../src/sim/frontAssembly';
import { heldPoints, REACH_SLOTS, REACH_SLOTS_AB, reachablePoint, reachSlots, sameGround, type Reach } from '../src/sim/reachSlots';
import { createMatch } from '../src/sim/sim';
import type { Front, Unit } from '../src/sim/types';
import { dist, headingTo, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 front slots, long-route goals and assembly slots a vehicle can get to and keep (reachSlots.ts). */
const data = loadGameData();

afterEach(() => { REACH_SLOTS_AB.on = true; REACH_SLOTS_AB.goal = true; REACH_SLOTS_AB.hold = true; });

/** Open ground (region 1) with a closed pocket (region 2) for 100 < x < 200 and rock (0) for x >= 900. */
const regionAt = (p: V2): number => (p.x >= 900 ? 0 : p.x > 100 && p.x < 200 ? 2 : 1);
const nav = (reach: number, small = 20): Reach => ({
  regionAt, regionFrom: regionAt, regionCells: (r: number) => (r === 1 ? 10_000 : r === 2 ? small : 0),
  reachableNear: (p: V2, region: number, maxDist = 48) => {
    if (regionAt(p) === region) return p;
    const q = { x: p.x < 150 ? 100 : 200, z: p.z };
    return region === 1 && dist(p, q) <= Math.min(reach, maxDist) ? q : null;
  },
});

describe('a slot on the ground of its vehicle (reachablePoint)', () => {
  it('stays when the vehicle can get to it', () => {
    const slot = { x: 300, z: 0 };
    expect(reachablePoint(nav(500), { x: 0, z: 0 }, slot)).toBe(slot);
  });

  it('moves from a pocket to the nearest own ground', () => {
    expect(reachablePoint(nav(500), { x: 0, z: 0 }, { x: 180, z: 0 })).toEqual({ x: 200, z: 0 });
  });

  it('steps back along the line to the vehicle when no own ground is near, at worst to the vehicle', () => {
    const p = reachablePoint(nav(0), { x: 0, z: 0 }, { x: 180, z: 0 });
    expect(regionAt(p)).toBe(1);
    expect(p.x).toBeGreaterThan(100 - REACH_SLOTS.backStepM);
    expect(reachablePoint(nav(0), { x: 99, z: 0 }, { x: 101, z: 0 })).toEqual({ x: 99, z: 0 });
  });

  it('is left alone for a vehicle that squeezed into a pocket itself', () => {
    const slot = { x: 300, z: 0 };
    expect(reachablePoint(nav(500), { x: 150, z: 0 }, slot)).toBe(slot);
  });
});

describe('the shared goal of a long route (sameGround)', () => {
  const cellOf = (n: V2): V2 => n;

  it('drops a cell in a pocket and keeps one on the goal\'s ground', () => {
    const f = sameGround(nav(500), { x: 300, z: 0 }, cellOf);
    expect(f({ x: 150, z: 0 })).toBeNull();
    expect(f({ x: 256, z: 0 })).toEqual({ x: 256, z: 0 });
  });

  it('keeps any cell for a goal in a pocket, and with the switch off', () => {
    expect(sameGround(nav(500), { x: 150, z: 0 }, cellOf)).toBe(cellOf);
    REACH_SLOTS_AB.goal = false;
    expect(sameGround(nav(500), { x: 300, z: 0 }, cellOf)).toBe(cellOf);
  });
});

describe('assembly points kept between plans (heldPoints)', () => {
  const units = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const pts = [{ x: 0, z: 0 }, { x: 50, z: 0 }, { x: 500, z: 0 }];

  it('gives each unit the free point nearest its last one, one unit per point', () => {
    const last = new Map([[1, { x: 45, z: 0 }], [2, { x: 48, z: 0 }]]);
    expect([...heldPoints(units, pts, last)]).toEqual([[1, 1], [2, 0]]);
  });

  it('frees a unit whose point is gone, and everybody with the switch off', () => {
    const last = new Map([[1, { x: 500 - REACH_SLOTS.holdM - 1, z: 0 }], [3, { x: 500, z: 0 }]]);
    expect([...heldPoints(units, pts, last)]).toEqual([[3, 2]]);
    REACH_SLOTS_AB.hold = false;
    expect(heldPoints(units, pts, last).size).toBe(0);
  });
});

const makeWorld = (): World => {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 13, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  w.spatial.rebuild(w.aliveUnits);
  return w;
};

/** A vehicle-passable cell in a small region of its own (a closed pocket), on open connected ground around it. */
function pocketOf(w: World, u: Unit): V2 {
  const grid = w.navFor(u);
  const own = grid.regionFrom(u.pos);
  for (let x = 200; x < 3600; x += 8) for (let z = 200; z < 3600; z += 8) {
    const r = grid.regionAt({ x, z });
    if (r !== 0 && r !== own && grid.regionCells(r) < 100) return { x, z };
  }
  throw new Error('no closed pocket on this map');
}

describe('in a match (reachSlots, assemblySlots)', () => {
  it('moves a tank\'s slot out of a closed pocket, leaves a squad\'s, and nothing with the switch off', () => {
    const w = makeWorld();
    const s = w.factions[0].fronts[0];
    const at = w.terrain.freeNear(w.hqPos(0), 200);
    const tank = w.spawnUnit(0, 'medium_tank', at, s.id);
    const squad = w.spawnUnit(0, 'infantry', at, s.id);
    const slot = pocketOf(w, tank);
    const slots = { [tank.id]: slot, [squad.id]: slot };
    const out = reachSlots(w, [tank, squad], slots);
    const grid = w.navFor(tank);
    expect(grid.regionAt(out[tank.id])).toBe(grid.regionFrom(tank.pos));
    expect(out[squad.id]).toBe(slot);
    expect(slots[tank.id]).toBe(slot);
    REACH_SLOTS_AB.on = false;
    expect(reachSlots(w, [tank, squad], slots)).toBe(slots);
  });

  const deal = (w: World, s: Front, us: Unit[]): Record<number, V2> => {
    const slots: Record<number, V2> = {};
    const bearing = headingTo(s.targetPos, w.hqPos(0));
    const plan: AssemblyPlan = { point: s.targetPos, facing: 0, radius: 470, bearing, gathering: true, waiting: new Set(us.map((u) => u.id)), wave: new Set() };
    assemblySlots(w, w.factions[0], s, plan, us, slots);
    return slots;
  };

  it('keeps the assembly slots while the units change places on the way; dealt afresh with the switch off', () => {
    const w = makeWorld();
    const s = w.factions[0].fronts[0];
    s.targetPos = { ...w.hqPos(1) };
    const at = w.hqPos(0);
    const us = Array.from({ length: 12 }, (_, i) => w.spawnUnit(0, 'light_tank', w.terrain.freeNear({ x: at.x + i * 20, z: at.z }, 60), s.id));
    const swap = (): void => { const ps = us.map((u) => ({ ...u.pos })).reverse(); us.forEach((u, i) => { u.pos = ps[i]; }); };
    const first = deal(w, s, us);
    expect(new Set(Object.values(first).map((p) => `${p.x},${p.z}`)).size).toBe(us.length);
    swap();
    expect(deal(w, s, us)).toEqual(first);
    REACH_SLOTS_AB.hold = false;
    expect(deal(w, s, us)).not.toEqual(first);
  });
});
