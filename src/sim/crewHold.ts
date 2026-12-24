import { friendInLane } from './lineOfFire';
import { centerHeight, muzzleHeight } from './combat';
import { sightLine } from './buildings';
import { hostileMask } from './spatial';
import { burstsNear } from './tacticsFire';
import { armoured, hasAntiTank } from './tacticsSense';
import { TACTICS } from './tacticsTable';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import { forestConcealed } from './terrainrules';
import type { World } from './world';

/**
 * 6.0 crews that stay on the gun: machine guns and anti-tank guns (behaviorCrew.thinkCrewWeapon).
 *
 * What was wrong: combat.selectTarget takes any enemy in range as the target of a crew that is still packed (canEngage
 * answers "not set up" before it looks for a sight line). So the crew stopped and set up for an enemy behind a rise or a
 * house, found the second it was ready that it saw nobody, was sent on to its post by that same think, packed up, and
 * did it again a few metres on: half of all packings with an enemy in range came without a round fired.
 *
 *   sight  a packed crew sets up only for an enemy it sees from where it is.
 *   on     a crew that has set up (or is setting up) for a target stays: quietS after its last target, nearS while a
 *          known enemy it can hurt is within nearK of its range. A rout, a retreat, shells, a lost fight and an order to
 *          withdraw take it off the gun before that (behavior.decide and squadLadder.ts come first); its post, a chase
 *          or a hunt do not.
 *   spot   set up with enemies in range and no sight line to any for blindS: it moves the gun the few metres to a place that has one.
 *   post   (off) on the way to a post it keeps to it while a known enemy it can hurt is in range of it: the nearest place where
 *          the front fights changes with every few steps, and a gun turned round for the next one every half minute.
 *   shells a crew with an enemy in its sights stays on the gun, flat on the ground, until the shells come as thick as shellBursts.
 *   stand  ONE owner of where the crew stands (`crewStand`): the post its mission gives it (Unit.intent: sectors.support, the
 *          reserve, the guns of an axis), and near that post the place it took itself for a sight line (`spot`) or out of shellfire
 *          (tacticsCrew.crewReact), kept until the mission sends it somewhere else; else the hot spot of the front
 *          (crewai.crewPost) within hotReachM of its post, where the fight in its sector is. Before, crewPost sent it to the
 *          nearest hot spot of the front however far from its sector, the front's fall-back order called it back 43 m later, and
 *          so on twice a second; the places chosen by supportPosts.atPost were never reached.
 *   open   an anti-tank gun waits for a flank (tacticsThreat.atHoldsFire) only hidden and not shot at: it was shot to pieces
 *          at 150-180 m with its sights on the tank.
 *   home   the home guard takes no gun that has an enemy within homeNearM (homeguard.guardPool): a crew pushes it by hand at walking pace.
 */
export const CREW_HOLD = {
  standKeepM: 25, standMaxM: 70, hotReachM: 300, homeNearM: 320,
  quietS: 10, nearS: 30, nearK: 1.1,
  blindS: 6, spotEveryS: 10, spotMaxS: 45, spotRingsM: [15, 30, 45], spotBearings: 10, spotFoes: 8, spotMinK: 0.45, spotInK: 0.95,
  shellBursts: 3,
} as const;
/** A/B switches: all off = 5.1. `post` is off: it cut the changes of goal under way from 2.4 to 0.9 a minute of marching (MG, 8 lab seeds), but the guns fired no more for it. */
export const CREW_HOLD_AB = { on: true, sight: true, spot: true, post: false, shells: true, stand: true, open: true, home: true };

const holders: ReadonlySet<string> = new Set(['mg', 'at_gun']);
interface Gun { targetAt: number; triedAt: number; blindSince: number; spot: V2 | null; spotUntil: number; /** The place it took itself (`at`), and the post it had then. */ stand: { at: V2; post: V2 } | null }
const guns = new WeakMap<Unit, Gun>();
const gunOf = (u: Unit): Gun => {
  let g = guns.get(u);
  if (!g) guns.set(u, (g = { targetAt: -Infinity, triedAt: -Infinity, blindSince: -1, spot: null, spotUntil: 0, stand: null }));
  return g;
};

/** The crew has a target now. */
export function noteTarget(world: World, u: Unit): void {
  const g = gunOf(u);
  g.targetAt = world.time;
  g.blindSince = -1;
  g.spot = null;
}

const SC: Unit[] = [];
const FOES: Unit[] = [];
/** Known enemies the gun can hurt within `r` of it (of `at`), nearest first. */
function foes(world: World, u: Unit, r: number, at: V2 = u.pos): Unit[] {
  FOES.length = 0;
  for (const e of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, u.owner), SC)) {
    if (e.hp > 0 && e.ridingTankId == null && e.rail?.stage !== 'aboard' && dist(e.pos, at) <= r && (!armoured(e) || hasAntiTank(u)) && world.knows(u.owner, e)) FOES.push(e);
  }
  return FOES.sort((a, b) => dist(a.pos, at) - dist(b.pos, at) || a.id - b.id);
}

const sees = (world: World, u: Unit, t: Unit): boolean => !forestConcealed(world, u.pos, t) && sightLine(world, u, muzzleHeight(u), t, centerHeight(t));

/** The target of a crew that is not set up: the one it picked when it sees it from here, else the nearest enemy it does see; null: nobody to set up for. */
export function sightedTarget(world: World, u: Unit, t: Unit | null): Unit | null {
  if (!CREW_HOLD_AB.sight || !t || u.setup === 'set' || sees(world, u, t)) return t;
  let n = 0;
  for (const e of foes(world, u, (u.primary?.range ?? 0) * CREW_HOLD.spotInK)) {
    if (sees(world, u, e)) return e;
    if (++n >= CREW_HOLD.spotFoes) break;
  }
  return null;
}

/** Does this crew stay where it has set up (or is setting up), target or not? */
export function holdsGun(world: World, u: Unit): boolean {
  if (!CREW_HOLD_AB.on || !holders.has(u.def.id) || (u.setup !== 'set' && u.setup !== 'setting')) return false;
  const since = world.time - (guns.get(u)?.targetAt ?? -Infinity);
  return since < CREW_HOLD.quietS || (since < CREW_HOLD.nearS && foes(world, u, (u.primary?.range ?? 0) * CREW_HOLD.nearK).length > 0);
}

/** Is a post it is on its way to still worth the walk (crewai.sticky)? */
export function postStands(world: World, u: Unit, post: V2): boolean {
  return CREW_HOLD_AB.post && holders.has(u.def.id) && u.setup === 'packed' && foes(world, u, (u.primary?.range ?? 0) * CREW_HOLD.spotInK, post).length > 0;
}

const BURST = { x: 0, z: 0 };
/** On the gun with an enemy in its sights: does it keep firing under the shells that fall near by? */
export function keepsFiring(world: World, u: Unit): boolean {
  return CREW_HOLD_AB.shells && holders.has(u.def.id) && u.setup === 'set' && world.time - (guns.get(u)?.targetAt ?? -Infinity) < 1
    && burstsNear(world, u.pos, TACTICS.beatenR, TACTICS.beatenS, BURST) < CREW_HOLD.shellBursts;
}

/** Where to move a gun that is set up, or stands at its post, and sees none of the enemies in its range: a place a few metres off that does; null: none, or it is not blind. The move goes on until it is there or sees somebody. */
export function betterSpot(world: World, u: Unit): V2 | null {
  if (!CREW_HOLD_AB.spot || !holders.has(u.def.id)) return null;
  const g = gunOf(u);
  if (g.spot) {
    if (world.time < g.spotUntil && dist(u.pos, g.spot) > 3) return g.spot;
    g.spot = null;
  }
  if (u.setup !== 'set') { g.blindSince = -1; return null; }
  if (g.blindSince < 0) g.blindSince = world.time;
  if (world.time - g.blindSince < CREW_HOLD.blindS || world.time - g.triedAt < CREW_HOLD.spotEveryS) return null;
  g.triedAt = world.time;
  const range = u.primary?.range ?? 0;
  const near = foes(world, u, range * CREW_HOLD.nearK).slice(0, CREW_HOLD.spotFoes);
  if (near.length === 0) return null;
  const closest = Math.min(dist(near[0].pos, u.pos), range * CREW_HOLD.spotMinK);
  const nav = world.navFor(u);
  const eye = muzzleHeight(u);
  let best: V2 | null = null;
  let bs = 0;
  for (const r of CREW_HOLD.spotRingsM) for (let k = 0; k < CREW_HOLD.spotBearings; k++) {
    const a = (k * 2 * Math.PI) / CREW_HOLD.spotBearings;
    const p = { x: u.pos.x + Math.cos(a) * r, z: u.pos.z + Math.sin(a) * r };
    if (!world.terrain.inBounds(p.x, p.z) || world.terrain.buildingH(p.x, p.z) > 0 || !nav.passable(p)) continue;
    const y = world.terrain.heightAt(p.x, p.z) + eye;
    let score = 0;
    for (const e of near) {
      const d = dist(p, e.pos);
      if (d < closest) { score = 0; break; }
      if (d <= range * CREW_HOLD.spotInK && !friendInLane(world, u, e, p) && !forestConcealed(world, p, e) && world.terrain.los(p.x, y, p.z, e.pos.x, e.y + centerHeight(e), e.pos.z)) score += armoured(e) ? 2 : 1;
    }
    if (score > 0 && score - r / 60 > bs) { bs = score - r / 60; best = p; }
  }
  if (best) { g.spot = best; g.spotUntil = world.time + CREW_HOLD.spotMaxS; }
  return best;
}

/** The post its mission gives this crew; null: none, the front's own rules place it (behaviorCrew.thinkCrewWeapon). */
const missionPost = (u: Unit): V2 | null =>
  CREW_HOLD_AB.on && CREW_HOLD_AB.stand && holders.has(u.def.id) && u.intent && u.intent.stance !== 'withdraw' && u.taskId === undefined ? u.intent.goal : null;

/** The crew takes the place `at` of its own accord (crewai.shiftPost). */
export function takeStand(u: Unit, at: V2): void {
  const post = missionPost(u);
  if (post) gunOf(u).stand = { at: { x: at.x, z: at.z }, post: { x: post.x, z: post.z } };
}

/** Where a crew on a mission stands: its own place near the post while the mission keeps it there, else the fight near by (`hot`), else the post. */
export function crewStand(u: Unit, hot: V2 | null = null): V2 | null {
  const post = missionPost(u);
  if (!post) return null;
  const g = gunOf(u);
  if (g.stand && dist(g.stand.post, post) <= CREW_HOLD.standKeepM && dist(g.stand.at, post) <= CREW_HOLD.standMaxM) return g.stand.at;
  g.stand = null;
  return hot && dist(hot, post) <= CREW_HOLD.hotReachM ? hot : post;
}

/** Is a gun too near the enemy to be sent home (homeguard.guardPool)? */
export const staysAtFront = (world: World, u: Unit): boolean => CREW_HOLD_AB.on && CREW_HOLD_AB.home && holders.has(u.def.id) && foes(world, u, CREW_HOLD.homeNearM).length > 0;

/** May an anti-tank gun wait for a better shot than the one it has (tacticsThreat.atHoldsFire)? */
export const mayWait = (hid: boolean, shotAt: boolean): boolean => !CREW_HOLD_AB.on || !CREW_HOLD_AB.open || (hid && !shotAt);
