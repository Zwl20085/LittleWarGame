import { retreatToward } from './supplyState';
import { findCover, placeFor } from './behaviorUtil';
import { enemyDistance, safeRear } from './frontai';
import { boundOrder } from './frontref';
import { moveTo, stop } from './movement';
import { hostileMask } from './spatial';
import type { Sense } from './tacticsSense';
import { LADDER_AB, REFLEX } from './squadTable';
import { TACTICS } from './tacticsTable';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';
import { restS } from './routTactics';

/**
 * 5.1 item 5, self-preservation. A squad losing badly (under fire, hurt / pinned / wavering, and
 * outweighed locally) falls back one bound to cover behind it, again while it is still losing,
 * instead of dying in place (in cover too: cover reduces fire, it does not stop it). A routing unit
 * runs to a rally point just behind the line, not to the capital, and a broken unit that is not
 * badly hurt regroups there until its morale is back. A front on a binding order keeps its units.
 */

interface FallMemo { dest: V2 | null; until: number; rout: V2 | null; routAt: number; regroup: boolean; /** Regroups at least until then (routTactics.ts). */ rest?: number }
const memos = new WeakMap<Unit, FallMemo>();
const SC: Unit[] = [];

function memoOf(u: Unit): FallMemo {
  let m = memos.get(u);
  if (!m) memos.set(u, (m = { dest: null, until: -1e9, rout: null, routAt: -1e9, regroup: false }));
  return m;
}

/** Friendly armed value (hp-weighted) within friendR of u, u included. */
export function friendlyValue(world: World, u: Unit): number {
  const hostile = hostileMask(world, u.owner);
  let v = 0;
  for (const o of world.spatial.query(u.pos.x, u.pos.z, TACTICS.friendR, SC)) {
    if (o.hp <= 0 || !o.primary || o.routing || (hostile & (1 << o.owner)) !== 0 || isSupplyTruck(o.def)) continue;
    if (dist(o.pos, u.pos) > TACTICS.friendR) continue;
    v += (o.def.costP + o.def.costM) * (o.hp / o.def.maxHp);
  }
  return v;
}

/** Is `u` losing its fight badly? `k`: x TACTICS.losingRatio, by role (5.2 squadTable.ROLES). */
export function losing(world: World, u: Unit, sn: Sense, k = 1): boolean {
  if (!sn.underFire || sn.enemyValue <= 0 || u.fixed) return false;
  const hurt = u.hp < u.def.maxHp * TACTICS.losingHp || u.moraleState === 'pinned' || u.wavering;
  return hurt && friendlyValue(world, u) / sn.enemyValue < TACTICS.losingRatio * k;
}

/** Point one bound back from u: away from the threat and toward home. */
export function boundBack(u: Unit, threat: V2, home: V2, m: number): V2 {
  const ax = u.pos.x - threat.x;
  const az = u.pos.z - threat.z;
  const al = Math.hypot(ax, az) || 1;
  const hx = home.x - u.pos.x;
  const hz = home.z - u.pos.z;
  const hl = Math.hypot(hx, hz) || 1;
  const dx = ax / al + hx / hl;
  const dz = az / al + hz / hl;
  const l = Math.hypot(dx, dz) || 1;
  return { x: u.pos.x + (dx / l) * m, z: u.pos.z + (dz / l) * m };
}

/** Behaviour hook (foot squads, crews, tanks in their executor): returns true while falling back. */
export function fallBack(world: World, u: Unit, s: Front, sn: Sense, threat: V2, home: V2, k = 1): boolean {
  // 5.2: a binding order is carried out only within survival (REFLEX.boundHp).
  if (boundOrder(s) && !(LADDER_AB.on && u.hp < u.def.maxHp * REFLEX.boundHp)) return false;
  const m = memoOf(u);
  if (m.dest && world.time < m.until && dist(u.pos, m.dest) > 4) {
    moveTo(world, u, m.dest);
    u.status = 'status.fallingBackBound';
    return true;
  }
  m.dest = null;
  if (enemyDistance(world, u.owner, u.pos) >= TACTICS.fallbackSafeM || !losing(world, u, sn, k)) return false;
  const p = boundBack(u, threat, home, TACTICS.fallbackBoundM);
  m.dest = findCover(world, u, p, TACTICS.fallbackCoverR, threat) ?? placeFor(world, u, p, 40);
  m.until = world.time + 30;
  moveTo(world, u, m.dest);
  u.status = 'status.fallingBackBound';
  return true;
}

/** Rally point of a routing unit: routRearM back toward the HQ, at least routSafeM from enemy ground. */
export function routPoint(world: World, u: Unit, hq: V2): V2 {
  const m = memoOf(u);
  if (m.rout && world.time - m.routAt < TACTICS.routRecheckS) return m.rout;
  // 6.0 stage D: back along its feed route toward its source, never through denied ground; in a cut pocket to the pocket's middle
  const fed = retreatToward(world, u);
  if (fed) { m.rout = placeFor(world, u, fed, 40); m.routAt = world.time; return m.rout; }
  const d = dist(u.pos, hq);
  const back = d <= TACTICS.routRearM ? hq : { x: u.pos.x + ((hq.x - u.pos.x) * TACTICS.routRearM) / d, z: u.pos.z + ((hq.z - u.pos.z) * TACTICS.routRearM) / d };
  const q = safeRear(world, u.owner, back, hq, TACTICS.routSafeM);
  m.rout = placeFor(world, u, q, 40);
  m.routAt = world.time;
  return m.rout;
}

/** The rout is over and the unit is not badly hurt: regroup at the rally point before fighting again. */
export function startRegroup(u: Unit): void {
  memoOf(u).regroup = true;
}

/** Behaviour hook: regrouping (stand at the rally point until morale >= return_morale). True while regrouping. */
export function regroup(world: World, u: Unit): boolean {
  const m = memos.get(u);
  if (!m || !m.regroup) return false;
  m.rest ??= world.time + restS(u);
  if ((u.morale >= world.data.rules.supply.return_morale && world.time >= m.rest) || !m.rout) {
    m.regroup = false;
    m.rest = undefined;
    m.rout = null;
    return false;
  }
  if (dist(u.pos, m.rout) > 6) moveTo(world, u, m.rout);
  else stop(u);
  u.status = 'status.regrouping';
  return true;
}
