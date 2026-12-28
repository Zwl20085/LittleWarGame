import { unitValue } from '../strength';
import { inHand } from './tankDeal';
import { mayHunt } from './tankHunters';
import { needsRetreat, nearRepairPoint } from '../behavior';
import type { Circle } from '../captureHold';
import { findCover, goalLost, homeFor, placeFor, spread } from '../behaviorUtil';
import { keepsFiring } from '../crewHold';
import { enemyDistance } from '../frontai';
import { facesTank, inAmbush, rocketTarget } from '../rocketTeam';
import { hostileMask } from '../spatial';
import { runAway, yields } from '../routTactics';
import { forgetShelling, housedIn, markShot, sitsOut, takeShelter } from '../shelter';
import { bestPosition } from '../squadPosition';
import { REFLEX } from '../squadTable';
import { rearOf } from '../supplyState';
import { claimSpot, inOpen } from '../tacticsCover';
import { boundBack, friendlyValue, losing, regroup, startRegroup } from '../tacticsFallback';
import { disperse, displacement } from '../tacticsFire';
import { TACTICS } from '../tacticsTable';
import { avoidTank } from '../tacticsThreat';
import { nearestTrenchSlot, slotOf } from '../trenchSlots';
import type { Unit } from '../types';
import { dist, type V2 } from '../vec';
import { segDist } from '../works';
import { asked } from './ask';
import { groupOf } from './battleGroups';
import { groupCut } from './command6';
import { GROUP_EXEC, inArea } from './groupExec';
import type { World } from '../world';
import { isCrew, isGun, isTank, middle, type Ctx, type Proposer, type Want } from './unitContext';

const ARRIVED_M = 4;

/** Rout and survival: the only proposals that may lead out of the task's area. */

const RUN = ['arrived', 'blocked', 'broken'] as const;
const want = (to: V2 | null, status: string, worth: number, endsOn: Want['endsOn'] = RUN): Want => ({ to, status, worth, endsOn });

const rout: Proposer = {
  by: 'survive.rout', kind: 'rout',
  propose: ({ world, u }) => {
    if (!u.routing) return null;
    const a = asked(u, () => (runAway(world, u, world.hqPos(u.owner)), true))!;
    return { to: a.to, status: 'status.routing', worth: 2, endsOn: ['arrived', 'blocked', 'shelled', 'jobDone'], targetId: null };
  },
  over: ({ u }) => !u.routing,
};

/** The rout is over: it gathers itself at its rally point (tacticsFallback.regroup). */
const rally: Proposer = {
  by: 'survive.rally', kind: 'rout', live: true,
  propose: (c) => {
    const { world, u } = c;
    if (u.routing || needsRetreat(world, u)) return null;
    if (c.act?.p.by === 'survive.rout') startRegroup(u);
    const a = asked(u, () => regroup(world, u));
    return a && want(a.to, a.status, 1, ['broken']);
  },
};

/** Fit again; ammunition it fetches afterwards (refit.supply). */
const mended = (world: World, u: Unit): boolean => u.hp >= u.def.maxHp * world.data.rules.supply.return_hp_ratio && u.morale >= world.data.rules.supply.return_morale;
const safeAt = (c: Ctx, p: V2): boolean => enemyDistance(c.world, c.u.owner, p) >= TACTICS.fallbackSafeM;

/**
 * A group mends its hurt on its own ground while it is supplied (supply.supplyTick gives the strength there): a hurt unit
 * goes straight back, by bounds, to the first cover out of the enemy's reach, at most as far behind the group's rear as a reserve
 * stands (its rear: its start line in an attack, the ground it would go back to, else the middle of its ground). Null: no group, it is cut off, or the enemy
 * stands even there; then as before, to the recovery zone.
 */
function mendsAt(c: Ctx): V2 | null {
  const { world, u } = c;
  const g = groupOf(world, u);
  if (!g?.task || !c.task || groupCut(world, g)) return null;
  const f = c.task.facing;
  const ground = g.task.axis?.[0] ?? (g.task.fallback ? middle(g.task.fallback) : null);
  const from = ground ?? middle(c.area);
  // (AND AS FAR BEHIND THAT AS ITS RESERVE STANDS: a start line close before the enemy is not out of his reach, and for want of 50 m more three squads of ten walked
  // 1,100 m to the capital and were not seen again in that attack)
  const farthest = Math.max(0, (u.pos.x - from.x) * Math.cos(f) + (u.pos.z - from.z) * Math.sin(f)) + GROUP_EXEC.rearBackM;
  for (let m = Math.min(TACTICS.fallbackBoundM, Math.max(0, farthest)); ; m = Math.min(farthest, m + TACTICS.fallbackBoundM)) {
    const p = { x: u.pos.x - Math.cos(f) * m, z: u.pos.z - Math.sin(f) * m };
    if (world.terrain.inBounds(p.x, p.z) && safeAt(c, p)) return findCover(world, u, p, TACTICS.fallbackCoverR, c.threat) ?? placeFor(world, u, p, 40);
    if (m >= farthest) return null;
  }
}

/** Badly hurt: out of the fight to where it is mended, until it is fit again. */
const retire: Proposer = {
  by: 'survive.retire', kind: 'survive', live: true,
  propose: (c) => {
    const { world, u } = c;
    const going = c.act?.p.by === 'survive.retire';
    // (its group is going back: its own area behind is where it goes, hurt or not, and there the group finds it)
    if (c.task?.purpose === 'withdraw') return null;
    // (the player sent it back: until it is mended, or the enemy is there and every man is needed. Badly hurt, it goes by the ordinary rule all the same)
    const sent = c.act?.sentBack === true;
    if (sent && (mended(world, u) || c.target || world.factions[u.owner].besieged)) {
      c.act!.sentBack = false;
      if (!needsRetreat(world, u)) return null;
    }
    if (u.fixed || c.housed || (going || sent ? mended(world, u) : !needsRetreat(world, u))) return null;
    const hq = world.hqPos(u.owner);
    // (on its way it goes on; arrived, or mending, it stays while the place is safe)
    const to = going ? c.act!.p.to : undefined;
    if (to && !goalLost(u, to, 1) && dist(u.pos, to) > ARRIVED_M) return want(to, 'status.retreat', 9, []);
    if (to !== undefined && safeAt(c, u.pos)) return want(null, 'status.recovering', 9, []);
    const rear = mendsAt(c);
    if (rear && dist(u.pos, rear) < dist(u.pos, hq)) return dist(u.pos, rear) <= ARRIVED_M ? want(null, 'status.recovering', 9, []) : want(rear, 'status.retreat', 9, []);
    if (dist(u.pos, hq) < world.data.rules.supply.city_recovery_radius_m || nearRepairPoint(world, u)) return want(null, 'status.recovering', 9, []);
    const zone = rearOf(world, u) ?? world.cityOf(u.owner).exit;
    const s = spread(u, 30);
    return want({ x: zone.x + s.x, z: zone.z + s.z }, 'status.retreat', 9, []);
  },
};

const mayRun = (c: Ctx): boolean => !c.u.fixed && !c.housed && !c.crossing && !c.u.mounted && c.u.moraleState !== 'pinned';

/** One bound back into cover; what drove it back must be over before it goes on (`driven`). */
function boundOut(c: Ctx, m: number, worth: number): Want {
  const p = boundBack(c.u, c.threat, homeFor(c.world, c.u), m);
  return want(findCover(c.world, c.u, p, TACTICS.fallbackCoverR, c.threat) ?? placeFor(c.world, c.u, p, 40), 'status.fallingBackBound', worth);
}

const fallBack: Proposer = {
  by: 'survive.fallBack', kind: 'survive',
  propose: (c) => (mayRun(c) && enemyDistance(c.world, c.u.owner, c.u.pos) < TACTICS.fallbackSafeM && losing(c.world, c.u, c.sn, c.role.losingK) ? boundOut(c, TACTICS.fallbackBoundM, 8) : null),
};

const SC: Unit[] = [];
/** Known steady enemy value within reach of the place it was driven from. */
function foesThere(c: Ctx): number {
  const p = c.act?.bound ?? c.act?.post ?? middle(c.area);
  let v = 0;
  for (const e of c.world.spatial.queryOwners(p.x, p.z, TACTICS.friendR, hostileMask(c.world, c.u.owner), SC)) {
    if (e.hp > 0 && e.primary && !yields(e) && dist(e.pos, p) <= TACTICS.friendR && c.world.knows(c.u.owner, e)) v += unitValue(e);
  }
  return v;
}

/** The tank it went out of the way of still covers the way to its place, and no anti-tank weapon is with it. */
function tankInTheWay(c: Ctx): boolean {
  const { world, u, act } = c;
  const t = act?.tankId === undefined ? null : world.unitAlive(act.tankId);
  if (!t || t.routing || !t.primary || !world.knows(u.owner, t) || mayHunt(c)) return false;
  if (inHand(groupOf(world, u), u, t.id) || unhurtOnItsWay(c)) return false;
  return segDist(t.pos, u.pos, act!.bound ?? act!.post ?? middle(c.area)) <= t.primary.range * TACTICS.tankDangerK;
}

/** Driven back, it does not go again until it is itself again and what drove it out is gone, or it has help enough. */
export function stillDriven(c: Ctx): boolean {
  if (tankInTheWay(c)) return true;
  if (c.u.suppression > 0 || c.u.moraleState !== 'normal') return true;
  const foes = foesThere(c);
  return foes > 0 && friendlyValue(c.world, c.u) / foes < TACTICS.losingRatio * c.role.losingK;
}
const lieLow: Proposer = {
  by: 'survive.lieLow', kind: 'survive', live: true,
  propose: (c) => (c.act?.driven && mayRun(c) && stillDriven(c) ? want(null, 'status.holding', 1, ['taskChanged', 'broken', 'closeEnemy']) : null),
};

/** Taking a place and in its circle: it shelters inside it, or not at all (a house beyond it gives the place up). */
const takenCircle = (c: Ctx): Circle | null => (c.task?.purpose === 'take' && c.inside && dist(c.area.a, c.area.b) < 1 ? { pos: c.area.a, r: c.area.depthM } : null);

/** The nearest finished bay free in the ground a squad holds, when it is out of one and can run (pinned: crawl) to it: better than any house or hole. */
function ownBayNear(c: Ctx): V2 | null {
  const { world, u } = c;
  if (c.task?.purpose !== 'hold' || u.def.kind !== 'infantry' || !mayRunToBay(c) || slotOf(world, u)) return null;
  const s = nearestTrenchSlot(world, u.pos.x, u.pos.z, u.owner, u.moraleState === 'pinned' ? REFLEX.pinnedReachM : REFLEX.coverReachM);
  return s && inArea(s.pos, c.area) && !goalLost(u, s.pos, 1) && !c.act?.lost.some((q) => dist(q, s.pos) < 10) ? s.pos : null;
}
const mayRunToBay = (c: Ctx): boolean => !c.u.fixed && !c.housed && !c.crossing && !c.u.mounted && !c.goes;

/** Shot at short of its trench: on into it. */
const bay: Proposer = {
  by: 'survive.bay', kind: 'survive',
  propose: (c) => { const p = c.hit ? ownBayNear(c) : null; return p && want({ ...p }, 'status.toCover', 7); },
};

const shelter: Proposer = {
  by: 'survive.shelter', kind: 'survive', live: true,
  propose: (c) => {
    if (c.crossing && c.passing) forgetShelling(c.world, c.u);
    if (!mayRun(c) || c.goes || (isCrew(c.u) && keepsFiring(c.world, c.u)) || ownBayNear(c)) return null;
    if (c.hit && c.u.suppression >= REFLEX.houseSuppression && (housedIn(c.world, c.u) >= 0 || inOpen(c.world, c.u))) markShot(c.world, c.u, c.threat, REFLEX.houseM, takenCircle(c));
    const a = asked(c.u, () => takeShelter(c.world, c.u, takenCircle(c)));
    // (on its way to a house and in a trench: it stays there. Else its post called it out of the trench and the house back into it, at every think)
    if (!a && c.act?.p.by === 'survive.shelter' && sitsOut(c.world, c.u)) return want(null, 'status.takingCover', 7, ['broken']);
    return a && want(a.to, a.status, 7, ['broken']);
  },
};

/** ON ITS WAY, or attacking: the way out of the shells is forward. A squad that turned aside at every burst was shelled for longer, and its attack came to nothing. */
const goesOn = (c: Ctx): boolean => c.task?.purpose === 'take' || c.passing;

const beatenZone: Proposer = {
  by: 'survive.beatenZone', kind: 'survive',
  propose: (c) => {
    if (!mayRun(c) || isTank(c.u) || (c.u.def.kind === 'infantry' && goesOn(c))) return null;
    if (c.u.def.kind === 'crew') {
      if (isCrew(c.u) && keepsFiring(c.world, c.u)) return null;
      const p = displacement(c.world, c.u, c.threat);
      return p && { ...want(p, 'status.displacing', 6), targetId: null };
    }
    const a = asked(c.u, () => disperse(c.world, c.u, c.threat));
    return a && want(a.to, a.status, 6);
  },
};

/** NOBODY SHOOTS AT IT: a tank somewhere near does not stop a squad that is going somewhere. One tank 150 m off, behind a wood, held eight squads of an attack for minutes, and lying there they hurt nobody. */
const unhurtOnItsWay = (c: Ctx): boolean => goesOn(c) && !c.sn.underFire;

/** A tank it cannot hurt: into cover, or out of its reach; one that holds its area stays in it. */
const tank: Proposer = {
  by: 'survive.tank', kind: 'survive',
  propose: (c) => {
    const t = c.sn.tank;
    if (!t || !mayRun(c) || c.u.def.kind !== 'infantry' || mayHunt(c) || unhurtOnItsWay(c)) return null;
    if (facesTank(c.u, c.sn.tankD)) {
      if (rocketTarget(c.world, c.u)) return null;
      return inAmbush(c.world, c.u, t, c.sn.underFire) ? { to: null, status: 'status.holdFire', worth: 5, endsOn: ['jobDone', 'taskChanged', 'shelled', 'broken'], targetId: null } : null;
    }
    const a = asked(c.u, () => avoidTank(c.world, c.u, c.sn, c.inside, inHand(groupOf(c.world, c.u), c.u, t.id), c.inside ? c.u.pos : null));
    return a && want(a.to, a.status, 5, ['arrived', 'blocked', 'broken', 'jobDone', 'taskChanged']);
  },
  over: (c) => !c.sn.tank || mayHunt(c) || unhurtOnItsWay(c) || (!facesTank(c.u, c.sn.tankD) && inHand(groupOf(c.world, c.u), c.u, c.sn.tank.id)) || (facesTank(c.u, c.sn.tankD) && (rocketTarget(c.world, c.u) !== null || !inAmbush(c.world, c.u, c.sn.tank, c.sn.underFire))),
};

/** Shot at in the open: the best cover in reach; it looks once from any one place. */
const cover: Proposer = {
  by: 'survive.cover', kind: 'survive',
  propose: (c) => {
    const { world, u, act } = c;
    if (!c.hit || c.goes || c.crossing || c.housed || u.fixed || isTank(u) || isGun(u) || u.def.kind === 'crew' || !inOpen(world, u)) return null;
    if (act?.bareAt && dist(act.bareAt, u.pos) < POSITION_MOVED_M) return null;
    const reachM = u.moraleState === 'pinned' ? REFLEX.pinnedReachM : REFLEX.coverReachM;
    const p = bestPosition(world, u, { anchor: u.pos, leashM: reachM, threat: c.threat, target: c.target, reachM, inside: c.inside ? (q) => inArea(q, c.area) : undefined });
    if (act) act.bareAt = { x: u.pos.x, z: u.pos.z };
    if (!p) return null;
    claimSpot(world, u, p);
    return want(p, 'status.toCover', 4);
  },
};
const POSITION_MOVED_M = 10;

/** Shot at in the open, no cover, nobody to shoot back at: out of it. */
const out: Proposer = {
  by: 'survive.out', kind: 'survive',
  propose: (c) => {
    const { u, act } = c;
    if (!c.hit || c.target || c.goes || !mayRun(c) || u.def.kind !== 'infantry' || !inOpen(c.world, u) || (c.task?.purpose === 'take' && c.inside)) return null;
    return act?.bareAt && dist(act.bareAt, u.pos) < POSITION_MOVED_M ? boundOut(c, REFLEX.outM, 3) : null;
  },
};

export const SURVIVE: readonly Proposer[] = [rout, rally, retire, fallBack, bay, shelter, beatenZone, tank, cover, out, lieLow];
