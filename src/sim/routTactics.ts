import { boundBack, routPoint } from './tacticsFallback';
import { placeFor } from './behaviorUtil';
import { moveTo } from './movement';
import { coverWorth } from './squadPosition';
import { hostileMask } from './spatial';
import { claimSpot, coverNear, inOpen, spotTaken } from './tacticsCover';
import { sense, underFire } from './tacticsSense';
import { burstsNear } from './tacticsFire';
import { TACTICS } from './tacticsTable';
import { trenchProtection } from './trenchSlots';
import { garrisonCover } from './structures';
import { COMMAND6_AB } from './groups/contracts';
import { unitFront } from './frontref';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0: how a broken foot squad gets away. 5.1 / 5.2 sent it straight to its rally point the moment it broke: upright out
 * of the pit it lay in, over open ground, across the enemy's line of fire if the way home led there; more than half of the
 * squads that broke were dead five seconds and twenty metres later. Now
 *   1 to the nearest place within reach that hides or covers it (away from the enemy, never toward him);
 *   2 nothing within reach: straight away from the enemy until it is out of his reach;
 *   3 not shot at any more: to the rally point (tacticsFallback.routPoint), as before.
 * It does NOT stay in the trench or pit it broke in: a squad left lying there rallied on the spot and the place was
 * held again (infantry-v-fortified: 8 of 48 taken with it, 25 without).
 * It is still broken all the way: no shot fired, no order taken. It is out of the fight and has lost its ground: it
 * holds, denies and stops nothing (`yields`), rests for long if it was driven off a place it held (`ground`), and lays
 * down its arms before steady enemy foot that gets to it
 * (`captorOf`, squadMorale.caughtBroken), as it does in a sealed pocket (supplyState.ts).
 * The few men left of a broken squad run each for himself: a burst meets a third of a squad, not a squad (`scatter`: damage.ts).
 */
export const ROUT_AB = { on: true, hide: true, away: true, scatter: true, pursuit: true,
  /** It holds and denies nothing: no enemy to whom it is near counts it (tacticsSense.sense, frontline). */
  yields: true,
  /** Caught by steady enemy foot it lays down its arms (squadMorale.caughtBroken); off: it is cut down. */
  surrender: true,
  /** Broken out of a place it held, it has lost that ground: it rests much longer than one that broke going forward. */
  ground: true };

export const ROUT = {
  /** Counts as shot at this long after a hit; with enemy foot within closeM it does not look for a hiding place. */
  quietS: 4,
  closeM: 40,
  /** ... nor where a shell fell this near in the last shellS. */
  shellM: 40,
  shellS: 8,
  /** Looks for a hiding place within reachM: rings (shares of it), bearings within halfDeg of straight away from the enemy. */
  reachM: 60,
  nearM: 6,
  /** ... and at least this far from a place it held. */
  offGroundM: 25,
  /** Runs to a hiding place in one rout; after them it goes straight away. */
  hides: 2,
  rings: [0.2, 0.45, 0.7, 1] as readonly number[],
  bearings: 7,
  halfDeg: 100,
  /** The nearest armed enemies whose eyes and reach count. */
  eyes: 4,
  /** Metres of run a place out of every one's sight is worth, and one with cover that stops all rifle fire. */
  hiddenM: 60,
  coverM: 60,
  /** Straight away: this far at a time. */
  awayM: 70,
  /** A rallied squad that was driven off the ground it held sorts itself out at its rally point this long before it goes back into the fight; one that broke going forward goes on with the next wave. */
  lostGroundS: 60,
  /** It surrenders to steady enemy foot this near; in a trench, a house or a pit; and this near when he stands across its way out (within cutDeg of it). */
  overrunM: 12,
  workM: 20,
  cutM: 40,
  cutDeg: 60,
  /** A fire group goes after a broken squad only this near; beyond it turns to who still fights (fireGroups.pickTarget). */
  pursueM: 25,
  /** ... if one is this near. */
  nextM: 110,
  /** Share of a hit's harm a broken squad takes: the share of its men that are left, at least this. */
  scatterMin: 0.35,
} as const;

interface Memo { tick: number; to: V2 | null; until: number; hides: number; /** It held ground when it broke. */ held: boolean }
const memos = new WeakMap<Unit, Memo>();
const SC: Unit[] = [];
const EYES: Unit[] = [];
const BURST = { x: 0, z: 0 };

/** Did it stand on the defence (its front does not press an attack)? */
function heldGround(world: World, u: Unit): boolean {
  if (COMMAND6_AB.on) return !!u.order6 && u.order6.purpose !== 'take' && u.order6.purpose !== 'move';
  const s = unitFront(world.factions[u.owner], u);
  return !!s && s.posture !== 'assault' && s.mode !== 'push' && s.mode !== 'breakthrough';
}

/** This rout's memory (a new one when the squad was not on the run a second ago). */
function memoOf(world: World, u: Unit): Memo {
  let m = memos.get(u);
  if (!m || world.tick - m.tick > 2 * world.tickHz) memos.set(u, (m = { tick: world.tick, to: null, until: -1e9, hides: 0, held: heldGround(world, u) }));
  m.tick = world.tick;
  return m;
}

/** The nearest known armed enemies of `u`. */
function eyesOn(world: World, u: Unit): Unit[] {
  EYES.length = 0;
  for (const e of world.spatial.queryOwners(u.pos.x, u.pos.z, TACTICS.senseR, hostileMask(world, u.owner), SC)) {
    if (e.hp > 0 && e.primary && !e.routing && e.primary.fireMode !== 'ballistic' && world.knows(u.owner, e)) EYES.push(e);
  }
  EYES.sort((a, b) => dist(a.pos, u.pos) - dist(b.pos, u.pos) || a.id - b.id);
  EYES.length = Math.min(EYES.length, ROUT.eyes);
  return EYES;
}

/** Share of `eyes` that neither see nor reach a man lying at p. */
function hiddenAt(world: World, p: V2, eyes: readonly Unit[]): number {
  if (eyes.length === 0) return 1;
  const y = world.terrain.heightAt(p.x, p.z) + 0.6;
  let n = 0;
  for (const e of eyes) if (dist(p, e.pos) > e.primary!.range || !world.terrain.los(e.pos.x, e.y + 1.4, e.pos.z, p.x, y, p.z)) n++;
  return n / eyes.length;
}

/** The nearest place that hides or covers it, not nearer to the enemy. */
function hidingPlace(world: World, u: Unit, threat: V2, eyes: readonly Unit[], nearM: number): V2 | null {
  const from = headingTo(threat, u.pos);
  const d0 = dist(u.pos, threat);
  let best: V2 | null = null;
  let bs = 0;
  const look = (p: V2, worth: number): void => {
    const d = dist(p, u.pos);
    if (d < nearM || d > ROUT.reachM + 5 || dist(p, threat) < d0 - 5) return;
    const hidden = hiddenAt(world, p, eyes);
    if (hidden < 1 && worth <= 0) return;
    const v = hidden * ROUT.hiddenM + worth * ROUT.coverM - d;
    if (v <= bs || !world.terrain.inBounds(p.x, p.z) || world.terrain.buildingH(p.x, p.z) > 0 || !world.navFor(u).passable(p) || spotTaken(world, u, p)) return;
    bs = v;
    best = { x: p.x, z: p.z };
  };
  const c = coverNear(world, u, u.pos, ROUT.reachM, threat);
  if (c) look(c, Math.max(0.3, coverWorth(world, u, c, threat, false)));
  for (const r of ROUT.rings) for (let i = 0; i < ROUT.bearings; i++) {
    const a = from + ((i / (ROUT.bearings - 1)) * 2 - 1) * (ROUT.halfDeg * Math.PI) / 180;
    const p = { x: u.pos.x + Math.cos(a) * r * ROUT.reachM, z: u.pos.z + Math.sin(a) * r * ROUT.reachM };
    look(p, coverWorth(world, u, p, threat, false));
  }
  return best;
}

/** Behaviour of a broken unit (behavior.decide): it always has somewhere to be. */
export function runAway(world: World, u: Unit, hq: V2): void {
  if (!ROUT_AB.on || u.def.kind === 'vehicle' || u.mounted) return moveTo(world, u, routPoint(world, u, hq));
  const m = memoOf(world, u);
  const sn = sense(world, u);
  const shotAt = underFire(world, u) || world.time - Math.max(u.lastDamagedAt, u.lastSuppressedAt) < ROUT.quietS;
  if (!shotAt || sn.enemyValue <= 0) return moveTo(world, u, routPoint(world, u, hq));
  // Whenever it is not running (a stop, the end of a run, waiting for its way) it is flat on the ground (tacticsHooks.grounded).
  u.groundUntil = world.time + TACTICS.groundHoldS;
  const threat = { x: sn.threat.x, z: sn.threat.z };
  const eyes = eyesOn(world, u);
  const chased = eyes.some((e) => e.def.kind === 'infantry' && dist(e.pos, u.pos) <= ROUT.closeM);
  // Bombs coming down on it: the ground keeps nothing off, it goes on.
  const shelled = burstsNear(world, u.pos, ROUT.shellM, ROUT.shellS, BURST) > 0;
  if (m.to && world.time < m.until && dist(m.to, u.pos) > 4) return moveTo(world, u, m.to);
  m.to = null;
  if (ROUT_AB.hide && !chased && !shelled && m.hides < ROUT.hides) m.to = hidingPlace(world, u, threat, eyes, m.held && m.hides === 0 ? ROUT.offGroundM : ROUT.nearM);
  if (m.to) {
    m.hides++;
    claimSpot(world, u, m.to);
  } else if (ROUT_AB.away) m.to = placeFor(world, u, boundBack(u, threat, routPoint(world, u, hq), ROUT.awayM), 40);
  m.until = world.time + 8;
  moveTo(world, u, m.to ?? routPoint(world, u, hq));
}

/** Share of a hit's harm a broken squad takes (damage.ts: bursts of shells and of small arms). */
export const scatterMul = (u: Unit): number => (ROUT_AB.on && ROUT_AB.scatter && u.routing && u.def.kind === 'infantry' ? Math.max(ROUT.scatterMin, u.hp / u.def.maxHp) : 1);

/** Time a rallied foot squad regroups before it fights again (tacticsFallback.regroup). */
export const restS = (u: Unit): number => (ROUT_AB.on && ROUT_AB.ground && u.def.kind === 'infantry' && memos.get(u)?.held ? ROUT.lostGroundS : 0);

/** Is `u` a broken foot unit that holds and denies nothing? */
export const yields = (u: Unit): boolean => ROUT_AB.on && ROUT_AB.yields && u.routing && u.def.kind !== 'vehicle';

/** The steady enemy foot unit a broken squad surrenders to; null: none is near enough, it runs. */
export function captorOf(world: World, u: Unit): Unit | null {
  const inWork = trenchProtection(u) !== null || garrisonCover(u) !== null || !inOpen(world, u);
  const out = headingTo(u.pos, routPoint(world, u, world.hqPos(u.owner)));
  let best: Unit | null = null;
  let bd = Infinity;
  for (const e of world.spatial.queryOwners(u.pos.x, u.pos.z, ROUT.cutM, hostileMask(world, u.owner), SC)) {
    if (e.hp <= 0 || e.def.kind !== 'infantry' || e.routing || e.moraleState !== 'normal' || !e.primary || e.mounted) continue;
    const d = dist(e.pos, u.pos);
    const reach = Math.abs(angleDiff(out, headingTo(u.pos, e.pos))) < (ROUT.cutDeg * Math.PI) / 180 ? ROUT.cutM : inWork ? ROUT.workM : ROUT.overrunM;
    if (d <= reach && (d < bd || (d === bd && best && e.id < best.id))) { best = e; bd = d; }
  }
  return best;
}

export const letsRunOn = (): boolean => ROUT_AB.on && ROUT_AB.pursuit;
/** Is `t` a broken squad that is let go once it is out of reach (fireGroups.ts)? */
export const letsRun = (t: Unit): boolean => letsRunOn() && t.routing && t.def.kind !== 'vehicle';
