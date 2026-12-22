import { findCover } from './behaviorUtil';
import { claimSpot, inOpen, spotTaken } from './tacticsCover';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 squads halted by an enemy tank spread out (.probe/5.1/crowd). tacticsThreat.avoidTank stops a squad that is
 * not in the open exactly where it stands, so a column walking through a village on its way out stopped as a
 * block: seed 11, 1800-2040 s, 47-56 squads within 40 m by the home exit (2735, 1207), 29-38 of them in
 * tankAlert; seed 5, 1980 s, 61 (52 in tankAlert).
 *
 * Now only `keepN` squads within `crowdR` stay where the alert found them (the lowest ids: the same ones at every
 * think); each of the others walks to cover of its own at a place where fewer than `keepN` stand or are going,
 * never nearer the tank, and waits there. Squads on their own line slot are left alone (formation.ts spaced those).
 */
export const ALERT_SPREAD = {
  /** Friends within this of a halted squad crowd it (m). */
  crowdR: 40,
  /** This many halt within crowdR (22 m apart, the infantry formation gap, 40 m holds about ten; a village has walls for a few more). */
  keepN: 14,
  /** Waiting places are tried on these radii round the squad (m), in this many bearings each. */
  radiiM: [70, 105, 140, 180, 220],
  bearings: 12,
  /** Cover is looked for within this of a tried place (m). */
  coverR: 25,
  /** The walk to the chosen place is kept at most this long (s); no place found: tried again after this long. */
  holdS: 40,
  retryS: 5,
  /** Within this of the chosen place the squad has arrived (m). */
  arriveM: 5,
  /** A squad within this of its line slot stays (m). */
  slotM: 30,
  /** No water on the straight way to the place, sampled every (m): the squad does not go round by a bridge. */
  stepM: 10,
} as const;

/** A/B switch (scripts and tests): off = every squad halts where it stands. */
export const ALERT_SPREAD_AB = { on: true };

interface Move { readonly at: V2 | null; readonly until: number }
const moves = new WeakMap<Unit, Move>();
/** Places given out per world: unit id -> place. */
const given = new WeakMap<World, Map<number, V2>>();
const scratch: Unit[] = [];

/** Is `id` among the `keep` lowest of `ids` (itself included or not)? Pure. */
export function stays(id: number, ids: Iterable<number>, keep: number): boolean {
  let lower = 0;
  for (const o of ids) if (o < id && ++lower >= keep) return false;
  return true;
}

/** Places round `from` on the table's radii, none nearer `tank` than `from` is; the nearest ring first, bearings away from the tank first. Pure. */
export function alertPlaces(from: V2, tank: V2, radii: readonly number[] = ALERT_SPREAD.radiiM, bearings: number = ALERT_SPREAD.bearings): V2[] {
  const away = Math.atan2(from.z - tank.z, from.x - tank.x);
  const d0 = dist(from, tank);
  const turns = Array.from({ length: bearings }, (_, k) => (k % 2 === 0 ? k / 2 : -(k + 1) / 2) * ((2 * Math.PI) / bearings));
  return radii.flatMap((r) => turns.map((a) => ({ x: from.x + Math.cos(away + a) * r, z: from.z + Math.sin(away + a) * r })))
    .filter((p) => dist(p, tank) >= d0);
}

const placesOf = (world: World): Map<number, V2> => {
  let m = given.get(world);
  if (!m) given.set(world, (m = new Map()));
  return m;
};

const counts = (o: Unit): boolean => o.hp > 0 && !o.fixed && !o.mounted && o.ridingTankId == null && !o.rail;

/** The side's squads standing within crowdR of `p` (not those walking to a place elsewhere) or walking to one within it. */
function crowdAt(world: World, u: Unit, p: V2): number {
  const m = placesOf(world);
  let n = 0;
  for (const o of world.spatial.queryOwners(p.x, p.z, ALERT_SPREAD.crowdR, 1 << u.owner, scratch)) {
    if (o.id !== u.id && counts(o) && !m.has(o.id) && dist(o.pos, p) <= ALERT_SPREAD.crowdR) n++;
  }
  for (const [id, at] of m) {
    if (id !== u.id && world.units.get(id)?.owner === u.owner && dist(at, p) <= ALERT_SPREAD.crowdR) n++;
  }
  return n;
}

function dryWay(world: World, a: V2, b: V2): boolean {
  const n = Math.ceil(dist(a, b) / ALERT_SPREAD.stepM);
  for (let k = 1; k <= n; k++) {
    const g = world.terrain.groundAt(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n);
    if (g === Ground.Water || g === Ground.Ford) return false;
  }
  return true;
}

/** The nearest free covered place round `u` with room, or null. */
function findPlace(world: World, u: Unit, tank: V2): V2 | null {
  const nav = world.navFor(u);
  const d0 = dist(u.pos, tank);
  for (const p of alertPlaces(u.pos, tank)) {
    if (!world.terrain.inBounds(p.x, p.z) || crowdAt(world, u, p) >= ALERT_SPREAD.keepN) continue;
    const c = findCover(world, u, p, ALERT_SPREAD.coverR, tank);
    if (!c || dist(c, tank) < d0 || !nav.walkableXZ(c.x, c.z) || spotTaken(world, u, c) || !dryWay(world, u.pos, c)) continue;
    return { x: c.x, z: c.z };
  }
  return null;
}

/** Places of squads that are gone, have arrived or whose time is up are given back. */
function prune(world: World): void {
  const m = placesOf(world);
  for (const [id, at] of m) {
    const o = world.units.get(id);
    if (!o || o.hp <= 0 || world.time >= (moves.get(o)?.until ?? -1) || dist(o.pos, at) <= ALERT_SPREAD.arriveM) m.delete(id);
  }
}

/** Where a squad halted by `tank` goes to stand clear of the crowd round it, or null: it halts here. `slot`: its line slot. */
export function alertPost(world: World, u: Unit, tank: V2, slot: V2 | null): V2 | null {
  if (!ALERT_SPREAD_AB.on || u.def.kind !== 'infantry') return null;
  const m = moves.get(u);
  if (m && world.time < m.until) {
    // On its way: goes on unless the tank would be there first.
    return m.at && dist(u.pos, m.at) > ALERT_SPREAD.arriveM && dist(m.at, tank) >= dist(u.pos, m.at) ? m.at : null;
  }
  if (inOpen(world, u) || (slot && dist(u.pos, slot) <= ALERT_SPREAD.slotM)) return null;
  const near = world.spatial.queryOwners(u.pos.x, u.pos.z, ALERT_SPREAD.crowdR, 1 << u.owner, []).filter((o) => counts(o) && dist(o.pos, u.pos) <= ALERT_SPREAD.crowdR);
  if (near.length <= ALERT_SPREAD.keepN || stays(u.id, near.map((o) => o.id), ALERT_SPREAD.keepN)) return null;
  prune(world);
  const at = findPlace(world, u, tank);
  moves.set(u, { at, until: world.time + (at ? ALERT_SPREAD.holdS : ALERT_SPREAD.retryS) });
  if (at) {
    placesOf(world).set(u.id, at);
    claimSpot(world, u, at);
  }
  return at;
}
