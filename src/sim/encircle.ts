import type { Faction, Front, Objective } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import { everybodyIn, gatherStalled } from './duelStorm';
import { massesOn, PRESS } from './press';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 5.1 crowding round 4 (Lead decision): the finisher keeps its finish, but at most
 * `maxAssaultFronts` fronts assault the finish capital. The faction's further fronts take the enemy's
 * settlements round that capital on its far and flank sides (encirclement: they cut its supply and
 * its retreat) and join the assault only when an assaulting front is spent. Diagnosis
 * (.probe/5.1/crowd, seed 7): every front of a faction went for one capital (faction 2: 8 fronts,
 * 424 units, at 1209 s), all through one corridor and onto one storm ring.
 */
export const ENCIRCLE = {
  /** Fronts of one faction assaulting one capital at once. */
  maxAssaultFronts: 4,
  /** An assaulting front with fewer field units than this is spent: a fresh front takes its place. */
  spentUnits: 12,
  /** Encirclement targets: enemy-held settlements within this of its capital (m) … */
  reachM: 1800,
  /** … and at least this far from it (the capital's own ground is the assault's). */
  minFromCapitalM: 300,
  /** … at least this far round from the bearing toward our capital, seen from theirs (flank and far side). */
  minOffAxis: 60 * DEG,
} as const;

/** A/B switch for headless comparisons (scripts only): off = every finisher front assaults the capital (pre-5.1). */
export const ENCIRCLE_AB = { on: true };

function fieldUnits(world: World, f: Faction): Map<number, number> {
  const n = new Map<number, number>();
  for (const u of world.aliveUnits) {
    if (u.owner !== f.id || u.hp <= 0 || u.fixed || isSupplyTruck(u.def)) continue;
    n.set(u.frontId, (n.get(u.frontId) ?? 0) + 1);
  }
  return n;
}

/**
 * The finisher's assaulting fronts on capital `fin`, from front state only (snapshot-safe): fronts
 * already ordered on it and not spent stay (the strongest, up to the cap); free places go to the
 * strongest other fronts.
 */
export function assaultFronts(world: World, f: Faction, fin: number): ReadonlySet<number> {
  const size = fieldUnits(world, f);
  const max = everybodyIn(world, f, fin) || gatherStalled(world, f, fin) ? Infinity : massesOn(world, f, fin) ? PRESS.assaultFronts : ENCIRCLE.maxAssaultFronts; // 5.1 press.ts, duelStorm.ts
  const n = (s: Front): number => size.get(s.id) ?? 0;
  const byStrength = (a: Front, b: Front): number => n(b) - n(a) || a.id - b.id;
  const fit = f.fronts.filter((s) => !s.manualTarget && n(s) >= ENCIRCLE.spentUnits);
  const on = fit.filter((s) => s.targetCity === fin).sort(byStrength).slice(0, max);
  const out = new Set(on.map((s) => s.id));
  for (const s of fit.filter((x) => !out.has(x.id)).sort(byStrength)) {
    if (out.size >= max) break;
    out.add(s.id);
  }
  return out;
}

/** Enemy-held settlements round capital `fin` on its flanks and far side, farthest round from our axis first. */
export function encircleTargets(world: World, f: Faction, fin: number): Objective[] {
  const cap = world.hqPos(fin);
  const axis = headingTo(cap, world.hqPos(f.id));
  return world.objectives
    .filter((o) => o.owner === fin && dist(o.pos, cap) >= ENCIRCLE.minFromCapitalM && dist(o.pos, cap) <= ENCIRCLE.reachM
      && Math.abs(angleDiff(headingTo(cap, o.pos), axis)) >= ENCIRCLE.minOffAxis)
    .sort((a, b) => Math.abs(angleDiff(headingTo(cap, b.pos), axis)) - Math.abs(angleDiff(headingTo(cap, a.pos), axis)) || a.id.localeCompare(b.id));
}

/** Settlements round capital `fin` on its flanks and far side (the encirclement band) that faction `f` holds. */
export function heldEncircling(world: World, f: number, fin: number): Objective[] {
  const cap = world.hqPos(fin);
  const axis = headingTo(cap, world.hqPos(f));
  return world.objectives.filter((o) => o.owner === f && o.kind !== 'point' && dist(o.pos, cap) >= ENCIRCLE.minFromCapitalM && dist(o.pos, cap) <= ENCIRCLE.reachM
    && Math.abs(angleDiff(headingTo(cap, o.pos), axis)) >= ENCIRCLE.minOffAxis);
}

/**
 * Where front `s` of the finisher attacks: the finish capital when it is one of the assaulting fronts
 * (or nothing is left to encircle), else its encirclement objective (its current target while still
 * one, else the first not taken by another front).
 */
export function finishAim(world: World, f: Faction, s: Front, fin: number): V2 {
  if (!ENCIRCLE_AB.on) return world.hqPos(fin);
  if (assaultFronts(world, f, fin).has(s.id)) return world.hqPos(fin);
  const targets = encircleTargets(world, f, fin);
  const keep = targets.find((o) => o.id === s.targetObjective);
  if (keep) return keep.pos;
  const others = new Set(f.fronts.filter((x) => x !== s && x.targetObjective !== null).map((x) => x.targetObjective));
  const pick = targets.find((o) => !others.has(o.id)) ?? targets[0];
  return pick ? pick.pos : world.hqPos(fin);
}
