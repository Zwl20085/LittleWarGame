import { selectTarget } from './combat';
import { goalLost } from './behaviorUtil';
import { moveTo, stop } from './movement';
import { hostileMask } from './spatial';
import { ESCORT_REACT_S } from './damage';
import { dig, openWork } from './works';
import { enemyDistance } from './frontai';
import { takesEscort } from './escortCap';
import { enemyConvoyTargets } from './operations';
import { orphanTank, paceArmour } from './armour';
import { thinkEconRaid } from './econwar';
import { thinkRailRaid } from './railraid';
import { groupSlot } from './tacticsGroup';
import type { Front, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import { spreadPoint } from './formation';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/** 5.2 a truck a raider cannot get at is left alone this long (s). */
const BARRED_S = 60;
const barred = new WeakMap<Unit, { readonly id: number; readonly until: number }>();
const isBarred = (world: World, u: Unit, o: Unit): boolean => {
  const b = barred.get(u);
  return b !== undefined && b.id === o.id && world.time < b.until;
};
/** Drop the truck when the last order toward it proved impossible. */
function reachable(world: World, u: Unit, t: Unit | null): Unit | null {
  if (!t || !goalLost(u, t.pos)) return t;
  barred.set(u, { id: t.id, until: world.time + BARRED_S });
  return null;
}

/** Operational-role thinkers of the unit executor (split out of behavior.ts unchanged). */

/**
 * Raiders (recon, light tanks) hunt known enemy supply trucks behind the lines when they are
 * not tied up in a fight — cutting convoy chains starves the enemy front of ammunition.
 */
export function thinkRaid(world: World, u: Unit): boolean {
  if (u.manual || u.behavior !== 'advance' || u.routing) return false;
  let t = world.unitAlive(u.raidTargetId);
  if (t && (!world.knows(u.owner, t) || dist(t.pos, u.pos) > 650)) t = null;
  t = reachable(world, u, t);
  if (!t) {
    u.raidTargetId = null;
    if ((u.id + Math.floor(world.time / 10)) % 3 !== 0) return false;
    const foes = hostileMask(world, u.owner);
    // Not while engaged with combat units nearby.
    const engaged = world.spatial.findOwner(u.pos.x, u.pos.z, 160, foes, (o) => o.hp > 0 && o.primary !== null && world.knows(u.owner, o)) !== null;
    if (engaged) return false;
    let bd = 450;
    for (const o of world.spatial.queryOwners(u.pos.x, u.pos.z, 450, foes)) {
      if (o.hp > 0 && isSupplyTruck(o.def) && world.knows(u.owner, o) && !isBarred(world, u, o)) {
        const d = dist(o.pos, u.pos);
        if (d < bd) { bd = d; t = o; }
      }
    }
    if (!t) return false;
    u.raidTargetId = t.id;
    world.note(u.owner, 'log.raid', { unit: u.def.id }, 'info');
  }
  selectTarget(world, u, t.pos);
  if (u.primary && dist(u.pos, t.pos) < u.primary.range * 0.85) {
    u.targetId = t.id;
    u.targetSince = world.time;
    stop(u);
  } else moveTo(world, u, t.pos);
  u.status = 'status.raiding';
  return true;
}

/** Combat units near a friendly truck that is under fire move to protect the supply line (at most ESCORT_CAP.max per convoy, escortCap.ts). */
export function thinkEscort(world: World, u: Unit): boolean {
  if (u.manual || u.behavior !== 'advance' || u.routing || isSupplyTruck(u.def) || !u.primary) return false;
  if (world.unitAlive(u.targetId)) return false;
  // Trucks under fire are listed by the damage code; no 300 m scan of all friendlies per unit.
  const hits = world.factions[u.owner].trucksUnderFire;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (world.time - h.at > ESCORT_REACT_S) continue; // retained longer for the rear-guard alert
    const o = world.unitAlive(h.id);
    if (!o || dist(o.pos, u.pos) > 300 || !takesEscort(world, u, o)) continue;
    moveTo(world, u, o.pos);
    selectTarget(world, u, o.pos);
    u.status = 'status.escort';
    return true;
  }
  return false;
}

/** Spearhead: drive past the front to the breakthrough objective; done once it is ours. */
export function thinkSpearhead(world: World, u: Unit): boolean {
  const id = u.spearhead!;
  let pos: V2 | null = null;
  if (id.startsWith('hq:')) {
    const e = Number(id.slice(3));
    if (world.factions[e]?.alive) pos = world.hqPos(e);
  } else {
    const o = world.objectives.find((x) => x.id === id);
    if (o && o.owner !== u.owner) pos = o.pos;
  }
  if (!pos || u.routing || u.behavior === 'retreat' || u.behavior === 'recover') {
    u.spearhead = null;
    return false;
  }
  if (orphanTank(world, u, pos)) return false;
  selectTarget(world, u, pos);
  // 2.2: tanks lead the thrust but wait for the riflemen (armour.paceArmour).
  if (u.moraleState === 'pinned' || paceArmour(world, u, pos)) stop(u);
  else moveTo(world, u, groupSlot(world, u, `s:${id}`, pos, (o) => o.spearhead === id)); // 5.1: spaced goal slots (tacticsGroup)
  u.status = 'status.spearhead';
  return true;
}

/** 5.1: spaced goal slot among the units of the same op role heading for the same point (tacticsGroup). */
function opGroupSlot(world: World, u: Unit, role: Unit['opRole'], goal: V2): V2 {
  const key = `${role}:${Math.round(goal.x)},${Math.round(goal.z)}`;
  return groupSlot(world, u, key, goal, (o) => o.opRole === role && o.opTarget !== null && dist(o.opTarget, goal) < 5);
}

/** Flank / pincer manoeuvre group: march to the waypoint, then storm the objective (attack-move). */
export function thinkManeuver(world: World, u: Unit): boolean {
  if (u.routing || u.manual || !u.opTarget || u.behavior === 'retreat' || u.behavior === 'recover') {
    u.opRole = 'line';
    return false;
  }
  if (orphanTank(world, u, u.opTarget)) return false;
  selectTarget(world, u, u.opTarget);
  if (u.moraleState === 'pinned' || paceArmour(world, u, u.opTarget)) stop(u);
  else moveTo(world, u, opGroupSlot(world, u, 'maneuver', u.opTarget));
  u.status = 'status.maneuver';
  return true;
}

/** Siege work party: dig the open trench nearest its ring post, otherwise man the post. */
export function thinkSiegeParty(world: World, u: Unit, s: Front): boolean {
  if (u.routing || u.manual || !u.opTarget || s.op !== 'siege') {
    u.opRole = 'line';
    return false;
  }
  selectTarget(world, u, s.targetPos);
  const t = world.unitAlive(u.targetId);
  const close = !!t && dist(t.pos, u.pos) < 150;
  const work = close || u.moraleState !== 'normal' ? null : openWork(world, u.owner, u.opTarget, 720);
  if (work && dig(u, work, (p) => moveTo(world, u, p), () => stop(u))) return true;
  if (dist(u.pos, u.opTarget) > 10) moveTo(world, u, u.opTarget);
  else stop(u);
  u.status = 'status.siegeLine';
  return true;
}

/** Infiltration team: slip through the gap and seize the objective; shoot back but keep moving. */
export function thinkInfiltrator(world: World, u: Unit): boolean {
  if (u.routing || u.manual || !u.opTarget || u.hp < u.def.maxHp * 0.35 || goalLost(u, u.opTarget, 100)) {
    u.opRole = 'line';
    return false;
  }
  selectTarget(world, u, u.opTarget);
  moveTo(world, u, opGroupSlot(world, u, 'infiltrate', u.opTarget));
  u.status = 'status.infiltrating';
  return true;
}

/** Raid detachment: infiltrate to the enemy rear, ambush convoys, come home when time is up. */
export function thinkOpRaid(world: World, u: Unit): boolean {
  // 2.2: an economic raid party goes for its building (econwar.ts).
  if (u.opObjective?.startsWith('econ:')) return thinkEconRaid(world, u);
  // 3.0: a rail raid party goes for its track point (railraid.ts).
  if (u.opObjective?.startsWith('rail:')) return thinkRailRaid(world, u);
  if (u.routing || u.manual || world.time > u.opUntil || u.hp < u.def.maxHp * 0.4 || !u.opTarget) {
    u.opRole = 'line';
    u.opTarget = null;
    return false;
  }
  // Keep hunting the truck already chosen while it stays known and within 650 m (as thinkRaid
  // does): re-picking "nearest within 450 m" every think flipped the goal between a truck at the
  // edge of that radius and the raid point behind, and the squad jittered on a slope for minutes.
  let truck = world.unitAlive(u.raidTargetId);
  if (truck && (!isSupplyTruck(truck.def) || !world.knows(u.owner, truck) || dist(truck.pos, u.pos) > 650)) truck = null;
  truck = reachable(world, u, truck);
  if (!truck) truck = enemyConvoyTargets(world, u.owner, u.pos, 450).filter((o) => !isBarred(world, u, o)).sort((a, b) => dist(a.pos, u.pos) - dist(b.pos, u.pos))[0] ?? null;
  u.raidTargetId = truck ? truck.id : null;
  const goal = truck ? truck.pos : u.opTarget;
  selectTarget(world, u, goal);
  if (truck && u.primary && dist(u.pos, truck.pos) < u.primary.range * 0.85) {
    u.targetId = truck.id;
    u.targetSince = world.time;
    stop(u);
  } else moveTo(world, u, truck ? goal : opGroupSlot(world, u, 'raid', u.opTarget));
  u.status = 'status.raiding';
  return true;
}

/** A rear guard stands within this of its spread post (m). */
const GUARD_POST_REACH_M = 6;
const guardPosts = new WeakMap<Unit, { readonly tx: number; readonly tz: number; readonly post: V2 }>();

/**
 * 5.1 crowding round: the guard's post spread from the friendly units standing or heading near its
 * route point (formation.spreadPoint, town floor on town ground), chosen once per route point. Route
 * points of a front fighting at its own capital all lie by the HQ: ten guards stood on one spot there.
 */
function guardPost(world: World, u: Unit, target: V2): V2 {
  const c = guardPosts.get(u);
  if (c && c.tx === target.x && c.tz === target.z) return c.post;
  const post = spreadPoint(world, u, target, headingTo(world.hqPos(u.owner), target));
  guardPosts.set(u, { tx: target.x, tz: target.z, post });
  return post;
}

/** Rear guard: hold posts along our convoy routes and hunt raiders that show up behind the lines. */
export function thinkRearGuard(world: World, u: Unit): boolean {
  if (u.routing || u.manual) return false;
  let raider: Unit | null = null;
  let bd = 420;
  for (const o of world.spatial.query(u.pos.x, u.pos.z, 420)) {
    if (o.hp <= 0 || !world.isHostile(u.owner, o.owner) || !world.knows(u.owner, o) || !o.primary) continue;
    if (enemyDistance(world, u.owner, o.pos) < 120) continue; // that's the front, not a raider
    const d = dist(o.pos, u.pos);
    if (d < bd) { bd = d; raider = o; }
  }
  if (raider) {
    moveTo(world, u, raider.pos);
    selectTarget(world, u, raider.pos);
    u.status = 'status.huntRaiders';
    return true;
  }
  const post = u.opTarget ? guardPost(world, u, u.opTarget) : null;
  if (post && dist(u.pos, post) > GUARD_POST_REACH_M) moveTo(world, u, post);
  else stop(u);
  selectTarget(world, u, null);
  u.status = 'status.rearGuard';
  return true;
}
