import { FIELDWORKS_TABLE } from './fieldworksTable';
import { RINGS } from './formationTable';
import { defendingHome } from './homeguard';
import { ringLayout, type ArcShare } from './ringSlots';
import { threatCentre } from './terrainai';
import { POST_SHARE_AB, sharedPosts } from './trenchPosts';
import { trenchSlotsForLine } from './trenchSlots';
import type { Faction, Front, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 crowding round 4: a front recalled to defend its capital holds the capital's perimeter
 * (RINGS.homeR0M out, facing the known threat) instead of a block of lineSlot slots centred on the
 * HQ (seed 7, 605 s: three home fronts, 214 units, on one 17 m grid round the HQ, with 32 trucks
 * parked among them). Fronts defending the same capital share the arc. Finished own trenches near the
 * capital give their bays as posts first.
 */

/** A/B switch for headless comparisons (scripts only): off = the pre-round-4 home block (lineSlot at the HQ). */
export const HOME_RING_AB = { on: true };

/** Sub-arc of `s` among the faction's home-defence fronts (ordered by id). */
function homeShare(f: Faction, s: Front): ArcShare {
  const ids = f.fronts.filter((o) => o === s || defendingHome(o)).map((o) => o.id).sort((a, b) => a - b);
  return { idx: Math.max(0, ids.indexOf(s.id)), k: Math.max(1, ids.length) };
}

/** n slots on the home perimeter arc of front `s` (innermost ring first). */
export function homeRing(world: World, f: Faction, s: Front, n: number): V2[] {
  const hq = world.hqPos(f.id);
  const threat = threatCentre(world, f.id, hq, RINGS.homeThreatM);
  const bearing = threat ? headingTo(hq, threat) : headingTo(hq, world.cityOf(f.id).exit);
  const town = world.map.towns.find((t) => dist(t, hq) < t.r);
  return ringLayout({ centre: hq, bearing, halfArc: RINGS.homeHalfArc, r0: RINGS.homeR0M, n, share: homeShare(f, s), townR: town?.r ?? 0 });
}

/**
 * Foot squads of a home front take the free bays of the finished own trenches within
 * RINGS.homeTrenchM of the HQ (nearest pairs, measured from each squad's ring slot; a squad already
 * in a bay keeps it). One squad per bay over all the side's fronts (trenchPosts.ts). Writes into `slots`.
 */
export function manCapitalTrenches(world: World, f: Faction, s: Front, liners: readonly Unit[], slots: Record<number, V2>): void {
  const hq = world.hqPos(f.id);
  const foot = liners.filter((u) => u.def.kind === 'infantry' && !FIELDWORKS_TABLE.bayNever.includes(u.def.id));
  if (foot.length === 0) return;
  const bays: V2[] = [];
  for (const w of world.forts) {
    if (w.owner !== f.id || w.kind !== 'trench' || w.hp <= 0 || w.progress < 1 || !w.start || !w.end || dist(w.pos, hq) > RINGS.homeTrenchM) continue;
    for (const p of trenchSlotsForLine(world, f.id, w.start, w.end, foot.length, undefined, true)) bays.push(p.pos);
  }
  const posts = POST_SHARE_AB.home ? sharedPosts(world, f, s, bays) : bays;
  if (posts.length === 0) return;
  const from = (u: Unit): V2 => (u.fortId !== null ? u.pos : slots[u.id] ?? u.pos);
  const pairs: { i: number; u: Unit; d: number }[] = [];
  for (let i = 0; i < posts.length; i++) for (const u of foot) pairs.push({ i, u, d: dist(from(u), posts[i]) });
  pairs.sort((p, q) => p.d - q.d || p.i - q.i || p.u.id - q.u.id);
  const taken = new Set<number>();
  const used = new Set<number>();
  for (const { i, u } of pairs) {
    if (taken.has(i) || used.has(u.id)) continue;
    taken.add(i);
    used.add(u.id);
    slots[u.id] = { ...posts[i] };
  }
}
