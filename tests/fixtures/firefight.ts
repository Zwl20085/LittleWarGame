import { inflateSync } from 'node:zlib';
import ground from './firefightGround.json';
import type { GameData } from '../../src/data/types';
import { createMatch, updateVisibility } from '../../src/sim/sim';
import { thinkUnit } from '../../src/sim/behavior';
import { updateProjectiles, updateWeapons } from '../../src/sim/combat';
import type { FrontInfo } from '../../src/sim/frontai';
import { updateMorale } from '../../src/sim/morale';
import { updateHeight, updateMovement } from '../../src/sim/movement';
import { serviceRoutes } from '../../src/sim/routeQueue';
import { type Building, Ground } from '../../src/sim/terrain';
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

/**
 * The ground of the fights (firefightGround.json): folds, woods, a stream and the houses of the villages round two bare fields, taken from the generated
 * maps of seeds 7 and 11 as they were before the capitals got four ring roads. A firefight is tuned to its ground, and where a map
 * has flat open country is a matter of the map generator, so the fight brings its own: heights (2 cm steps, from the field's middle) and
 * ground kinds of `nx` x `nz` cells, laid with their corner `ox`, `oz` cells from the middle; houses as x, z (m from the middle), w, d, h, rot, kind.
 * `above` is how far the middle lies above the mean of the country round it: sight and optics from a height hang on it.
 * `fx`, `fz`: where in its cell the middle lies.
 */
interface Patch { readonly nx: number; readonly nz: number; readonly ox: number; readonly oz: number; readonly fx: number; readonly fz: number; readonly above: number; readonly heights: string; readonly ground: string; readonly houses: readonly (readonly (string | number)[])[] }
const GROUND: Readonly<Record<string, Patch>> = ground;
/** How far the patch eases into the country round it (m), and how far it lies from both headquarters (vision 900 m). */
const EASE_M = 60;
const FROM_HQ_M = 1000;
/** And from the edge of the land (the sea lies round it): a squad that breaks needs country to run through. */
const FROM_EDGE_M = 500;

/** Mean height of the country 300 - 900 m round `c`. */
function countryM(world: World, c: V2): number {
  const t = world.terrain;
  let sum = 0;
  let n = 0;
  for (let r = 300; r <= 900; r += 150) for (let k = 0; k < 16; k++) {
    const p = { x: c.x + Math.cos((k * Math.PI) / 8) * r, z: c.z + Math.sin((k * Math.PI) / 8) * r };
    if (!t.inBounds(p.x, p.z)) continue;
    sum += t.heightAt(p.x, p.z);
    n++;
  }
  return sum / Math.max(1, n);
}

/** Lay the ground of `mapSeed` (7 where there is none) where the fewest houses stand, which make way; the field's middle. Null: no room on this map. */
function layField(world: World, mapSeed: number): V2 | null {
  const t = world.terrain;
  const g = GROUND[mapSeed] ?? GROUND[7];
  const heights = new Int16Array(new Uint8Array(inflateSync(Buffer.from(g.heights, 'base64'))).buffer);
  const kinds = inflateSync(Buffer.from(g.ground, 'base64')).toString('latin1');
  // The houses in the way of the field with its middle at cell i, j; null: too near a headquarters.
  const inWay = (i: number, j: number): Building[] | null => {
    const c = { x: i * t.cell, z: j * t.cell };
    if (world.factions.some((f) => Math.hypot(world.hqPos(f.id).x - c.x, world.hqPos(f.id).z - c.z) < FROM_HQ_M)) return null;
    const x0 = (i + g.ox) * t.cell;
    const z0 = (j + g.oz) * t.cell;
    return t.buildings.filter((b) => b.x > x0 - 15 && b.z > z0 - 15 && b.x < x0 + g.nx * t.cell + 15 && b.z < z0 + g.nz * t.cell + 15);
  };
  let spot: { i: number; j: number; houses: Building[] } | null = null;
  const e = Math.ceil(FROM_EDGE_M / t.cell);
  const land = world.map.sea?.land ?? { x0: 0, z0: 0, x1: t.width, z1: t.depth };
  const [i0, i1, j0, j1] = [land.x0 / t.cell + e, land.x1 / t.cell - e, land.z0 / t.cell + e, land.z1 / t.cell - e].map(Math.round);
  for (let i = Math.max(i0, 2 - g.ox); i < Math.min(i1, t.nx - 2 - g.ox - g.nx) && spot?.houses.length !== 0; i += 4) for (let j = Math.max(j0, 2 - g.oz); j < Math.min(j1, t.nz - 2 - g.oz - g.nz); j += 4) {
    const houses = inWay(i, j);
    if (houses && (!spot || houses.length < spot.houses.length)) spot = { i, j, houses };
    if (spot?.houses.length === 0) break;
  }
  if (spot) {
    const { i, j } = spot;
    for (const b of spot.houses) t.buildings.splice(t.buildings.indexOf(b), 1);
    const h0 = countryM(world, { x: i * t.cell, z: j * t.cell }) + g.above;
    const ease = Math.ceil(EASE_M / t.cell);
    for (let b = -ease; b < g.nz + ease; b++) for (let a = -ease; a < g.nx + ease; a++) {
      const x = i + g.ox + a;
      const z = j + g.oz + b;
      if (x < 0 || z < 0 || x >= t.nx || z >= t.nz) continue;
      const pa = Math.max(0, Math.min(g.nx - 1, a));
      const pb = Math.max(0, Math.min(g.nz - 1, b));
      const out = Math.max(Math.abs(a - pa), Math.abs(b - pb)) / ease;
      const k = z * t.nx + x;
      t.heights[k] = (h0 + heights[pb * g.nx + pa] / 50) * (1 - out) + t.heights[k] * out;
      if (out === 0) t.ground[k] = Number(kinds[b * g.nx + a]) as Ground;
    }
    const far = { x: (g.nx + ease) * t.cell, z: (g.nz + ease) * t.cell };
    const c = { x: (i + g.fx) * t.cell, z: (j + g.fz) * t.cell };
    for (const [x, z, w, d, h, rot, kind] of g.houses) t.buildings.push({ x: c.x + Number(x), z: c.z + Number(z), w: Number(w), d: Number(d), h: Number(h), rot: Number(rot), kind: kind as Building['kind'] });
    (t as unknown as { rasterizeBuildings(): void }).rasterizeBuildings();
    world.onTerrainChanged?.({ x: c.x - far.x, z: c.z - far.z }, { x: c.x + far.x, z: c.z + far.z });
    return c;
  }
  return null;
}

/** A match emptied of its armies, with a bare field centred on `c`. `seed` picks map and rolls. */
export function openField(data: GameData, mapSeed = 7): Field {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: mapSeed, difficulty: 'normal', playerSlot: 0, armyScale: 1, mapSize: 'medium' });
  const world = m.world;
  world.tick = 20 * 200;
  const c = layField(world, mapSeed);
  if (!c) throw new Error(`no room for the field on map seed ${mapSeed}`);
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

/** Ground under the woods of `grove`, by cell. */
const GROVES = new WeakMap<World, Map<number, Ground>>();

/** Empty the field for the next fight (the dice go on: another realisation); five minutes later, so every memo lapses. */
export function clear(f: Field): void {
  for (const u of f.world.units.values()) u.hp = 0;
  f.world.removeDead();
  f.world.forts.length = 0;
  for (const [k, g] of GROVES.get(f.world) ?? []) f.world.terrain.ground[k] = g;
  GROVES.delete(f.world);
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

/** A small wood round `p`, `r` m across the middle: the cover a bare field has none of. It is gone with the next `clear`. */
export function grove(f: Field, p: V2, r = 8): void {
  const t = f.world.terrain;
  const was = GROVES.get(f.world) ?? GROVES.set(f.world, new Map()).get(f.world)!;
  for (let k = 0; k < t.ground.length; k++) {
    if (Math.hypot((k % t.nx) * t.cell - p.x, Math.floor(k / t.nx) * t.cell - p.z) > r) continue;
    if (!was.has(k)) was.set(k, t.ground[k] as Ground);
    t.ground[k] = Ground.Forest;
  }
}

/** A finished pillbox at `p` facing `facing`. */
export function pillbox(f: Field, owner: number, p: V2, facing: number): Fort {
  const d = f.world.data.rules.construction.defensive.structures.find((s) => s.id === 'pillbox')!;
  const fort = { id: f.world.newId(), owner, kind: 'pillbox', pos: { ...p }, facing, hp: d.max_hp, maxHp: d.max_hp, progress: 1, occupant: null, occupants: [], capacity: d.capacity } as Fort;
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
