import type { V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage D, step 2: FORWARD DUMPS and the supply tally (leaf module: no sim imports, so settlements.ts and
 * convoy.ts both read it). A dump is cargo on the ground at a party's supply point: trucks unload into it and drive
 * back at once, the party's units draw from it as from a truck. It is lost when the enemy stands on it, and blown up by
 * shells, rockets and bombs (damageDumps); his raiders go for it (groups/raidInput.ts). Not in the
 * snapshot (a loaded game starts with its dumps empty; the trucks fill them again).
 */
export interface Dump {
  readonly id: number;
  readonly owner: number;
  /** The mission it was made for (supplyMission.ts key). */
  readonly key: string;
  readonly pos: V2;
  stock: number;
  /** What it still takes of the enemy's blast; at 0 it goes up. */
  hp: number;
  readonly madeAt: number;
  /** Last time a truck unloaded into it or a unit drew from it. */
  usedAt: number;
}

/** Cargo per side over the match: handed to units (by trucks and dumps), lost (trucks destroyed with cargo, dumps overrun), unloaded into dumps. */
export interface SupplyTally { delivered: number; lost: number; dumped: number; used: number }

/** One howitzer shell or bomb on it, two mortar bombs or a few rockets near it. `m`: the stack's own half width (m). */
export const DUMP = { hp: 110, m: 4, burstM: 14 } as const;

interface Store { seq: number; dumps: Dump[]; tally: SupplyTally[] }
const stores = new WeakMap<World, Store>();
const storeOf = (world: World): Store => {
  let s = stores.get(world);
  if (!s) stores.set(world, (s = { seq: 1, dumps: [], tally: [] }));
  return s;
};

export const dumpsOf = (world: World): readonly Dump[] => storeOf(world).dumps;

export function tallyOf(world: World, f: number): SupplyTally {
  const s = storeOf(world);
  return (s.tally[f] ??= { delivered: 0, lost: 0, dumped: 0, used: 0 });
}

/** The dump of mission `key` within `r` of `p`, made when there is none. */
export function dumpAt(world: World, owner: number, key: string, p: V2, r: number): Dump {
  const s = storeOf(world);
  for (const d of s.dumps) if (d.owner === owner && d.key === key && Math.hypot(d.pos.x - p.x, d.pos.z - p.z) <= r) return d;
  const d: Dump = { id: s.seq++, owner, key, pos: { x: p.x, z: p.z }, stock: 0, hp: DUMP.hp, madeAt: world.time, usedAt: world.time };
  s.dumps.push(d);
  return d;
}

/** The war's dumps as another copy of the world reads them (staff.ts). */
export const copyDumps = (world: World, dumps: readonly Dump[]): void => { storeOf(world).dumps = [...dumps]; };

/** A burst of side `by` at `at` among the enemy's dumps: `fall(d)` is the share of `damage` at `d` metres. What lies in one that is hit hard enough goes up. */
export function damageDumps(world: World, at: V2, radius: number, damage: number, by: number, fall: (d: number) => number): void {
  const s = storeOf(world);
  let gone = false;
  for (const d of s.dumps) {
    const m = Math.hypot(d.pos.x - at.x, d.pos.z - at.z) - DUMP.m;
    if (m >= radius || (by >= 0 && !world.isHostile(d.owner, by))) continue;
    d.hp -= damage * fall(Math.max(0, m));
    if (d.hp > 0) continue;
    gone = true;
    tallyOf(world, d.owner).lost += d.stock;
    if (d.stock < 1) continue;
    world.emit({ t: 'explosion', pos: { x: d.pos.x, y: world.terrain.heightAt(d.pos.x, d.pos.z), z: d.pos.z }, radius: DUMP.burstM, kind: 'he', weapon: 'supply_dump' });
    world.note(d.owner, 'log.dumpBlown', {}, 'warn');
  }
  if (gone) s.dumps = s.dumps.filter((d) => d.hp > 0);
}

export function dropDumps(world: World, gone: (d: Dump) => boolean): void {
  const s = storeOf(world);
  if (s.dumps.some(gone)) s.dumps = s.dumps.filter((d) => !gone(d));
}

/** Nearest dump of `owner` with at least `need` cargo within `r` of `p`. */
export function dumpNear(world: World, owner: number, p: V2, r: number, need = 1): Dump | null {
  let best: Dump | null = null;
  let bd = r;
  for (const d of storeOf(world).dumps) {
    if (d.owner !== owner || d.stock < need) continue;
    const dd = Math.hypot(d.pos.x - p.x, d.pos.z - p.z);
    if (dd < bd) { bd = dd; best = d; }
  }
  return best;
}

/** Cargo handed to each unit since supplyMission last read it (so a mission's USE is its fall of ammunition + what it was given). */
const given = new WeakMap<object, number>();
export const noteGiven = (u: object, cargo: number): void => { given.set(u, (given.get(u) ?? 0) + cargo); };
export function takeGiven(u: object): number {
  const g = given.get(u) ?? 0;
  if (g !== 0) given.set(u, 0);
  return g;
}
