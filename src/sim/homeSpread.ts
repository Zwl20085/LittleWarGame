import { hostileMask } from './spatial';
import type { Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 the home guards of a capital are shared out (homeguardUnit.ts; .probe/5.1/crowd). In a breach every own unit within
 * 400 m is a guard, and all of them were sent to one place: seed 11, 660-1000 s, 127 guards of the capital (639, 2540),
 * 109 posted on one trench line, then 123 bound for the 12 m ring round the HQ, then 119 for the one intruder (72-86
 * squads within 40 m). Now a few hold the point, a few go for each group of intruders (the nearest ones, replaced as they
 * fall), a work gets the squads it has room for, and the rest stand spread round the HQ and fire from there.
 *
 * Four runs from 660 s: peak 32-41 squads within 40 m (72-86), the capital falls at 1110-1130 s (1067-1107 s). Thinner
 * (10 / 14 guards, places 16 m apart) it fell at 1030-1077 s: the guards were beaten one by one.
 */
export const HOME_SPREAD = {
  /** Guards on the HQ point in a breach (one that can capture is enough to stop a capture). */
  onPoint: 14,
  /** Guards sent at one group of intruders; intruders within `groupM` of its first one are one group. */
  perGroup: 28,
  groupM: 40,
  /** Intruders this near the HQ are gone for (m; HOME.sandbagR + 40). */
  reachM: 125,
  /** A guard keeps its errand unless another is nearer by this (m). */
  keepM: 15,
  /** The errands are dealt again this often (s). */
  dealS: 1,
  /** Length of a trench / sandbag line per guard posted on it (m). */
  workM: 4,
  /** Reserve places: rings round the HQ from r0 to r1, this far apart (m). */
  r0M: 34,
  r1M: 190,
  gapM: 11,
} as const;

/** A/B switch (scripts and tests): off = all guards to the point / the nearest intruder / the best work. */
export const HOME_SPREAD_AB = { on: true };

/** What a guard is to do about intruders: hold the point, go for intruder `foe`, or stand by at its place. */
export type Errand = { readonly kind: 'point' } | { readonly kind: 'foe'; readonly foe: number } | { readonly kind: 'reserve' };
const POINT: Errand = { kind: 'point' };
const RESERVE: Errand = { kind: 'reserve' };

interface Who { readonly id: number; readonly pos: V2 }
interface Deal { readonly at: number; readonly breach: boolean; readonly errands: ReadonlyMap<number, Errand> }
/** Per world: owner -> the errands of its guards. */
const deals = new WeakMap<World, Map<number, Deal>>();
/** Per world: owner -> guard -> the reserve place it holds / the work it is posted on. */
const places = new WeakMap<World, Map<number, Map<number, V2>>>();
const works = new WeakMap<World, Map<number, Map<number, number>>>();
/** Per world: owner -> the reserve places round its capital. */
const rings = new WeakMap<World, Map<number, readonly V2[]>>();

function of<T>(m: WeakMap<World, Map<number, T>>, world: World, owner: number, make: () => T): T {
  let byOwner = m.get(world);
  if (!byOwner) m.set(world, (byOwner = new Map()));
  let v = byOwner.get(owner);
  if (v === undefined) byOwner.set(owner, (v = make()));
  return v;
}

const isGuard = (u: Unit | null | undefined, owner: number): u is Unit => !!u && u.hp > 0 && u.owner === owner && u.opRole === 'garrison' && u.opObjective === `hq:${owner}`;

/** First of each group of intruders, nearest the HQ first. Pure. */
export function intruderGroups(foes: readonly Who[], hq: V2): Who[] {
  const byReach = [...foes].sort((a, b) => dist(a.pos, hq) - dist(b.pos, hq) || a.id - b.id);
  return byReach.reduce<Who[]>((g, e) => (g.some((x) => dist(x.pos, e.pos) <= HOME_SPREAD.groupM) ? g : [...g, e]), []);
}

/** Who holds the point (`onPoint` of them), who goes for which group, who stands by: the nearest first, `was` keeps its errand. Pure. */
export function dealErrands(guards: readonly Who[], groups: readonly Who[], hq: V2, onPoint: number, was: ReadonlyMap<number, Errand>): Map<number, Errand> {
  const out = new Map<number, Errand>();
  const take = (at: V2, n: number, errand: Errand): void => {
    const far = (u: Who): number => dist(u.pos, at) - (was.get(u.id)?.kind === errand.kind ? HOME_SPREAD.keepM : 0);
    const free = guards.filter((u) => !out.has(u.id)).sort((a, b) => far(a) - far(b) || a.id - b.id);
    for (const u of free.slice(0, n)) out.set(u.id, errand);
  };
  take(hq, onPoint, POINT);
  for (const g of groups) take(g.pos, HOME_SPREAD.perGroup, { kind: 'foe', foe: g.id });
  return out;
}

/** The errand of home guard `u` (dealt once a second for all the guards of its capital; crews are left out). */
export function errandOf(world: World, u: Unit, breach: boolean): Errand {
  const old = deals.get(world)?.get(u.owner);
  if (old && old.breach === breach && world.time - old.at < HOME_SPREAD.dealS && world.time >= old.at) return old.errands.get(u.id) ?? RESERVE;
  const hq = world.hqPos(u.owner);
  const foes = [...world.spatial.queryOwners(hq.x, hq.z, HOME_SPREAD.reachM, hostileMask(world, u.owner))].filter((e) => e.hp > 0 && world.knows(u.owner, e));
  const guards = world.unitsOf(u.owner).filter((g) => isGuard(g, u.owner) && g.def.kind !== 'crew' && !g.routing && g.behavior !== 'retreat' && g.behavior !== 'recover');
  const errands = dealErrands(guards, intruderGroups(foes, hq), hq, breach ? HOME_SPREAD.onPoint : 0, old?.errands ?? new Map());
  const all = deals.get(world) ?? new Map<number, Deal>();
  deals.set(world, all.set(u.owner, { at: world.time, breach, errands }));
  return errands.get(u.id) ?? RESERVE;
}

/** Places on rings round `hq` about `gapM` apart where `stand` finds ground, the inner ring first. Pure. */
export function reservePlaces(hq: V2, stand: (p: V2) => V2 | null): V2[] {
  const out: V2[] = [];
  for (let r = HOME_SPREAD.r0M; r <= HOME_SPREAD.r1M; r += HOME_SPREAD.gapM) {
    const n = Math.floor((2 * Math.PI * r) / HOME_SPREAD.gapM);
    for (let k = 0; k < n; k++) {
      const p = stand({ x: hq.x + Math.cos((2 * Math.PI * k) / n) * r, z: hq.z + Math.sin((2 * Math.PI * k) / n) * r });
      if (p && out.every((q) => dist(p, q) >= HOME_SPREAD.gapM * 0.75)) out.push({ x: p.x, z: p.z });
    }
  }
  return out;
}

/** The reserve place of guard `u`: the one it holds, else the free one nearest `near` it can walk to (null: none). */
export function reservePlace(world: World, u: Unit, near: V2): V2 | null {
  const held = of(places, world, u.owner, () => new Map<number, V2>());
  const mine = held.get(u.id);
  if (mine) return mine;
  for (const id of [...held.keys()]) if (!isGuard(world.unitAlive(id), u.owner)) held.delete(id);
  const nav = world.nav(false, 35);
  const ring = of(rings, world, u.owner, () => reservePlaces(world.hqPos(u.owner), (p) => nav.nearestPassable(p, HOME_SPREAD.gapM / 2)));
  const taken = new Set(held.values());
  const own = world.navFor(u);
  const free = ring.filter((p) => !taken.has(p)).sort((a, b) => dist(a, near) - dist(b, near));
  const p = free.find((q) => own.connected(u.pos, q)) ?? null;
  if (p) held.set(u.id, p);
  return p;
}

/** Is there room for `u` on work `w` (one guard per `workM` of its length)? */
export function roomOnWork(world: World, u: Unit, w: Fort): boolean {
  if (!HOME_SPREAD_AB.on || !w.start || !w.end) return true;
  const posted = of(works, world, u.owner, () => new Map<number, number>());
  let n = 0;
  for (const [id, fort] of [...posted]) {
    if (!isGuard(world.unitAlive(id), u.owner)) posted.delete(id);
    else if (fort === w.id && id !== u.id) n++;
  }
  return n < Math.max(1, Math.floor(dist(w.start, w.end) / HOME_SPREAD.workM));
}

/** Note that `u` is posted on work `id` (null: on none); a guard on a work gives its reserve place back. */
export function postOnWork(world: World, u: Unit, id: number | null): void {
  const posted = of(works, world, u.owner, () => new Map<number, number>());
  if (id === null) {
    posted.delete(u.id);
    return;
  }
  posted.set(u.id, id);
  places.get(world)?.get(u.owner)?.delete(u.id);
}
