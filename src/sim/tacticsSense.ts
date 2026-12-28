import { fullValue, isSupplyTruck } from './formulas';
import { unitValue } from './strength';
import { ARMOUR_FACING_AB, arcHit } from './armourFacing';
import { contactDistance } from './frontai';
import { yields } from './routTactics';
import { hostileMask } from './spatial';
import { TACTICS } from './tacticsTable';
import type { Unit } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 contact sensing for one unit think: what a trained soldier knows about the fight around
 * him. One owner-filtered spatial query per think, skipped outright far behind the line (the
 * faction's enemy-distance grid). The result is a module scratch object, valid until the next
 * call (thinkUnit is sequential): callers must not keep it.
 */
export interface Sense {
  /** Shot at (suppressed or damaged) in the last TACTICS.underFireS seconds. */
  underFire: boolean;
  /** Under fire, or a known enemy whose weapon reaches me (or mine reaches it). */
  contact: boolean;
  /** A known enemy who fights nobody (a supply truck, a broken squad) in my own range: nobody is in contact by it, but it is shot at. */
  quarry: boolean;
  /** Value-weighted centre of the known armed enemies in range of the sense (valid when there is a `nearest`). */
  readonly threat: { x: number; z: number };
  enemyValue: number;
  /** Nearest known armed enemy and its distance. */
  nearest: Unit | null;
  nearestD: number;
  /** Nearest known enemy tank whose gun reaches me (x TACTICS.tankDangerK). */
  tank: Unit | null;
  tankD: number;
}

const S: Sense = { underFire: false, contact: false, quarry: false, threat: { x: 0, z: 0 }, enemyValue: 0, nearest: null, nearestD: Infinity, tank: null, tankD: Infinity };
const SC: Unit[] = [];

/** Armoured enough that small arms cannot hurt it (the rule combat.canEngage uses). */
export const armoured = (u: Unit): boolean => u.def.kind === 'vehicle' && u.def.armorSide > 20;

/** Does weapon of `u` hurt armour? */
export const hasAntiTank = (u: Unit): boolean => (u.primary?.penetration ?? 0) >= TACTICS.atPenetration;

/** Is a shot from `from` on `t`'s flank or rear? Stage E: by the arcs of the hit rule (ARMOUR_FACING); with that off, the 5.1 aspect (flankDeg). */
export function flankShot(from: V2, t: Unit): boolean {
  if (ARMOUR_FACING_AB.on) return arcHit(t.heading, headingTo(t.pos, from)) !== 'front';
  return Math.abs(angleDiff(t.heading, headingTo(t.pos, from))) >= TACTICS.flankDeg * DEG;
}

export function underFire(world: World, u: Unit): boolean {
  return world.time - u.lastSuppressedAt < TACTICS.underFireS || world.time - u.lastDamagedAt < TACTICS.underFireS;
}

/** The enemy's trucks a side may shoot at, listed anew every half second (where they are, and whether they are known, is asked at each look). */
const TRUCKS = new WeakMap<World, { at: number; list: Unit[] }[]>();
function quarryNear(world: World, u: Unit): boolean {
  const r = u.primary?.range ?? 0;
  if (r <= 0) return false;
  let of = TRUCKS.get(world);
  if (!of) TRUCKS.set(world, (of = []));
  let c = of[u.owner];
  if (!c || world.tick < c.at || world.tick - c.at >= world.tickHz / 2) of[u.owner] = c = { at: world.tick, list: world.aliveUnits.filter((e) => isSupplyTruck(e.def) && world.isHostile(u.owner, e.owner)) };
  // (a truck holds no ground: the enemy-distance grid below says nothing about it)
  return c.list.some((e) => e.hp > 0 && e.rail?.stage !== 'aboard' && dist(u.pos, e.pos) <= r && world.isHostile(u.owner, e.owner) && world.knows(u.owner, e));
}

/** Sense the fight around `u` (see Sense). */
export function sense(world: World, u: Unit): Sense {
  S.underFire = underFire(world, u);
  S.contact = S.underFire;
  S.quarry = quarryNear(world, u);
  S.enemyValue = 0;
  S.nearest = null;
  S.nearestD = Infinity;
  S.tank = null;
  S.tankD = Infinity;
  S.threat.x = u.pos.x;
  S.threat.z = u.pos.z;
  // Far behind the line (the faction's enemy-distance grid; absent before the first front pass): nothing to sense.
  if (!S.underFire && world.frontInfo[u.owner] && contactDistance(world, u.owner, u.pos) > TACTICS.senseR + TACTICS.senseGridSlackM) return S;
  const myRange = u.primary?.range ?? 0;
  let sx = 0;
  let sz = 0;
  let all = 0;
  for (const e of world.spatial.queryOwners(u.pos.x, u.pos.z, TACTICS.senseR, hostileMask(world, u.owner), SC)) {
    if (e.hp <= 0 || !e.primary || e.ridingTankId != null || e.rail?.stage === 'aboard' || !world.knows(u.owner, e)) continue;
    const d = dist(u.pos, e.pos);
    if (d > TACTICS.senseR) continue;
    // (6.0: a broken squad stops nobody, routTactics.ts. It is fired at as it runs: let go unhurt, it was mended and back in the line minutes later)
    if (yields(e)) { if (d <= myRange) S.quarry = true; continue; }
    // (where the danger is: whoever is armed, at his full price; how strong it is: as he stands)
    const v = fullValue(e.def);
    all += v;
    sx += e.pos.x * v;
    sz += e.pos.z * v;
    S.enemyValue += unitValue(e);
    if (d < S.nearestD) {
      S.nearestD = d;
      S.nearest = e;
    }
    const reach = e.primary.range * TACTICS.contactRangeK;
    if (d <= reach || d <= myRange) S.contact = true;
    if (armoured(e) && !isSupplyTruck(e.def) && e.primary.penetration > 0 && d <= e.primary.range * TACTICS.tankDangerK && d < S.tankD) {
      S.tankD = d;
      S.tank = e;
    }
  }
  if (all > 0) {
    S.threat.x = sx / all;
    S.threat.z = sz / all;
  }
  return S;
}

/** A copy of the threat centre (for callers that store it). */
export const threatOf = (s: Sense): V2 => ({ x: s.threat.x, z: s.threat.z });
