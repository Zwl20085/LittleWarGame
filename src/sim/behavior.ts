import { COMMAND6_AB } from './groups/contracts';
import { thinkUnit6 } from './groups/unitAction';
import { reflex } from './orderPriority';
import { rearOf } from './supplyState';
import { auditOwned, holdWorks, setOwnClock, withdrawing } from './unitIntent';
import { onSector } from './sectorTable';
import { selectTarget } from './combat';
import { thinkGarrison, thinkOccupy } from './command';
import { fallBackHome, hqDuty } from './homeguard';
import { captureCircle, inCircle } from './captureHold';
import { moveTo, stop } from './movement';
import { lerpV } from './fronts';
import { boundLine, boundOrder, unitFront } from './frontref';
import { thinkConvoyTruck } from './convoy';
import { structureDuty } from './structures';
import { transportDuty } from './transportjobs';
import { repairDuty } from './bridgeRepair';
import { engineerDuty } from './engineerJobs';
import { eagerOn, stormOn } from './strategyai';
import { rearmDuty } from './settlements';
import { musterDuty } from './muster';
import { isCommander, isSupplyTruck } from './formulas';
import { takeShelter } from './shelter';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { ARMOUR_AB } from './armour';
import { faceDanger, plated } from './armourFacing';
import { rocketReady } from './rounds';
import { maskedLong } from './lineOfFire';
import { infiltrationDuty } from './infiltration';
import { exitBlockDuty } from './exitBlock';
import { roamHuntDuty } from './roamHunt';
import { retreatHpOf } from './doctrines';
import { goalState } from './goalState';
import { findCover, goalLost, objectivePoint, siegeDig, slotCover, spread } from './behaviorUtil';
import { thinkEscort, thinkInfiltrator, thinkManeuver, thinkOpRaid, thinkRaid, thinkRearGuard, thinkSiegeParty, thinkSpearhead } from './behaviorOps';
import { tacticalAssault, TACTICS_AB } from './tacticsUnit';
import { regroup, startRegroup } from './tacticsFallback';
import { runAway } from './routTactics';
import { commitFire } from './tacticsTarget';
import { tankHalt } from './tacticsThreat';
import { slotLeash } from './tacticsCover';
import { marchIfSafe } from './tacticsMarch';
import { bayToHold, holdBay } from './bayHold';
import { crewStand, holdsGun } from './crewHold';
import { thinkArtillery, thinkCommander, thinkCrewWeapon, thinkEngineer, thinkRecon } from './behaviorCrew';
import { stormBound } from './duelStorm';
import { waitsAtAssembly } from './frontAssembly';
import { marchClock } from './moveScale';
import { applyFireHalt, fireStance } from './fireHalt';
import { roleFire } from './roleFire';
import { climb } from './squadLadder';
import { freshMind } from './squadMind';
import { updateState } from './squadState';
import { LADDER_AB } from './squadTable';


/** Next to a connected supply truck with an engineer (field repair point, §6.4). */
export function nearRepairPoint(world: World, u: Unit): boolean {
  const s = world.data.rules.supply;
  for (const o of world.spatial.query(u.pos.x, u.pos.z, s.truck_recovery_radius_m)) {
    if (o.owner === u.owner && isSupplyTruck(o.def) && o.hp > 0 && o.supplied) return true;
  }
  return false;
}

export function needsRetreat(world: World, u: Unit): boolean {
  if (isSupplyTruck(u.def)) return u.hp <= u.def.maxHp * 0.3;
  // 3.0: attrition preserves its force (doctrines.retreatHp); others, and every capital guard, the rules default.
  if (u.hp <= u.def.maxHp * retreatHpOf(world, u)) return true;
  return false;
}

export function readyToReturn(world: World, u: Unit): boolean {
  const s = world.data.rules.supply;
  return u.hp >= u.def.maxHp * s.return_hp_ratio && u.morale >= s.return_morale && (u.primary === null || u.ammo >= s.return_ammo_ratio);
}

/** Unit executor (≈0.4 s): choose behaviour + destination, then pick targets. */
/** A road / rail job or a bridge repair holds its engineer (unitIntent.holdWorks) this long past its last think on the job (s). */
const WORKS_HOLD_S = 6;

export function thinkUnit(world: World, u: Unit): void {
  // 6.0 the new command structure (groups/unitAction.ts); a supply truck still has its own executor (convoy.ts).
  if (COMMAND6_AB.on && !isSupplyTruck(u.def)) return thinkUnit6(world, u);
  setOwnClock(world.time);
  auditOwned(u); // 6.0 P1: a mission's unit somebody took without asking is counted and its mission told (unitIntent.ts)
  decide(world, u);
  applyFireHalt(world, u); // 5.1: foot squads stand to fire (fireHalt.ts)
  updateState(world, u, freshMind(world, u)?.want ?? null); // 5.2: combat state, cover object and facing
  faceDanger(world, u); // 6.0 stage E: a halted tank's hull toward the worst known anti-armour weapons, on any order (armourFacing.ts)
  // 5.1: tally the fire this unit commits to its target (over-kill control, tacticsTarget.ts).
  if (u.hp > 0) commitFire(world, u);
}

function decide(world: World, u: Unit): void {
  if (u.hp <= 0) return;
  const f = world.factions[u.owner];
  const s = unitFront(f, u);
  if (!s) return;
  if (u.fixed) {
    selectTarget(world, u, null);
    return;
  }
  if (u.behavior === 'evacuate') {
    stop(u);
    return;
  }
  const hq = world.hqPos(u.owner);
  // Routing is not overridable by orders (§5).
  if (u.routing) {
    if (u.behavior !== 'routing') world.note(u.owner, 'log.unitRouting', { unit: u.def.id }, 'info');
    u.behavior = 'routing';
    u.status = 'status.routing';
    // 5.1: to a rally point just behind the line, not across the map to the capital (tacticsFallback).
    // 6.0: into cover or out of sight first (routTactics.ts).
    if (TACTICS_AB.on) runAway(world, u, hq);
    else moveTo(world, u, hq);
    u.targetId = null;
    return;
  }
  // Rout over: a badly hurt unit falls back to the recovery zone; 5.1: the others regroup behind the line.
  if (u.behavior === 'routing') {
    const hurt = !TACTICS_AB.on || needsRetreat(world, u);
    u.behavior = hurt ? 'retreat' : 'advance';
    if (!hurt) startRegroup(u);
  }

  if (u.manual && runManual(world, u)) return;
  if (regroup(world, u)) {
    selectTarget(world, u, null);
    return;
  }

  if (u.behavior !== 'retreat' && u.behavior !== 'recover' && needsRetreat(world, u)) {
    u.behavior = 'retreat';
    u.status = 'status.retreat';
  }
  if (u.behavior === 'retreat') {
    marchIfSafe(world, u); // 5.1: an administrative move (tacticsMarch)
    const zone = rearOf(world, u) ?? lerpV(hq, world.cityOf(u.owner).exit, 1.2); // 6.0 stage D (B2): cut off, it goes to its pocket's middle
    moveTo(world, u, { x: zone.x + spread(u, 30).x, z: zone.z + spread(u, 30).z });
    if (dist(u.pos, hq) < world.data.rules.supply.city_recovery_radius_m) u.behavior = 'recover';
    selectTarget(world, u, null);
    return;
  }
  if (u.behavior === 'recover') {
    if (dist(u.pos, hq) > world.data.rules.supply.city_recovery_radius_m && !nearRepairPoint(world, u)) {
      u.behavior = 'retreat';
      return;
    }
    u.status = 'status.recovering';
    stop(u);
    if (readyToReturn(world, u)) u.behavior = 'rally';
    selectTarget(world, u, null);
    return;
  }
  // 2.0 defensive buildings (structures.ts, works agent): man a pillbox / bunker, work an assigned site, or go to a free building.
  // Round 7: HQ-point holders and breach responders before structure duty (a pillbox off the point must not hold them).
  // 2.2 (V22_SPEC §3.4): out of ammunition (fresh from production, or run dry) → nearest truck / stock first.
  // (2.2 wave 2: a raid party fights with what it carries; it does not walk home to rearm.)
  // 5.1: a unit fresh out of a capital gate forms up and draws at its gate's muster field first (muster.ts).
  if (musterDuty(world, u, moveTo, stop)) {
    selectTarget(world, u, null);
    return;
  }
  if (u.opRole !== 'raid' && rearmDuty(world, u, moveTo, stop, isCommander(u.def))) {
    selectTarget(world, u, null);
    return;
  }
  if (u.opRole === 'garrison' && hqDuty(world, u)) return;
  if (!isSupplyTruck(u.def) && structureDuty(world, u, s)) return;
  // 3.0: an engineer assigned to a road / rail job (transportjobs.ts).
  if (transportDuty(world, u)) { holdWorks(u, 'works', world.time + WORKS_HOLD_S); return; }
  // 5.0: an engineer the HQ sent to repair a fallen bridge (bridgeRepair.ts).
  if (repairDuty(world, u)) { holdWorks(u, 'crossing', world.time + WORKS_HOLD_S); return; }
  // 6.0 stage C: an engineer laying charges, floating an ordered pontoon or breaching for an attack (engineerJobs.ts).
  if (engineerDuty(world, u)) return;
  // 5.2: one ladder of reflexes for every foot squad and crew, whatever its role (squadLadder.ts).
  if (LADDER_AB.on && climb(world, u, s) !== null) return;
  // 2.2: shelled in the open → the nearest free building's lee wall until the shelling stops (shelter.ts).
  // (2.2 wave 2: a raid party keeps moving under fire — getting through is its job.)
  if (!LADDER_AB.on && u.opRole !== 'raid' && takeShelter(world, u)) return;
  if (isSupplyTruck(u.def)) return thinkConvoyTruck(world, u);
  if (!LADDER_AB.on && roleFire(world, u)) return; // 5.1: a squad on an errand halts to fire too, in cover when close (roleFire.ts)
  if (u.spearhead && thinkSpearhead(world, u)) return;
  if (u.opRole === 'garrison' && thinkGarrison(world, u)) return;
  if (u.opRole === 'occupy' && thinkOccupy(world, u)) return;
  if (u.opRole === 'maneuver' && thinkManeuver(world, u)) return;
  if (u.opRole === 'infiltrate' && thinkInfiltrator(world, u)) return;
  if (u.opRole === 'siege' && thinkSiegeParty(world, u, s)) return;
  if (u.opRole === 'raid' && thinkOpRaid(world, u)) return;
  if (u.opRole === 'rearguard' && thinkRearGuard(world, u)) return;
  const storming = stormBound(world, u); // 5.1 press: a squad of a storm wave takes no side job (duelStorm.ts)
  const onGun = holdsGun(world, u); // 6.0: a crew at its gun in a fight is not sent after somebody else (crewHold.ts)
  if (!onGun && (roamHuntDuty(world, u) || exitBlockDuty(world, u))) return; // 5.1 hunt of roaming forces, exit blocks
  if (!storming && !onGun && infiltrationDuty(world, u)) return; // 3.0 hunt / rear screen / zone-of-control chase
  // 2.1: a unit on a binding line order keeps its place on the line (no truck hunts / escorts away from it).
  const onLine = boundLine(s);
  // 2.2 (V22_SPEC §7): light tanks stay with their armour group; recon hunts the trucks.
  if (!onLine && (u.def.id === 'recon' || (u.def.id === 'light_tank' && !ARMOUR_AB.on)) && thinkRaid(world, u)) return;
  if (!onLine && !storming && u.def.kind !== 'crew' && thinkEscort(world, u)) return;
  if (s.posture === 'withdraw') {
    u.behavior = 'rally';
    u.status = 'status.withdraw';
  }
  if (u.behavior === 'rally') {
    marchIfSafe(world, u); // 5.1: an administrative move (tacticsMarch)
    u.status = 'status.rally';
    const rSpread = (world.data.rules.proposed_defaults.army_scale ?? 10) > 20 ? 60 : 35;
    const sp = spread(u, rSpread);
    const p = { x: s.rally.x + sp.x, z: s.rally.z + sp.z };
    moveTo(world, u, p);
    selectTarget(world, u, s.targetPos);
    // Support units do not wait for the infantry gate.
    if (u.def.kind !== 'infantry' && s.posture !== 'withdraw' && dist(u.pos, s.rally) < 70) u.behavior = 'advance';
    if (u.def.id === 'recon' && s.posture !== 'withdraw') u.behavior = 'advance';
    // Round 2: slow guns (0.7–1 m/s) spent 60–72 % of their life walking to rally points; they go
    // straight to their firing position instead.
    if (eagerOn() && (u.def.id === 'howitzer' || u.def.id === 'mortar') && s.posture !== 'withdraw') u.behavior = 'advance';
    // Round 2: the rally point is laid out from the capital, but units spawn at the forward town
    // nearest the front — they walked back to it, waited, and walked forward again. Units already
    // nearer the objective than the rally point, and reinforcements of a group in contact, join the
    // line directly (the frontal-massing gate in fronts.eagerPush keeps attacks from trickling).
    if (eagerOn() && s.posture !== 'withdraw' && s.reason !== 'reason.outmatched'
      && (s.advancing || s.mode === 'hold' || s.mode === 'push' || dist(u.pos, s.targetPos) < dist(s.rally, s.targetPos) - 50)) u.behavior = 'advance';
    return;
  }
  u.behavior = 'advance';
  // Round 3: a group recalled to the capital falls back in good order before it fights again.
  if (fallBackHome(world, u, s)) return;
  if (fallingBack(world, u, s)) return;
  // 6.0: a mission's withdrawal (a sector that falls back in order): to the new post, return fire only (unitIntent.ts).
  if (withdrawing(u)) {
    moveTo(world, u, u.intent!.goal);
    selectTarget(world, u, null);
    u.status = u.intent!.stance === 'withdraw' ? 'status.fallingBack' : 'status.advancing';
    return;
  }
  switch (u.def.id) {
    case 'mortar': case 'howitzer': return thinkArtillery(world, u, s);
    case 'mg': case 'at_gun': return thinkCrewWeapon(world, u, s);
    case 'recon': return thinkRecon(world, u, s);
    case 'engineer': if (thinkEngineer(world, u, s)) return; break;
    case 'commander': return thinkCommander(world, u, s);
    default: break;
  }
  thinkAssault(world, u, s);
  if (boundOrder(s)) orderStatus(u, s);
}

/** 2.1: a unit of a front on a binding order shows that order while it marches to / holds its place (the player sees obedience). */
function orderStatus(u: Unit, s: Front): void {
  if (u.status === 'status.advancing' || u.status === 'status.assaultCity') u.status = s.order.kind === 'attack' ? 'status.orderAttack' : 'status.orderMove';
  else if (u.status === 'status.holding') u.status = s.order.kind === 'attack' ? 'status.orderAttack' : 'status.orderHold';
}

function thinkAssault(world: World, u: Unit, s: Front): void {
  selectTarget(world, u, s.targetPos);
  const t = world.unitAlive(u.targetId);
  if (siegeDig(world, u, s, t)) return;
  const tanks = u.def.kind === 'vehicle';
  // 5.2: a foot squad gets here only when no reflex and no fight holds it (squadLadder.ts); what follows up to the slot rules is 5.1's.
  if ((tanks || !LADDER_AB.on) && engaged51(world, u, s, t)) return;
  advance(world, u, s, t);
}

/** 5.1 reactions and fire fight of the line: tanks, and foot squads with LADDER_AB off. True: it took this think. */
function engaged51(world: World, u: Unit, s: Front, t: Unit | null): boolean {
  // 5.1: a holding squad whose slot is a finished own trench bay goes straight to the bay and stays
  // there under fire, fighting from it: the bay is its cover (bayHold.ts; rout / fall back / tank at point blank still move it).
  const bay = bayToHold(world, u, s);
  if (bay && holdBay(world, u, s, bay, !!t)) return true;
  // 5.1: unit tactics (fall back, beaten zone, go to ground, tanks, use of ground: tacticsUnit.ts).
  if (tacticalAssault(world, u, s, t)) return true;
  const tanks = u.def.kind === 'vehicle';
  const w = u.primary;
  if (t && w) {
    const d = dist(u.pos, t.pos);
    // 5.1 halt to fire: stand and shoot (the route is kept), or take the turn to go forward (fireHalt.ts).
    const stance = fireStance(world, u);
    if (stance === 'fire') {
      u.status = 'status.engaging';
      return true;
    }
    const bound = stance === 'bound';
    if (u.moraleState !== 'normal' && !(bound && u.moraleState !== 'pinned')) {
      // Suppressed: go to ground; crawl to cover if close.
      const c = findCover(world, u, u.pos, 20, t.pos);
      if (c && dist(c, u.pos) > 3) moveTo(world, u, c);
      else stop(u);
      u.status = 'status.suppressed';
      return true;
    }
    const assault = s.posture === 'assault';
    if (!assault && !bound && d < w.range * (tanks ? 0.9 : 0.8)) {
      const c = tanks ? null : findCover(world, u, u.pos, 25, t.pos);
      if (c && dist(c, u.pos) > 3) moveTo(world, u, c);
      else stop(u);
      u.status = 'status.engaging';
      // Cautious push: when the enemy is pinned or we outnumber locally, bound forward.
      if (t.moraleState !== 'normal' || t.routing) moveTo(world, u, objectivePoint(u, s));
      return true;
    }
    // Round 2: assaulting foot squads in range bound from cover to cover toward the enemy
    // (buildings' lee walls, forest edges, crests) and shoot on the move, instead of crossing open ground.
    if (eagerOn() && (assault || bound) && !tanks && d < w.range) {
      // One bound at a time: no new cover search (and path) until the current bound is done.
      if (u.status === (bound ? 'status.bounding' : 'status.engaging') && u.path.length > 0) return true;
      const ahead = lerpV(u.pos, t.pos, 0.35);
      const c = findCover(world, u, ahead, 25, t.pos);
      if (c && dist(c, t.pos) < d - 5 && dist(c, u.pos) > 3) {
        moveTo(world, u, c);
        u.status = bound ? 'status.bounding' : 'status.engaging';
        return true;
      }
    }
  }
  return false;
}

/** Cover near the slot; the slot itself when that cover lies outside the capture circle the squad is to stand in (5.2). */
function slotPlace(world: World, u: Unit, s: Front, slot: V2, leash: number): V2 {
  const p = slotCover(world, u, slot, s.targetPos, leash);
  return LADDER_AB.on && !inCircle(captureCircle(world, u, s), p) ? slot : p;
}

/** Nobody to fight: to the slot, or on toward the objective. */
function advance(world: World, u: Unit, s: Front, t: Unit | null): void {
  const atObjective = dist(u.pos, s.targetPos) < 30;
  const holdish = s.posture === 'hold' || s.posture === 'fortify';
  const tanks = u.def.kind === 'vehicle';
  // 6.0: a squad that holds a sector goes straight to its post and stands there in cover, whatever its front is doing (sectors.ts).
  if (onSector(u) && !tanks && !t && s.slots[u.id]) {
    const post = s.slots[u.id];
    moveTo(world, u, dist(u.pos, post) < 60 ? slotPlace(world, u, s, post, TACTICS_AB.on ? slotLeash(u) : 25) : post);
    u.status = 'status.holding';
    return;
  }
  // Round 2: a group holding its line takes its slots in cover near them (the slot's cover spot is
  // cached per unit until the slot moves, so this costs one cover search per re-slot).
  if (eagerOn() && s.mode === 'hold' && !tanks && !t) {
    const slot = objectivePoint(u, s);
    if (dist(u.pos, slot) < 60) {
      // 5.1: within half the formation gap of the slot (MOVEMENT spacing table).
      moveTo(world, u, slotPlace(world, u, s, slot, TACTICS_AB.on ? slotLeash(u) : 25));
      u.status = 'status.holding';
      return;
    }
  }
  if (holdish && atObjective) {
    // 5.1 crowding round: cover near the unit's own (dispersed) slot, not near the objective centre
    // (every squad that reached the objective took cover within 30 m of its centre, 50-100 m off its slot).
    moveTo(world, u, slotPlace(world, u, s, objectivePoint(u, s), slotLeash(u)));
    u.status = 'status.holding';
    return;
  }
  u.status = s.targetCity !== null ? 'status.assaultCity' : 'status.advancing';
  const dest = approachPoint(u, s, objectivePoint(u, s));
  // 5.1: a tank does not drive alone into a town / wood near the enemy (tacticsThreat.tankHalt).
  const halt = TACTICS_AB.on && tanks ? tankHalt(world, u, dest) : null;
  moveTo(world, u, halt ?? dest);
  if (halt) u.status = 'status.awaitInfantry';
}

/**
 * Round 2: units far from their slot march on the group's shared front point first, so the long
 * leg reuses one cached flow field per group instead of one per slot (units now join the line
 * directly instead of gathering at the shared rally point).
 */
function approachPoint(u: Unit, s: Front, p: V2): V2 {
  // Round 4: a capital siege / storm goes straight for its ring slot (the front point sat at a river
  // 1.2–1.9 km out and held the whole besieging army there).
  if (stormOn() && s.op === 'siege' && s.targetCity !== null && s.opPhase !== '') return p;
  // 5.1 endgame: a unit waiting for the next wave goes straight to its assembly slot, not to the fighting front point.
  if (waitsAtAssembly(s, u)) return p;
  if (!eagerOn()) return p;
  // 5.2: the choice is held; back to the front point only when both are well out of reach again.
  const far = MARCH_LEG_AB.hold && direct.has(u) ? MARCH_LEG.againM : MARCH_LEG.nearM;
  if (dist(u.pos, p) > far && dist(u.pos, s.front) > far) {
    direct.delete(u);
    return s.front;
  }
  direct.add(u);
  return p;
}

/** Within nearM of its slot or the front point a unit goes for its slot; back to the front point beyond againM. */
export const MARCH_LEG = { nearM: 350, againM: 450 } as const;
/** A/B switch: `hold` off = 5.1, nearM both ways. */
export const MARCH_LEG_AB = { hold: true };
const direct = new WeakSet<Unit>();

/** 2.0 fall-back order (COMMAND_V2 §3): the front's units march to the new line before they fight again. */
const FALLBACK = {
  /** A unit is on the new line within this distance of its slot (the front point for crews without a slot). */
  arriveM: 40,
  /** After this long every unit fights where it is again (stragglers cut off from the line). */
  marchS: 150,
} as const;

/** Has `u` still to march to the line of a fall-back order? */
export function isFallingBack(world: World, u: Unit, s: Front): boolean {
  if (s.order.kind !== 'fallBack' || marchClock(world, world.time - s.order.issuedAt) > FALLBACK.marchS) return false;
  if (u.def.id === 'howitzer' || u.def.id === 'mortar' || u.def.id === 'commander' || crewStand(u)) return false; // (a mission's gun: its mission moves its post)
  return dist(u.pos, s.slots[u.id] ?? s.front) >= FALLBACK.arriveM;
}

/** Marching back on a fall-back order: no new fights forward, return fire only (true = handled). */
function fallingBack(world: World, u: Unit, s: Front): boolean {
  if (!isFallingBack(world, u, s) || !reflex(u, 'fallBack', world.time)) return false; // (orderPriority.ts: the one reflex slot)
  moveTo(world, u, s.slots[u.id] ?? s.front);
  selectTarget(world, u, null);
  u.status = 'status.fallingBack';
  return true;
}


/** Standing at the place movement gave it for an order to `p` (which may lie some way from `p`). */
function restsAt(u: Unit, p: V2): boolean {
  const g = goalState(u);
  return g.state === 'arrived' && g.wanted !== null && dist(g.wanted, p) < 1;
}

/** Manual command lifecycle (VISUAL_UX §5.2). Returns true if a manual task controlled the unit. */
export function runManual(world: World, u: Unit): boolean {
  const m = u.manual!;
  const mc = world.data.rules.manual_control;
  switch (m.type) {
    case 'move': {
      moveTo(world, u, m.dest);
      if (u.pathFailed || goalLost(u, m.dest)) {
        world.note(u.owner, 'log.unreachable', { unit: u.def.id }, 'warn');
        return finishManual(world, u);
      }
      selectTarget(world, u, null);
      u.status = 'status.manualMove';
      if (dist(u.pos, m.dest) <= mc.move_completion_radius_m || restsAt(u, m.dest)) {
        if (m.arrivedAt === null) m.arrivedAt = world.time;
        if (!m.hold && world.time - m.arrivedAt >= mc.move_completion_hold_seconds) return finishManual(world, u);
        if (m.hold) u.manual = { type: 'hold', pos: { ...m.dest } };
      }
      return true;
    }
    case 'attackMove': {
      selectTarget(world, u, m.dest);
      const t = world.unitAlive(u.targetId);
      if (t && !u.primary?.canFireMoving) stop(u);
      else moveTo(world, u, m.dest);
      if (!t && goalLost(u, m.dest)) {
        world.note(u.owner, 'log.unreachable', { unit: u.def.id }, 'warn');
        return finishManual(world, u);
      }
      u.status = 'status.manualAttackMove';
      if ((dist(u.pos, m.dest) < 15 || restsAt(u, m.dest)) && !t) {
        if (m.clearSince === null) m.clearSince = world.time;
        if (world.time - m.clearSince >= mc.attack_move_clear_seconds) return finishManual(world, u);
      } else m.clearSince = null;
      return true;
    }
    case 'focus': {
      const t = world.unitAlive(m.targetId);
      if (!t || world.time - m.startedAt > mc.focus_max_seconds || (!world.knows(u.owner, t))) return finishManual(world, u);
      u.targetId = t.id;
      u.targetSince = world.time;
      const w = u.primary;
      const d = dist(u.pos, t.pos);
      // (a squad with a rocket goes near enough for it; a vehicle behind a friendly hull drives on until its lane is clear)
      const reach = Math.min(w?.range ?? 0, plated(t.def) && rocketReady(u) ? world.data.weapons.get('rocket_launcher')?.range ?? Infinity : Infinity);
      if (w && (d > reach * 0.9 || (u.def.kind === 'vehicle' && d > 30 && maskedLong(world, u, t)))) moveTo(world, u, t.pos);
      else stop(u);
      u.status = 'status.manualFocus';
      return true;
    }
    case 'retreat': {
      const hq = world.hqPos(u.owner);
      moveTo(world, u, lerpV(hq, world.cityOf(u.owner).exit, 1.2));
      selectTarget(world, u, null);
      u.status = 'status.manualRetreat';
      if (dist(u.pos, hq) < world.data.rules.supply.city_recovery_radius_m) {
        u.manual = null;
        u.behavior = 'recover';
      }
      return true;
    }
    case 'hold': {
      if (dist(u.pos, m.pos) > 6) moveTo(world, u, m.pos);
      else stop(u);
      selectTarget(world, u, null);
      if (m.facing !== undefined && u.targetId === null && u.def.kind === 'crew' && u.setup === 'set') u.turret = m.facing;
      u.status = 'status.manualHold';
      return true;
    }
  }
}

function finishManual(world: World, u: Unit): boolean {
  u.manual = u.queue.shift() ?? null;
  if (!u.manual) {
    u.behavior = 'advance';
    world.note(u.owner, 'log.resumeAuto', { unit: u.def.id }, 'info');
  }
  return false;
}

