import { isFallingBack } from './behavior';
import { standsFast, withdrawing } from './unitIntent';
import { bayToHold, holdBay } from './bayHold';
import { findCover, homeFor, placeFor } from './behaviorUtil';
import { wayPoint } from './assaultWay';
import { captureCircle, inCircle, type Circle } from './captureHold';
import { canAssault, stepAssault } from './closeAssault';
import { crossingState } from './column';
import { selectTarget } from './combat';
import { closesIn } from './duelStorm';
import { groupOrder, reportContact, type GroupOrder } from './fireGroups';
import { isCommander } from './formulas';
import { HOME } from './commandTable';
import { assaultBound, boundLine } from './frontref';
import { moveTo, stop } from './movement';
import { facesTank, inAmbush, rocketTarget } from './rocketTeam';
import { housedIn, leaveHouse, markShot, takeShelter } from './shelter';
import { mindOf, type Mind } from './squadMind';
import { dropPosition, takePosition } from './squadPosition';
import { ASSAULT, REFLEX, ROLES, type Aggression } from './squadTable';
import { garrisonCover } from './structures';
import { coverNear, inOpen } from './tacticsCover';
import { keepsFiring } from './crewHold';
import { crewReact } from './tacticsCrew';
import { boundBack, fallBack } from './tacticsFallback';
import { burstsNear, disperse, goToGround } from './tacticsFire';
import { applyPosture } from './tacticsMarch';
import { sense, type Sense } from './tacticsSense';
import { TACTICS } from './tacticsTable';
import { avoidTank } from './tacticsThreat';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 the one reflex ladder (docs/AI_DESIGN.md section 4) of every foot squad and crew, whatever its role
 * (behavior.decide, before the roles). First rung that acts wins; none: the role goes on with its errand.
 *   1 breakContact  losing badly: back one bound
 *   2 beatenZone    shells: into a house, else out of the beaten zone
 *   3 tank          a tank it cannot hurt: cover, else out of its reach (never lies down in its open ground); with a rocket: it stays, and fires it
 *   4 assault       its turn to go, the target held down: forward, and in with grenades
 *   5 cover         shot at in the open: house or cover within reach
 *   6 beatenOff     shot at in the open with no answer, or the group gave up: back out of it
 *   7 position      in contact: the best place within the leash, stand and fire
 * A squad inside the circle of the place it takes stays in it, but for rung 1 (captureHold.ts).
 * The role gives goal and aggression only (squadTable.ROLES). A manned trench bay replaces rungs 1-3 by bayHold.ts.
 */
export const RUNGS = ['breakContact', 'beatenZone', 'tank', 'assault', 'cover', 'beatenOff', 'position'] as const;
export type Rung = (typeof RUNGS)[number];

/** What one think knows (scratch: read before the next call). */
interface Ctx { readonly s: Front; readonly m: Mind; readonly role: Aggression; sn: Sense; foe: Unit | null; target: Unit | null; threat: V2; presses: boolean; hit: boolean; order: GroupOrder; /** Inside the capture circle it is to stand in: it fights without leaving it, but for rung 1. */ readonly circle: Circle | null }

/** Role row of `u` on front `s`. */
export function roleOf(u: Unit, s: Front): Aggression {
  if (u.spearhead) return ROLES.spearhead;
  if (u.opRole !== 'line') return ROLES[u.opRole];
  // 6.0: a mission's unit follows its intent, not its front's posture (unitIntent.ts): a screen squad of a pushing front holds.
  if (u.intent) return u.intent.stance === 'assault' ? ROLES.spearhead : u.intent.stance === 'advance' || u.intent.stance === 'march' ? ROLES.line : ROLES.hold;
  return s.posture === 'hold' || s.posture === 'fortify' || s.posture === 'withdraw' || s.mode === 'hold' ? ROLES.hold : ROLES.line;
}

/** Marching off on an order (withdrawal, ordered fall back, recall home): it does not stop to fight (behavior.fallingBack, fallBackHome do the marching). */
function leaving(world: World, u: Unit, s: Front): boolean {
  if (u.opRole !== 'line' || u.spearhead) return false;
  if (s.posture === 'withdraw' || withdrawing(u)) return true;
  return isFallingBack(world, u, s) || (s.reason === 'reason.homeDefence' && dist(u.pos, world.hqPos(u.owner)) >= HOME.contactM);
}

const foot = (o: Unit | null): o is Unit => o !== null && o.def.kind !== 'vehicle';

function look(world: World, u: Unit, s: Front, m: Mind): Ctx {
  const sn = sense(world, u);
  applyPosture(u, sn);
  if (sn.contact) selectTarget(world, u, u.opTarget ?? s.targetPos);
  const target = sn.contact ? world.unitAlive(u.targetId) : null;
  const foe = foot(target) ? target : target === null && foot(sn.nearest) ? sn.nearest : null;
  const role = roleOf(u, s);
  const threat = target ? { x: target.pos.x, z: target.pos.z } : sn.enemyValue > 0 ? { x: sn.threat.x, z: sn.threat.z } : u.opTarget ?? s.targetPos;
  const hit = sn.underFire && (u.suppression >= TACTICS.groundSuppression || u.moraleState !== 'normal');
  if (target || sn.underFire) m.lastContact = world.time;
  const place = captureCircle(world, u, s);
  const circle = place && inCircle(place, u.pos) ? place : null;
  // It goes for an enemy inside the circle only.
  const presses = role.presses && (circle === null || (foe !== null && inCircle(circle, foe.pos)));
  if (foe && (target || sn.underFire)) reportContact(world, u, foe, presses && world.time >= m.coolUntil);
  return { s, m, role, sn, foe, target, threat, presses, hit, order: groupOrder(world, u), circle };
}

// ---------------------------------------------------------------- rungs

function goBack(world: World, u: Unit, c: Ctx, metres: number): boolean {
  const p = boundBack(u, c.threat, homeFor(world, u), metres);
  const dest = findCover(world, u, p, TACTICS.fallbackCoverR, c.threat) ?? placeFor(world, u, p, 40);
  c.m.back = { dest: { x: dest.x, z: dest.z }, until: world.time + 30 };
  c.m.coolUntil = world.time + REFLEX.coolS;
  c.m.noReply = null;
  return goingBack(world, u, c);
}

function goingBack(world: World, u: Unit, c: Ctx): boolean {
  const b = c.m.back;
  if (!b) return false;
  if (world.time > b.until || dist(u.pos, b.dest) <= 4) {
    c.m.back = null;
    return false;
  }
  moveTo(world, u, b.dest);
  u.status = 'status.fallingBackBound';
  c.m.want = 'withdraw';
  return true;
}

function breakContact(world: World, u: Unit, c: Ctx): boolean {
  if (u.moraleState === 'pinned') return false; // flat on the ground; it runs when it breaks
  if (goingBack(world, u, c)) return true;
  if (!fallBack(world, u, c.s, c.sn, c.threat, homeFor(world, u), c.role.losingK)) return false;
  c.m.coolUntil = world.time + REFLEX.coolS; // and stays back a while instead of walking into the same fire
  c.m.want = 'withdraw';
  return true;
}

const BURST = { x: 0, z: 0 };
function beatenZone(world: World, u: Unit, c: Ctx): boolean {
  // Its turn to go forward: out of the house, unless shells are coming down.
  if (goes(c, u) && housedIn(world, u) >= 0 && burstsNear(world, u.pos, TACTICS.beatenR, TACTICS.beatenS, BURST) === 0) leaveHouse(world, u);
  if (housedIn(world, u) >= 0 && c.sn.underFire) markShot(world, u, c.threat, REFLEX.houseM, c.circle);
  if (takeShelter(world, u, c.circle)) return true;
  if (c.circle || u.moraleState === 'pinned' || !disperse(world, u, c.threat)) return false;
  c.m.want = 'withdraw';
  return true;
}

function tank(world: World, u: Unit, c: Ctx): boolean {
  if (!c.sn.tank) return false;
  // 6.0 stage E: a squad with a rocket for it does not run (rocketTeam.ts).
  const stays = facesTank(u, c.sn.tankD);
  if (stays && rocketTarget(world, u)) return standHere(u, c, inOpen(world, u));
  if (closesIn(world, world.factions[u.owner], c.s)) return false;
  if (c.circle) {
    if (!inOpen(world, u)) return false;
    return runTo(world, u, c.m, takePosition(world, u, { anchor: u.pos, leashM: REFLEX.coverReachM, threat: c.threat, target: null, reachM: REFLEX.coverReachM, keepIn: c.circle }));
  }
  if (stays) return meetTank(world, u, c, c.sn.tank);
  return avoidTank(world, u, c.sn, boundLine(c.s), assaultBound(c.s), u.opRole === 'line' ? c.s.slots[u.id] ?? null : null);
}

/** Launcher squad, a tank within its reach but no shot worth a rocket yet: still, if nobody has seen it; else into cover near by; else on with the fight. */
function meetTank(world: World, u: Unit, c: Ctx, t: Unit): boolean {
  if (inAmbush(world, u, t, c.sn.underFire)) {
    stop(u);
    u.targetId = null;
    u.status = 'status.holdFire';
    return true;
  }
  if (!inOpen(world, u)) return false;
  const p = coverNear(world, u, u.pos, TACTICS.coverReachM, t.pos);
  return p !== null && dist(p, t.pos) > TACTICS.coverHereM && runTo(world, u, c.m, p);
}

/** Is it this squad's turn to go forward? */
const goes = (c: Ctx, u: Unit): boolean => c.presses && c.order.role === 'assault' && c.order.go && u.moraleState !== 'pinned';

function assault(world: World, u: Unit, c: Ctx): boolean {
  const t = c.order.target;
  if (!goes(c, u) || !foot(t) || !inCircle(c.circle, t.pos)) return false;
  dropPosition(u);
  if (canAssault(world, u, t)) {
    const step = stepAssault(world, u, t);
    if (step === 'off') return c.circle === null && goBack(world, u, c, ASSAULT.backM);
    u.status = 'status.bounding';
    c.m.want = 'assault';
    c.m.fireMove = step === 'run';
    return true;
  }
  const via = wayPoint(world, u, t, c.order.rank);
  moveTo(world, u, inCircle(c.circle, via) ? via : t.pos);
  u.status = 'status.bounding';
  c.m.want = 'bound';
  return true;
}

/** The place its positions are searched round: its line slot or errand post when near, else where it is. */
function anchorOf(u: Unit, c: Ctx): V2 {
  // (6.0: a unit that holds or withdraws for a mission looks for its positions round its goal, however far that is.)
  if (u.intent && (u.intent.stance === 'hold' || u.intent.stance === 'withdraw' || u.intent.stance === 'delay') && dist(u.pos, u.intent.goal) > c.role.leashM + 25) return u.intent.goal;
  const post = u.opRole === 'line' && !u.spearhead ? c.s.slots[u.id] : u.opTarget;
  return post && dist(u.pos, post) <= c.role.leashM + 25 ? post : u.pos;
}

function runTo(world: World, u: Unit, m: Mind, p: V2 | null): boolean {
  if (!p) return false;
  moveTo(world, u, p);
  u.status = 'status.toCover';
  m.want = 'bound';
  return true;
}

function cover(world: World, u: Unit, c: Ctx): boolean {
  if (!c.hit || !inOpen(world, u)) return false;
  const pinned = u.moraleState === 'pinned';
  if (!pinned && u.suppression >= REFLEX.houseSuppression && markShot(world, u, c.threat, REFLEX.houseM, c.circle) && takeShelter(world, u, c.circle)) return true;
  const reachM = pinned ? REFLEX.pinnedReachM : REFLEX.coverReachM;
  return runTo(world, u, c.m, takePosition(world, u, { anchor: u.pos, leashM: reachM, threat: c.threat, target: c.target, reachM, keepIn: c.circle }));
}

function beatenOff(world: World, u: Unit, c: Ctx): boolean {
  const lost = c.hit && c.target === null && inOpen(world, u);
  c.m.noReply = lost ? c.m.noReply ?? world.time : null;
  // (6.0: a rearguard stands until its time is up: unitIntent.holdUntil)
  if (u.moraleState === 'pinned' || c.circle || standsFast(u, world.time)) return false;
  const gaveUp = c.presses && c.order.cooling && c.sn.underFire && inOpen(world, u) && world.time >= c.m.coolUntil;
  if (!gaveUp && !(c.m.noReply !== null && world.time - c.m.noReply >= REFLEX.noReplyS)) return false;
  return goBack(world, u, c, REFLEX.outM);
}

function standHere(u: Unit, c: Ctx, open: boolean): boolean {
  c.m.stand = true;
  c.m.want = 'fire';
  if (u.moraleState === 'pinned') dropPosition(u);
  u.status = u.moraleState !== 'normal' ? 'status.suppressed' : open ? 'status.engaging' : 'status.engagingFromCover';
  return true;
}

function position(world: World, u: Unit, c: Ctx): boolean {
  const t = c.target;
  const near = t !== null && (!u.moving || dist(u.pos, t.pos) <= (u.primary?.range ?? 0) * REFLEX.haltK);
  if (!near && !c.hit) return waits(world, u, c);
  if (u.moraleState !== 'pinned' && !c.hit) {
    const p = takePosition(world, u, { anchor: anchorOf(u, c), leashM: c.role.leashM, threat: c.threat, target: t, reachM: REFLEX.coverReachM, keepIn: c.circle });
    if (runTo(world, u, c.m, p)) return true;
  }
  return standHere(u, c, inOpen(world, u));
}

/** Out of contact: a beaten-off squad waits for support, a holding squad keeps the position it fought from for a while. */
function waits(world: World, u: Unit, c: Ctx): boolean {
  const cooling = c.role.presses && world.time < c.m.coolUntil;
  const keeps = !c.role.presses && !u.moving && world.time - c.m.lastContact < REFLEX.keepS && c.m.lastContact > 0;
  if (!cooling && !keeps) return false;
  stop(u);
  u.status = 'status.holding';
  return true;
}

const ACT: Readonly<Record<Rung, (world: World, u: Unit, c: Ctx) => boolean>> = { breakContact, beatenZone, tank, assault, cover, beatenOff, position };

// ---------------------------------------------------------------- entry

function footLadder(world: World, u: Unit, s: Front, m: Mind): Rung | 'bay' | null {
  const c = look(world, u, s, m);
  // Under fire a squad that stands is flat on the ground (harder to hit: protection.POSTURE).
  if (c.hit) u.groundUntil = world.time + TACTICS.groundHoldS;
  if (leaving(world, u, s)) return u.moraleState === 'pinned' ? (standHere(u, c, true), 'position') : null;
  // A deck or a ford is crossed, whoever shoots; it may fire on the way.
  if (c.target && crossingState(world, u) > 0) {
    m.fireMove = true;
    return null;
  }
  const bay = u.opRole === 'line' && !u.spearhead && u.behavior !== 'rally' ? bayToHold(world, u, s) : null;
  if (bay && inCircle(c.circle, bay) && !(c.sn.tank && c.sn.tankD <= REFLEX.bayTankM) && holdBay(world, u, s, bay, c.target !== null)) return 'bay';
  for (const r of RUNGS) if (ACT[r](world, u, c)) return r;
  return null;
}

function crewLadder(world: World, u: Unit, s: Front, m: Mind): Rung | null {
  const sn = sense(world, u);
  const threat = sn.enemyValue > 0 ? { x: sn.threat.x, z: sn.threat.z } : s.targetPos;
  if (sn.underFire) m.lastContact = world.time;
  if (leaving(world, u, s)) return null;
  if (u.moraleState !== 'pinned' && fallBack(world, u, s, sn, threat, homeFor(world, u), roleOf(u, s).losingK)) {
    m.want = 'withdraw';
    u.targetId = null;
    return 'breakContact';
  }
  // 6.0: with an enemy in its sights it stays on the gun, down on the ground, until the shells come thick (crewHold.ts).
  if (keepsFiring(world, u)) {
    applyPosture(u, sn);
    goToGround(world, u, sn, threat);
  } else if (takeShelter(world, u)) return 'beatenZone';
  else if (crewReact(world, u, s, sn)) {
    m.want = 'withdraw';
    u.targetId = null;
    return 'beatenZone';
  }
  const t = world.unitAlive(u.targetId);
  if (u.def.id === 'mg' && foot(t)) reportContact(world, u, t, false);
  return null;
}

/** The ladder for `u`: the rung that took this think, or null (the role goes on). */
export function climb(world: World, u: Unit, s: Front): Rung | 'bay' | null {
  if (u.def.kind === 'vehicle' || u.fixed || u.mounted || u.ridingTankId != null || u.rail?.stage === 'aboard' || garrisonCover(u) !== null) return null;
  const m = mindOf(u);
  m.tick = world.tick;
  m.stand = false;
  m.fireMove = false;
  m.want = null;
  if (u.def.kind === 'crew') return crewLadder(world, u, s, m);
  if (isCommander(u.def) || u.primary === null) return takeShelter(world, u) ? 'beatenZone' : null;
  return footLadder(world, u, s, m);
}
