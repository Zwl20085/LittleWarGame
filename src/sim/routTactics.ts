import { boundBack, routPoint } from './tacticsFallback';
import { placeFor } from './behaviorUtil';
import { moveTo, stop } from './movement';
import { coverWorth } from './squadPosition';
import { hostileMask } from './spatial';
import { claimSpot, coverNear, inOpen, spotTaken } from './tacticsCover';
import { sense, underFire } from './tacticsSense';
import { burstsNear } from './tacticsFire';
import { TACTICS } from './tacticsTable';
import { trenchProtection } from './trenchSlots';
import { garrisonCover } from './structures';
import { unitFront } from './frontref';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0: how a broken foot squad gets away. 5.1 / 5.2 sent it straight to its rally point the moment it broke: upright out
 * of the pit it lay in, over open ground, across the enemy's line of fire if the way home led there; more than half of the
 * squads that broke were dead five seconds and twenty metres later. Now
 *   1 in cover, or where no known enemy sees it: flat on the ground, until the fire lifts or enemy foot comes near;
 *   2 in the open: to the nearest place within reach that hides or covers it (away from the enemy, never toward him);
 *   3 nothing within reach: straight away from the enemy until it is out of his reach;
 *   4 not shot at any more: to the rally point (tacticsFallback.routPoint), as before.
 * It is still broken all the way: no shot fired, no order taken. It is out of the fight and has lost its ground: it
 * holds, denies and stops nothing (`yields`), rests for long if it was driven off a place it held (`ground`), and lays
 * down its arms before steady enemy foot that gets to it (`captorOf`, squadMorale.caughtBroken); in a sealed pocket it surrenders (supplyState.ts).
 * And the enemy shoots at who still fights (`steadyFirst`: tacticsTarget.targetBias), and the few men left of a broken
 * squad run each for himself: a burst meets a third of a squad, not a squad (`scatter`: damage.ts).
 */
export const ROUT_AB = { on: true, lie: true, hide: true, away: true, steadyFirst: true, scatter: true, rest: true, pursuit: true,
  /** It holds and denies nothing: no enemy to whom it is near counts it (tacticsSense.sense, frontline). */
  yields: true,
  /** Only a squad driven off the ground it held lies low there; one that broke going forward gets out of the attack's way. */
  lieHeld: true,
  /** Caught by steady enemy foot it lays down its arms (squadMorale.caughtBroken); off: it is cut down. */
  surrender: true,
  /** Broken out of a place it held, it has lost that ground: it rests much longer than one that broke going forward. */
  ground: true };

export const ROUT = {
  /** Lies in its cover until it has not been shot at for quietS, at most lieS; gets up at once when enemy foot is within closeM. */
  quietS: 4,
  lieS: 25,
  closeM: 40,
  /** It does not lie down (or stay down) where a shell fell this near in the last shellS. */
  shellM: 40,
  shellS: 8,
  /** Looks for a hiding place within reachM: rings (shares of it), bearings within halfDeg of straight away from the enemy. */
  reachM: 60,
  nearM: 6,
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
  /** A rallied squad sorts itself out at its rally point this long before it goes back into the fight. */
  restS: 20,
  /** ... and one that was driven off the ground it held. */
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
  /** Target score taken off a broken squad while it is on its way (selectTarget scores run about 0.3-1). */
  brokenPenalty: 0.3,
  /** Share of a hit's harm a broken squad takes: the share of its men that are left, at least this. */
  scatterMin: 0.35,
} as const;

interface Memo { tick: number; to: V2 | null; until: number; hides: number; lieFrom: number; /** It held ground when it broke. */ held: boolean }
const memos = new WeakMap<Unit, Memo>();
const SC: Unit[] = [];
const EYES: Unit[] = [];
const BURST = { x: 0, z: 0 };

/** Did it stand on the defence (its front does not press an attack)? */
function heldGround(world: World, u: Unit): boolean {
  const s = unitFront(world.factions[u.owner], u);
  return !!s && s.posture !== 'assault' && s.mode !== 'push' && s.mode !== 'breakthrough';
}

/** This rout's memory (a new one when the squad was not on the run a second ago). */
function memoOf(world: World, u: Unit): Memo {
  let m = memos.get(u);
  if (!m || world.tick - m.tick > 2 * world.tickHz) memos.set(u, (m = { tick: world.tick, to: null, until: -1e9, hides: 0, lieFrom: -1, held: heldGround(world, u) }));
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

/** Is it safer on the ground where it is than on its feet? */
const sheltered = (world: World, u: Unit, threat: V2, eyes: readonly Unit[]): boolean =>
  coverWorth(world, u, u.pos, threat, true) > 0 || !inOpen(world, u) || hiddenAt(world, u.pos, eyes) === 1;

/** The nearest place that hides or covers it, not nearer to the enemy. */
function hidingPlace(world: World, u: Unit, threat: V2, eyes: readonly Unit[]): V2 | null {
  const from = headingTo(threat, u.pos);
  const d0 = dist(u.pos, threat);
  let best: V2 | null = null;
  let bs = 0;
  const look = (p: V2, worth: number): void => {
    const d = dist(p, u.pos);
    if (d < ROUT.nearM || d > ROUT.reachM + 5 || dist(p, threat) < d0 - 5) return;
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

function lies(world: World, u: Unit, m: Memo): boolean {
  if (m.lieFrom < 0) m.lieFrom = world.time;
  if (world.time - m.lieFrom > ROUT.lieS) return false;
  m.to = null;
  stop(u);
  return true;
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
  if (ROUT_AB.lie && (m.held || !ROUT_AB.lieHeld) && !chased && !shelled && sheltered(world, u, threat, eyes) && lies(world, u, m)) return;
  if (m.to && world.time < m.until && dist(m.to, u.pos) > 4) return moveTo(world, u, m.to);
  m.to = null;
  if (ROUT_AB.hide && !chased && !shelled && m.hides < ROUT.hides) m.to = hidingPlace(world, u, threat, eyes);
  if (m.to) {
    m.hides++;
    claimSpot(world, u, m.to);
  } else if (ROUT_AB.away) m.to = placeFor(world, u, boundBack(u, threat, routPoint(world, u, hq), ROUT.awayM), 40);
  m.until = world.time + 8;
  moveTo(world, u, m.to ?? routPoint(world, u, hq));
}

/** Taken off the target score of a broken squad (tacticsTarget.targetBias). */
export const brokenPenalty = (t: Unit): number => (ROUT_AB.on && ROUT_AB.steadyFirst && t.routing && t.def.kind !== 'vehicle' ? ROUT.brokenPenalty : 0);

/** Share of a hit's harm a broken squad takes (damage.ts: bursts of shells and of small arms). */
export const scatterMul = (u: Unit): number => (ROUT_AB.on && ROUT_AB.scatter && u.routing && u.def.kind === 'infantry' ? Math.max(ROUT.scatterMin, u.hp / u.def.maxHp) : 1);

/** Time a rallied foot squad regroups before it fights again (tacticsFallback.regroup). */
export const restS = (u: Unit): number => (!ROUT_AB.on || !ROUT_AB.rest || u.def.kind !== 'infantry' ? 0 : ROUT_AB.ground && memos.get(u)?.held ? ROUT.lostGroundS : ROUT.restS);

/** Is `u` a broken foot unit that holds and denies nothing? */
export const yields = (u: Unit): boolean => ROUT_AB.on && ROUT_AB.yields && u.routing && u.def.kind !== 'vehicle';

/** The steady enemy foot unit a broken squad surrenders to; null: none is near enough, it runs. */
export function captorOf(world: World, u: Unit): Unit | null {
  const inWork = trenchProtection(u) !== null || garrisonCover(u) !== null || coverWorth(world, u, u.pos, u.pos, true) > 0.5;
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
