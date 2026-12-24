import { reflex } from './orderPriority';
import { shiftPost } from './crewai';
import { moveTo } from './movement';
import { goToGround, displacement } from './tacticsFire';
import { applyPosture } from './tacticsMarch';
import { underFire, type Sense } from './tacticsSense';
import { adoptGunPost, gunEnemyInReach, gunHeightNear, gunLocalHeight, gunPostOf, gunSetupHeight, GUN_SETUP_AB, opticsKnee } from './tacticsHeight';
import { unitSight } from './vision';
import { TACTICS } from './tacticsTable';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 crews (MG, AT gun, mortar, howitzer): go to ground under fire (harder to hit, slower fire;
 * they stay on the gun) and displace sideways after being shelled, keeping the new post.
 */

interface Move { dest: V2; until: number }
const moves = new WeakMap<Unit, Move>();
/** Longest a displacement march may take before the crew resumes its normal task. */
const DISPLACE_MAX_S = 40;

/** Behaviour hook (behaviorCrew): true while the crew displaces. */
export function crewReact(world: World, u: Unit, s: Front, sn: Sense): boolean {
  const threat = sn.enemyValue > 0 ? sn.threat : s.targetPos;
  applyPosture(u, sn);
  goToGround(world, u, sn, threat);
  const m = moves.get(u);
  // (orderPriority.ts: one reflex at a time; a crew marching back on an order is not sent sideways and back again)
  if (m && world.time < m.until && dist(u.pos, m.dest) > 6 && reflex(u, 'shellfire', world.time)) {
    moveTo(world, u, m.dest);
    u.status = 'status.displacing';
    return true;
  }
  if (m) moves.delete(u); // there (or given up): another order may take it on, it is not called back
  const p0 = displacement(world, u, threat);
  if (!p0 || !reflex(u, 'shellfire', world.time)) return false;
  const p = heightKept(world, u, p0);
  shiftPost(world, u, p);
  moves.set(u, { dest: p, until: world.time + DISPLACE_MAX_S });
  moveTo(world, u, p);
  u.status = 'status.displacing';
  return true;
}

/**
 * Round 2: a gun displacing off its height post takes the best height spot within gunScootMinM of
 * the displacement point when there is one (the post moves with it via shiftPost), else the point.
 */
function heightKept(world: World, u: Unit, p: V2): V2 {
  const h = gunPostOf(u);
  if (!h || dist(u.pos, h) > TACTICS.gunOnPostM * 2) return p;
  return gunHeightNear(world, u, p, 0, TACTICS.gunScootMinM) ?? p;
}

/**
 * 5.1: a gun with a height post it is not on walks there before setting up (thinkArtillery), unless
 * it is under fire, its target would be out of range from the post (round 2: on a walk of at most
 * gunLocalR, unless another known enemy is in range of the post), or the walk is longer than
 * TACTICS.gunWalkMaxM. True while walking.
 */
export function walkToHeight(world: World, u: Unit, t: Unit | null): boolean {
  const p = gunPostOf(u);
  if (!p) return false;
  const d = dist(u.pos, p);
  if (d <= TACTICS.gunOnPostM || d > TACTICS.gunWalkMaxM || underFire(world, u)) return false;
  if (t && u.primary && !targetKept(world, u, p, d, t, u.primary.range)) return false;
  moveTo(world, u, p);
  u.status = 'status.toHeight';
  return true;
}

/**
 * The target stays in range of the post (x gunInRangeK). Round 2: on a short walk (a local height,
 * at most gunLocalR) full range will do, or another known enemy in range of the post.
 */
function targetKept(world: World, u: Unit, p: V2, d: number, t: Unit, range: number): boolean {
  const td = dist(p, t.pos);
  if (d > TACTICS.gunLocalR + TACTICS.gunOnPostM) return td <= range * TACTICS.gunInRangeK;
  return td <= range || gunEnemyInReach(world, u, p);
}

/**
 * Round 2: a gun about to set up and fire from where it stands (thinkArtillery), with no optics here
 * and not under fire, first walks to a local height within TACTICS.gunLocalR that keeps the target (or
 * another known enemy) in range and is at most gunCloserM nearer enemy ground (tacticsHeight.gunLocalHeight);
 * the spot becomes its height post. True while it goes.
 */
export function toLocalHeight(world: World, u: Unit, t: Unit): boolean {
  if (unitSight(world, u).opticsR > 0 || underFire(world, u)) return false;
  const q = gunLocalHeight(world, u, t.pos);
  if (!q) return false;
  adoptGunPost(world, u, q);
  moveTo(world, u, q);
  u.status = 'status.toHeight';
  return true;
}

/**
 * Round 3b (lead option b): a packed gun of TACTICS.gunSetupUnits about to set up on target `t`, not under
 * fire and below the optics knee (6 m) where it stands, first walks to a >= knee spot within gunSetupR
 * that keeps the target in range and is clear of known direct-fire enemies (tacticsHeight.gunSetupHeight,
 * once per gunRetryS); the spot becomes its height post (walkToHeight finishes the walk). True while it goes.
 */
export function toSetupHeight(world: World, u: Unit, t: Unit): boolean {
  if (u.setup !== 'packed') return false;
  const q = setupHeightFor(world, u, t);
  if (!q) return false;
  adoptGunPost(world, u, q);
  moveTo(world, u, q);
  u.status = 'status.toHeight';
  return true;
}

/**
 * The setup height for `u` against `t` (tacticsHeight.gunSetupHeight) when the round 3b rule applies:
 * switch on, a gun of TACTICS.gunSetupUnits, not under fire, below the optics knee where it stands.
 * Also used by shoot-and-scoot (behaviorCrew.scootTo) for a gun firing off its post.
 */
export function setupHeightFor(world: World, u: Unit, t: Unit): V2 | null {
  if (!GUN_SETUP_AB.on || !TACTICS.gunSetupUnits.includes(u.def.id) || underFire(world, u)) return null;
  if (unitSight(world, u).artAdv >= opticsKnee(world)) return null;
  return gunSetupHeight(world, u, t.pos);
}
