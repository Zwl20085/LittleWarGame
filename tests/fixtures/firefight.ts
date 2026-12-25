import type { GameData } from '../../src/data/types';
import { createMatch, updateVisibility } from '../../src/sim/sim';
import { thinkUnit } from '../../src/sim/behavior';
import { updateProjectiles, updateWeapons } from '../../src/sim/combat';
import type { FrontInfo } from '../../src/sim/frontai';
import { updateMorale } from '../../src/sim/morale';
import { updateHeight, updateMovement } from '../../src/sim/movement';
import { serviceRoutes } from '../../src/sim/routeQueue';
import { Ground } from '../../src/sim/terrain';
import type { Fort, Unit } from '../../src/sim/types';
import type { V2 } from '../../src/sim/vec';
import type { World } from '../../src/sim/world';

/**
 * Scripted firefights on a bare field (5.1 engagement round; tests and probes): the unit executor, movement,
 * morale and weapons of sim.step run as in a match, without the force plan, economy or supply, so the
 * orders a test writes stay as written.
 */
export interface Field { readonly world: World; readonly c: V2; readonly shots: Shot[] }
export interface Shot { readonly t: number; readonly u: Unit; readonly moving: boolean; readonly target: Unit | null }

/** Half length (attack axis) and half width of the bare field, and its largest height difference (m). */
const HALF = 120;
const HALF_Z = 60;
const RELIEF = 10;

function bare(world: World, c: V2): boolean {
  const t = world.terrain;
  let lo = Infinity;
  let hi = -Infinity;
  for (let x = -HALF; x <= HALF; x += 10) for (let z = -HALF_Z; z <= HALF_Z; z += 10) {
    const p = { x: c.x + x, z: c.z + z };
    if (!t.inBounds(p.x, p.z) || t.groundAt(p.x, p.z) !== Ground.Open || t.coverAt(p.x, p.z) !== 0) return false;
    const h = t.heightAt(p.x, p.z);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  return hi - lo < RELIEF;
}

function findBare(world: World): V2 | null {
  for (let x = HALF + 20; x < world.terrain.width - HALF; x += 25) {
    for (let z = HALF_Z + 20; z < world.terrain.depth - HALF_Z; z += 25) if (bare(world, { x, z })) return { x, z };
  }
  return null;
}

/** A match emptied of its armies, with a bare field centred on `c`. `seed` picks map and rolls. */
export function openField(data: GameData, mapSeed = 7): Field {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: mapSeed, difficulty: 'normal', playerSlot: 0, armyScale: 1, mapSize: 'medium' });
  const world = m.world;
  world.tick = 20 * 200;
  const c = findBare(world);
  if (!c) throw new Error(`no bare field on map seed ${mapSeed}`);
  world.frontInfo = world.factions.map(() => ({ cells: [], enemyDist: new Float32Array([100]), nx: 1, nz: 1, cell: 1e6 }) as unknown as FrontInfo);
  const shots: Shot[] = [];
  const emit = world.emit.bind(world);
  (world as { emit: World['emit'] }).emit = (e) => {
    if (e.t === 'muzzle') {
      const u = world.aliveUnits.find((o) => o.lastFiredAt === world.time && Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z) < 4);
      if (u) shots.push({ t: world.time, u, moving: u.moving, target: world.unitAlive(u.targetId) });
    }
    emit(e);
  };
  const f = { world, c, shots };
  clear(f);
  return f;
}

/** Empty the field for the next fight (the dice go on: another realisation); five minutes later, so every memo lapses. */
export function clear(f: Field): void {
  for (const u of f.world.units.values()) u.hp = 0;
  f.world.removeDead();
  f.world.forts.length = 0;
  f.world.projectiles.length = 0;
  f.world.tick += 20 * 300;
  f.world.spatial.rebuild([]);
  f.shots.length = 0;
}

/** Point of the field: `x` m along the attack axis, `z` m across, from its centre. */
export const at = (f: Field, x: number, z = 0): V2 => ({ x: f.c.x + x, z: f.c.z + z });

/** What a side does in the fight: `take` ground (its squads assault) or `hold` it. Squads put down later carry it as their group's order. */
export interface Side { purpose: 'take' | 'hold'; facing: number }
const SIDES = new WeakMap<World, Record<number, Side>>();
const sideOf = (f: Field, owner: number): Side => {
  const all = SIDES.get(f.world) ?? SIDES.set(f.world, {}).get(f.world)!;
  return (all[owner] ??= { purpose: 'hold', facing: owner === 0 ? 0 : Math.PI });
};
export function setSide(f: Field, owner: number, purpose: Side['purpose']): void {
  sideOf(f, owner).purpose = purpose;
}

/** Depth of a squad's area round its place (m). */
const AREA_M = 40;
export function order(f: Field, u: Unit, slot: V2): void {
  const s = sideOf(f, u.owner);
  u.order6 = { groupId: 1 + u.owner, role: s.purpose === 'take' ? 'assault' : 'line', purpose: s.purpose, area: { a: { ...slot }, b: { ...slot }, depthM: AREA_M }, facing: s.facing, revision: (u.order6?.revision ?? 0) + 1 };
}

export function squad(f: Field, owner: number, id: string, p: V2, slot: V2 | null = null): Unit {
  const u = f.world.spawnUnit(owner, id, p);
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.y = f.world.terrain.heightAt(p.x, p.z);
  u.behavior = 'advance';
  u.ammo = 1;
  order(f, u, slot ?? p);
  return u;
}

/** A finished piece of field works at `p` facing `facing`, `len` m long (field cover: a point). */
export function work(f: Field, owner: number, kind: 'trench' | 'field_cover', p: V2, facing: number, len = 12): Fort {
  const ax = -Math.sin(facing);
  const az = Math.cos(facing);
  const fort = {
    id: f.world.newId(), owner, kind, pos: { ...p }, facing, progress: 1, hp: 5000, occupant: null, occupants: [],
    ...(kind === 'trench' ? { start: { x: p.x - (ax * len) / 2, z: p.z - (az * len) / 2 }, end: { x: p.x + (ax * len) / 2, z: p.z + (az * len) / 2 } } : {}),
  } as unknown as Fort;
  f.world.forts.push(fort);
  return fort;
}

/** One tick of the fight (sim.step order, without AI planning and economy). */
export function tick(f: Field): void {
  const w = f.world;
  const units = w.aliveUnits;
  w.spatial.rebuild(units);
  for (const u of units) if (u.hp > 0 && w.time >= u.thinkAt) {
    thinkUnit(w, u);
    u.thinkAt = w.time + 0.4 + ((u.id * 7) % 10) / 50;
  }
  for (const u of units) if (u.hp > 0) {
    updateMorale(w, u, w.dt);
    updateMovement(w, u);
    updateHeight(w, u);
  }
  serviceRoutes(w);
  if (w.tick % 10 === 0) updateVisibility(w);
  for (const u of units) updateWeapons(w, u);
  for (const apply of w.deferred) apply();
  w.deferred.length = 0;
  updateProjectiles(w);
  w.fx.length = 0;
  w.removeDead();
  w.tick++;
}

/** Run `s` seconds, or until `done`; returns the seconds run. */
export function run(f: Field, s: number, done: () => boolean = () => false, each: () => void = () => undefined): number {
  const t0 = f.world.time;
  while (f.world.time - t0 < s && !done()) {
    tick(f);
    each();
  }
  return f.world.time - t0;
}
