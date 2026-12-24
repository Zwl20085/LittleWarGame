import { alertPost } from './alertSpread';
import { arcHit, ARMOUR_FACING, ARMOUR_FACING_AB } from './armourFacing';
import { placeFor } from './behaviorUtil';
import { moveTo, stop } from './movement';
import { enemyDistance } from './frontai';
import { coverNear, inOpen } from './tacticsCover';
import { armoured, flankShot, antiTankAt, hasAntiTank, type Sense } from './tacticsSense';
import { TACTICS } from './tacticsTable';
import { holdTerrainScore } from './terrainai';
import { heightAdvantageAt } from './tacticsHeight';
import { Ground } from './terrain';
import type { Unit } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 item 3, threat-matched response: riflemen do not walk into the open in front of a tank,
 * AT guns hold fire until the shot is worth it, MG teams pick a post with a field of fire, and
 * tanks keep their frontal armour to the threat, stay out of towns and woods without infantry,
 * and halt to shoot when they outrange the target.
 */

/**
 * Foot squad without anti-tank weapons facing a tank: wait in cover, else take the nearest cover,
 * else back off out of the gun's reach (not on a binding line: hold and go to ground there). On a
 * binding attack order it only waits while no friendly AT gun or tank is near. In a crowd of halted squads
 * it goes on to cover of its own (alertSpread.ts; `slot`: its line slot).
 * Returns true when it controlled the unit.
 */
export function avoidTank(world: World, u: Unit, sn: Sense, holdLine: boolean, attackOrder = false, slot: V2 | null = null): boolean {
  const tank = sn.tank;
  if (!tank || u.def.kind === 'vehicle' || hasAntiTank(u)) return false;
  // A binding attack goes on when our own anti-tank weapons are with us.
  if (attackOrder && antiTankNear(world, u)) return false;
  u.status = 'status.tankAlert';
  const post = holdLine ? null : alertPost(world, u, tank.pos, slot);
  if (post) {
    moveTo(world, u, post);
    return true;
  }
  if (!inOpen(world, u)) {
    stop(u);
    return true;
  }
  const c = coverNear(world, u, u.pos, TACTICS.coverReachM, tank.pos);
  if (c && dist(c, tank.pos) > TACTICS.coverHereM) {
    moveTo(world, u, c);
    return true;
  }
  if (holdLine) {
    stop(u);
    return true;
  }
  const want = (tank.primary?.range ?? 200) * TACTICS.tankBackoffK;
  const d = Math.max(1, dist(tank.pos, u.pos));
  if (d >= want) {
    stop(u);
    return true;
  }
  const p = { x: tank.pos.x + ((u.pos.x - tank.pos.x) / d) * want, z: tank.pos.z + ((u.pos.z - tank.pos.z) / d) * want };
  moveTo(world, u, placeFor(world, u, p, 40));
  return true;
}

/** A friendly AT gun or tank (not routing) within TACTICS.attackTankEscortM. */
export function antiTankNear(world: World, u: Unit): boolean {
  return world.spatial.findOwner(u.pos.x, u.pos.z, TACTICS.attackTankEscortM, 1 << u.owner, (o) => o.hp > 0 && !o.routing && o.id !== u.id && antiTankAt(world, o, dist(o.pos, u.pos))) !== null;
}

/**
 * AT gun fire discipline: hold fire on a tank beyond atHoldFireK x range unless the shot is on its
 * flank; with tanks about, do not give the gun away on soft targets beyond that range either.
 */
export function atHoldsFire(u: Unit, t: Unit, tankNear: boolean): boolean {
  const w = u.primary;
  if (!w || !hasAntiTank(u) || u.def.kind !== 'crew') return false;
  const d = dist(u.pos, t.pos);
  if (d <= w.range * TACTICS.atHoldFireK) return false;
  if (armoured(t)) return !flankShot(u.pos, t);
  return tankNear;
}

/** Share of the ground toward `threat` (out to `range`) an MG at p sees (terrain horizon, buildings, woods). */
export function fieldOfFire(world: World, p: V2, threat: V2, range: number): number {
  const t = world.terrain;
  const l = Math.max(1, dist(p, threat));
  const ux = (threat.x - p.x) / l;
  const uz = (threat.z - p.z) / l;
  const eye = t.heightAt(p.x, p.z) + 1.3;
  let horizon = -Infinity;
  let seen = 0;
  let n = 0;
  for (let s = TACTICS.mgFieldStepM; s <= range; s += TACTICS.mgFieldStepM) {
    n++;
    const x = p.x + ux * s;
    const z = p.z + uz * s;
    if (!t.inBounds(x, z) || t.buildingH(x, z) > 0) break;
    const ang = (t.heightAt(x, z) - eye) / s;
    if (ang >= horizon) seen++;
    horizon = Math.max(horizon, ang);
    // Woods block the view a little way in (the edge itself is a good post).
    if (s > 30 && t.groundAt(x, z) === Ground.Forest) break;
  }
  return n > 0 ? seen / n : 0;
}

/** MG post: the lateral candidate around `want` with the best field of fire plus cover at the post. */
export function mgPost(world: World, u: Unit, want: V2, threat: V2): V2 {
  const range = u.primary?.range ?? 170;
  const l = Math.max(1, dist(want, threat));
  const ux = (threat.x - want.x) / l;
  const uz = (threat.z - want.z) / l;
  const n = TACTICS.mgPostSamples;
  let best = want;
  let bs = -Infinity;
  for (let i = 0; i < n; i++) {
    const off = n > 1 ? (i / (n - 1) - 0.5) * 2 * TACTICS.mgPostSpanM : 0;
    const p = { x: want.x - uz * off, z: want.z + ux * off };
    if (!world.terrain.inBounds(p.x, p.z) || world.terrain.buildingH(p.x, p.z) > 0 || !world.navFor(u).passable(p)) continue;
    const adv = Math.max(-5, Math.min(10, heightAdvantageAt(world, p.x, p.z)));
    const s = fieldOfFire(world, p, threat, range) + 0.5 * holdTerrainScore(world, p, ux, uz) + 0.03 * adv - Math.abs(off) / 400;
    if (s > bs) {
      bs = s;
      best = p;
    }
  }
  return best;
}

/** The known threat a tank should face: its target if anti-tank, else the nearest enemy tank. */
function tankThreat(t: Unit | null, sn: Sense): Unit | null {
  if (t && (hasAntiTank(t) || armoured(t))) return t;
  return sn.tank ?? (t && t.primary ? t : null);
}

/**
 * A halted tank turns its hull (frontal armour) toward the threat: sets MOVEMENT's `faceHeading`
 * (movement.ts turns the stopped hull smoothly at its hull rate). True when a turn was asked for.
 */
export function faceThreat(u: Unit, t: Unit | null, sn: Sense): boolean {
  if (u.def.kind !== 'vehicle' || u.moving) return false;
  const th = tankThreat(t, sn);
  if (!th) return false;
  const want = headingTo(u.pos, th.pos);
  if (Math.abs(angleDiff(u.heading, want)) < 4 * DEG) return false;
  u.faceHeading = want;
  return true;
}

/** Halt to fire: the tank outranges its (unpinned) target by standoffMarginM and has it in range. */
export function standoff(u: Unit, t: Unit | null): boolean {
  const w = u.primary;
  if (!t || !w || u.def.kind !== 'vehicle' || t.moraleState !== 'normal' || t.routing) return false;
  const d = dist(u.pos, t.pos);
  return d <= w.range * 0.95 && (t.primary?.range ?? 0) + TACTICS.standoffMarginM < d;
}

/**
 * 6.0 stage E: a tank with nothing in range does not sit under the gun of a longer-ranged one just out of its own reach: when that
 * one shows its side or rear, or is badly hurt, it moves up into range (within upLeashM of its slot). True when it controlled the unit.
 */
export function movesUp(world: World, u: Unit, t: Unit | null, sn: Sense, slot: V2 | null): boolean {
  const foe = sn.tank;
  const w = u.primary;
  if (!ARMOUR_FACING_AB.on || !ARMOUR_FACING_AB.moveUp || t || !foe || !w || !slot || !hasAntiTank(u) || !armoured(foe)) return false;
  const d = dist(u.pos, foe.pos);
  const want = w.range * ARMOUR_FACING.upK;
  if (d <= want || d > w.range + ARMOUR_FACING.upM) return false;
  if (arcHit(foe.heading, headingTo(foe.pos, u.pos)) === 'front' && foe.hp >= foe.def.maxHp * ARMOUR_FACING.upHurt) return false;
  const p = { x: foe.pos.x + ((u.pos.x - foe.pos.x) / d) * want, z: foe.pos.z + ((u.pos.z - foe.pos.z) / d) * want };
  if (dist(p, slot) > ARMOUR_FACING.upLeashM) return false;
  moveTo(world, u, p);
  u.status = 'status.engaging';
  return true;
}

const closeGround = (world: World, p: V2): boolean => {
  const g = world.terrain.groundAt(p.x, p.z);
  return g === Ground.Town || g === Ground.Forest;
};

/** Friendly foot troops within r of p. */
function footNear(world: World, u: Unit, p: V2, r: number): boolean {
  return world.spatial.findOwner(p.x, p.z, r, 1 << u.owner, (o) => o.hp > 0 && o.def.kind === 'infantry' && o.def.id !== 'commander' && !o.routing) !== null;
}

/**
 * Tanks do not drive alone into towns / woods near the enemy: returns a halt point at the edge
 * short of `dest` when the way ends in close ground with no friendly foot near, else null.
 */
export function tankHalt(world: World, u: Unit, dest: V2): V2 | null {
  if (u.def.kind !== 'vehicle' || !closeGround(world, dest) || closeGround(world, u.pos)) return null;
  if (enemyDistance(world, u.owner, dest) > TACTICS.tankCloseGroundEnemyM) return null;
  if (footNear(world, u, dest, TACTICS.tankEscortM) || footNear(world, u, u.pos, TACTICS.tankEscortM)) return null;
  const d = dist(u.pos, dest);
  for (let s = 10; s < d; s += 10) {
    const p = { x: dest.x + ((u.pos.x - dest.x) * s) / d, z: dest.z + ((u.pos.z - dest.z) * s) / d };
    if (!closeGround(world, p)) return p;
  }
  return u.pos;
}
