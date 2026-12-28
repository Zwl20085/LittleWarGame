import { homeGrowM } from './capitalSize';
import { atWindows, faceWindow, housedIn, SHELTER } from './shelter';
import type { WeaponDef } from '../data/types';
import { arcClear, solveArc } from './ballistics';
import { railGunRow } from './railGunTable';
import { COMBAT, DISPERSION, TERRAIN_COMBAT, type CoverLevel } from './config';
import { addSuppression, coverAgainst, deflectCue, resolveBlast, resolveDirectHit } from './damage';
import { penAtRange } from './armourFacing';
import { holdsForFriend, LINE_OF_FIRE } from './lineOfFire';
import { fullValue, firepowerScale, hitProbability, isSupplyTruck } from './formulas';
import type { Projectile, Unit, V3 } from './types';
import { revealBattery } from './operations';
import { recordShot } from './stats';
import { sightLine } from './buildings';
import { garrisonBlind, garrisonRaise, weaponOf } from './structures';
import { forestConcealed, hasHighObserver, shotTerrainMul } from './terrainrules';
import { hostileMask } from './spatial';
import { accuracyMul } from './groups/groupCommanders';
import { angleDiff, DEG, dist, headingTo, turnToward, type V2 } from './vec';
import type { World } from './world';
import { kitFire } from './upgradekit';
import { groundHitMul, groundIntervalMul, targetBias, VETO } from './tacticsHooks';
import { shellTooNear } from './tacticsTarget';
import { artilleryObserves } from './visionArtillery';
import { aimAhead, ARTY_AIM, massAim, standScore, steadyWorth } from './artilleryAim';
import { moveScale, scaledLead } from './moveScale';
import { holdsFireMoving } from './fireHalt';
import { footTargetMul } from './infantryFire';
import { flankRow, footHitMul } from './protection';
import { heldDown, sustainMul } from './squadMorale';
import { supplyIntervalMul } from './supplyState';
import { PROTECT_AB } from './squadTable';
import { chargeMul, closeDefence } from './closeAssault';
import { rocketFire } from './rocketTeam';
import { noteMissionShot } from './fireMission';
import { shellable } from './observation';
import { blastAtSea, isTorpedo, runTorpedo, shipInRange } from './naval/navalFire';
import { aheadOf, seaRound, shotDown, sighted, steer } from './naval/coastMissile';
import { dived, hullDist } from './naval/ships';
import type { FireOrder } from './fireTable';
import { armOf, isMissile, indirectRow, isArtillery, isSalvo, sigmaAt } from './indirectTable';

/**
 * Reusable result arrays for the spatial queries below (no per-call allocation). Each call site
 * has its own: a loop over one of them may call a helper that queries with another, never the same.
 */
const SC_CANDS: Unit[] = [];
const SC_CLUSTER: Unit[] = [];
const SC_RISK: Unit[] = [];
const SC_SECONDARY: Unit[] = [];
const SC_RECON: Unit[] = [];
const SC_AP: Unit[] = [];

/** Muzzle / eye height; occupants of a pillbox / bunker fire from its raised embrasure (structures.ts). */
export const muzzleHeight = (u: Unit): number => (u.def.kind === 'vehicle' ? 2.4 : u.def.kind === 'crew' ? 1.3 : 1.6) + garrisonRaise(u);
export const centerHeight = (u: Unit): number => (u.def.kind === 'vehicle' ? 1.5 : 0.9);
const hitRadius = (u: Unit): number => (u.def.kind === 'vehicle' ? 3.2 : 4.5);

export const isIndirect = (w: WeaponDef): boolean => w.fireMode === 'ballistic';
const needsSetup = (u: Unit): boolean => u.def.setupSeconds > 0;

export type FireBlock = 'RANGE' | 'MIN_RANGE' | 'NO_LOS' | 'NOT_SET' | 'MOVING' | 'NO_AMMO' | 'ROUTING' | 'NO_ARC' | 'UNKNOWN' | 'NO_DAMAGE';

/** Can weapon `w` of `u` legally engage ground unit `t` right now (ignores facing; facing is handled by turning). */
export function canEngage(world: World, u: Unit, w: WeaponDef, t: Unit): FireBlock | null {
  if (u.routing) return 'ROUTING';
  if (u.passOf === t.owner || t.passOf === u.owner) return 'NO_DAMAGE'; // (safe conduct after a pact, pacts.ts)
  if (isIndirect(w) ? !shellable(world, u.owner, t) : !world.knows(u.owner, t) && !recentlySeen(world, u.owner, t.id)) return 'UNKNOWN';
  const d = dist(u.pos, t.pos);
  const range = w.range;
  if (range <= 0) return 'NO_DAMAGE';
  if (d > range) return 'RANGE';
  if (d < w.minRange) return 'MIN_RANGE';
  if (u.ammo + 1e-9 < w.ammoCost) return 'NO_AMMO';
  if (needsSetup(u) && u.setup !== 'set') return 'NOT_SET';
  if (u.moving && !w.canFireMoving) return 'MOVING';
  if (isIndirect(w) && !hasIndirectSolution(world, u, w, t.pos)) return 'NO_ARC';
  if (!isIndirect(w)) {
    // Small arms cannot hurt real armour (pen ≤15 vs armour >20) — don't waste time.
    if (w.penetration <= COMBAT.smallArmsPenCutoff && t.def.armorSide > COMBAT.smallArmsArmorCutoff) return 'NO_DAMAGE';
    // Forest hides units that hold fire; garrisons fire through windows (BALANCE_SPEC §7.1).
    if (forestConcealed(world, u.pos, t)) return 'NO_LOS';
    // Pillbox embrasures do not cover its rear arc.
    if (garrisonBlind(u, t.pos)) return 'NO_LOS';
    if (!sightLine(world, u, muzzleHeight(u), t, centerHeight(t)) || (w.fireMode === 'direct_projectile' && !flightClear(world, u, t))) return 'NO_LOS';
  }
  return null;
}

/**
 * Does a flat round of `u`, fired from `from`, get past the houses to `t`? A line of sight is looked at every 4 m
 * (terrain.los), a round meets every wall: a gun that saw a tank past the corner of a house fired round after round into the corner.
 */
export function flightClear(world: World, u: Unit, t: Unit, from: V2 = u.pos): boolean {
  const d = dist(from, t.pos);
  const y0 = world.terrain.heightAt(from.x, from.z) + muzzleHeight(u);
  const y1 = t.y + centerHeight(t);
  for (let s = u.def.kind === 'vehicle' ? 3 : 1; s < d - hitRadius(t); s++) {
    const x = from.x + ((t.pos.x - from.x) * s) / d;
    const z = from.z + ((t.pos.z - from.z) * s) / d;
    const b = world.terrain.buildingH(x, z);
    if (b > 0 && y0 + ((y1 - y0) * s) / d <= world.terrain.heightAt(x, z) + b) return false;
  }
  return true;
}

function recentlySeen(world: World, f: number, id: number): boolean {
  const s = world.lastSeen[f].get(id);
  return !!s && world.tick - s.tick <= world.data.rules.information.enemy_memory_seconds * world.tickHz;
}

/** Weapon/target role suitability matrix (AGENT_HANDOFF §4.4). */
function suitability(w: WeaponDef, t: Unit): number {
  const veh = t.def.kind === 'vehicle';
  const armored = veh && t.def.armorSide > 20;
  switch (w.id) {
    case 'rifle': case 'recon_rifle': case 'engineer_rifle': case 'mg': case 'coax_mg':
      return armored ? 0 : veh ? 0.6 : t.def.kind === 'crew' ? 0.8 : 1;
    case 'at_cannon':
      return armored ? 1 : veh ? 0.8 : t.def.kind === 'crew' ? 0.5 : 0.25;
    case 'light_cannon': case 'medium_cannon': case 'heavy_cannon':
      return armored ? 1 : t.def.kind === 'crew' ? 0.85 : 0.6;
    case 'aa_cannon':
      return armored ? 0.15 : 1;
    case 'mortar_shell': case 'howitzer_shell':
      return veh ? 0.25 : t.setup === 'set' || t.fixed || t.fortId !== null ? 1 : 0.8;
    default:
      return 0.5;
  }
}

function threatOf(t: Unit, me: Unit): number {
  const w = t.primary;
  if (!w) return 0;
  const vsMe = me.def.kind === 'vehicle' && me.def.armorSide > 20 ? (w.penetration > me.def.armorSide - 30 ? 1 : 0.1) : me.def.kind === 'vehicle' ? 0.6 : 1;
  return Math.min(1, ((w.damage / w.interval) / 40) * vsMe);
}

/** Pick a target with the weighted score + 20 % switch margin + 2 s hold. */
export function selectTarget(world: World, u: Unit, objective: V2 | null, anyWindow = false): void {
  const w = weaponOf(u);
  if (!w || isSalvo(u) || u.routing || w.range <= 0 || u.ammo + 1e-9 < w.ammoCost) {
    u.targetId = null;
    return;
  }
  const cur = world.unitAlive(u.targetId);
  const radius = w.range;
  // Only hostiles can score: owner-filtered query skips friendly-only cells (same order).
  const cands = world.spatial.queryOwners(u.pos.x, u.pos.z, radius, hostileMask(world, u.owner), SC_CANDS);
  let best: Unit | null = null;
  let bestScore = -1;
  let curScore = -1;
  const indirect = isIndirect(w);
  let behind = false; // (someone in range is not before the windows of its house: shelter.ts)
  for (const t of cands) {
    // Review MEDIUM 4: riders aboard a train or riding a tank are not targeted separately (the vehicle is the target).
    if (t.hp <= 0 || t.rail?.stage === 'aboard' || t.ridingTankId != null || !world.isHostile(u.owner, t.owner)) continue;
    const suit = suitability(w, t);
    if (suit <= 0) continue;
    const d = dist(u.pos, t.pos);
    if (d > radius || d < w.minRange) continue;
    if (!anyWindow && !atWindows(world, u, t.pos)) {
      behind = true;
      continue;
    }
    const objRel = objective ? Math.max(0, 1 - dist(t.pos, objective) / 300) : 0.5;
    const convoyBonus = isSupplyTruck(t.def) ? 0.15 : 0;
    let score = convoyBonus + 0.3 * threatOf(t, u) + 0.25 * suit + 0.2 * objRel + 0.15 * (1 - d / radius) + (t.id === u.targetId ? 0.1 : 0);
    // 5.1 tactics hook (tacticsTarget.targetBias): over-kill, flank shots, revealed crews, indirect-fire safe distance.
    const bias = targetBias(world, u, w, t);
    if (bias === VETO) continue;
    score += bias;
    if (!indirect) {
      if (t.id !== u.targetId && score <= bestScore) continue;
      const block = canEngage(world, u, w, t);
      if (block !== null && block !== 'NOT_SET' && block !== 'MOVING') continue;
    } else {
      if (!shellable(world, u.owner, t)) continue;
      const cluster = clusterBonus(world, t);
      const housed = housedIn(world, t) >= 0;
      // 2.2 wave 2: a shell must be worth it — supply is short, so guns hold fire on a lone squad
      // inside a building or a single vehicle and keep their rounds for exposed concentrations.
      // (Not at an enemy capital: a storm needs every gun on the defenders, sheltered or not.)
      if (shellWorth(suit, housed, cluster) * steadyWorth(t) < ARTY.minWorth + (u.ammo < ARTY.lowAmmo ? ARTY.lowAmmoExtra : 0) && !nearCapital(world, t)) continue;
      score += cluster * 0.2 - friendlyRisk(world, u, t.pos, w) * 2 + counterBatteryBonus(world, u.owner, t) + standScore(world, t);
      // 2.2: guns prefer exposed targets over squads sheltering inside intact buildings (shelter.ts).
      if (housed) score -= SHELTER.artyInsidePenalty;
      if (t.id !== u.targetId && score <= bestScore) continue;
      const block = canEngage(world, u, w, t);
      if (block !== null && block !== 'NOT_SET' && block !== 'MOVING') continue;
    }
    if (t.id === u.targetId) curScore = score;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (cur && curScore >= 0 && best && best.id !== cur.id) {
    const held = world.time - u.targetSince < COMBAT.targetHoldSeconds;
    if (held || bestScore < curScore * (1 + COMBAT.targetSwitchMargin)) return;
  }
  if (best && bestScore > 0) {
    if (best.id !== u.targetId) u.targetSince = world.time;
    u.targetId = best.id;
    u.targetScore = bestScore;
  } else if (behind) selectTarget(world, u, objective, true);
  else {
    // Nothing on land: a ship within reach (naval/navalFire.ts).
    u.targetId = world.ships.length > 0 ? shipInRange(world, u, w)?.id ?? null : null;
  }
}

/**
 * 2.2 wave 2 (lead: with sheltering on, guns fired 1.5–2× the shells for −6 % damage): what one
 * indirect round on this target is worth — role suitability × exposure (a squad inside an intact
 * building takes ×0.3 blast) × concentration (0.5 alone … 1.5 with four or more around it).
 */
export const ARTY = {
  /** Mirrors shelter.ts SHELTER.insideBlastMul (5.1: 0.3 -> 0.65). */
  housedExposure: 0.65,
  /**
   * Below this worth an indirect weapon does not engage … 5.1: 0.2 -> 0.27 with housedExposure 0.65, so a
   * lone squad inside a building (0.8 × 0.65 × 0.5 = 0.26) is still not worth a shell; a lone exposed squad is 0.4.
   */
  minWorth: 0.27,
  /** … and a battery under lowAmmo of its load needs lowAmmoExtra more. */
  lowAmmo: 0.5,
  lowAmmoExtra: 0.1,
  /** Every target within this of its capital (a city without suburbs: capitalSize.ts) is worth a shell (capital storms). */
  capitalR: 450,
} as const;

/** Target within ARTY.capitalR of its own faction's capital HQ. */
function nearCapital(world: World, t: Unit): boolean {
  return dist(t.pos, world.hqPos(t.owner)) < ARTY.capitalR + homeGrowM(world, t.owner);
}

export function shellWorth(suit: number, housed: boolean, cluster: number): number {
  return suit * (housed ? ARTY.housedExposure : 1) * (0.5 + cluster);
}

const SC_WORK: Unit[] = [];
/**
 * Is somebody we know of in range of indirect-fire unit `u` from `at`, whom it would shell if he stood in sight (selectTarget's
 * worth of a shell; one on the move counts, he may halt), and with none of ours too near him? The reason for a gun to stand
 * where it is, and for a post. `share`: of its range.
 */
export function workFrom(world: World, u: Unit, at: V2 = u.pos, share = 1): boolean {
  const w = weaponOf(u);
  if (!w || w.range <= 0) return false;
  return world.spatial.queryOwners(at.x, at.z, w.range * share, hostileMask(world, u.owner), SC_WORK).some((t) =>
    t.hp > 0 && !t.routing && t.behavior !== 'retreat' && t.rail?.stage !== 'aboard' && t.ridingTankId == null && dist(at, t.pos) >= w.minRange && world.knows(u.owner, t)
    && shellWorth(suitability(w, t), housedIn(world, t) >= 0, clusterBonus(world, t)) >= ARTY.minWorth && !shellTooNear(world, u, w, t));
}

/** 6.0: harassing fire of a howitzer at a target that stands alone (ARTY_AIM.soloInterval). */
function soloMul(world: World, w: WeaponDef, t: Unit): number {
  return w.id === 'howitzer_shell' && clusterBonus(world, t) <= 0 && !nearCapital(world, t) ? ARTY_AIM.soloInterval : 1;
}

function clusterBonus(world: World, t: Unit): number {
  let n = 0;
  for (const o of world.spatial.query(t.pos.x, t.pos.z, 25, SC_CLUSTER)) if (o.owner === t.owner && o.hp > 0) n++;
  return Math.min(1, (n - 1) / 3);
}

/** Expected friendly harm ratio for an indirect shot at `aim` (§8.3); >0 means risky. */
function friendlyRisk(world: World, u: Unit, aim: V2, w: WeaponDef): number {
  const r = DISPERSION.ninetyFiveFactor * sigmaAt(w.id, dist(u.pos, aim)) + w.blastRadius;
  let friend = 0;
  let enemy = 0;
  for (const o of world.spatial.query(aim.x, aim.z, r, SC_RISK)) {
    if (o.hp <= 0) continue;
    const v = fullValue(o.def);
    if (o.owner === u.owner) friend += v;
    else if (world.isHostile(u.owner, o.owner)) enemy += v;
  }
  return friend > 0.2 * enemy ? 1 : 0;
}

function intervalMul(world: World, u: Unit, t: Unit | null = null): number {
  const s = world.data.rules.supply;
  let m = 1;
  if (u.ammo < s.critical_ammo_threshold) m *= s.critical_ammo_interval_multiplier;
  else if (u.ammo < s.low_ammo_threshold) m *= s.low_ammo_interval_multiplier;
  m = Math.max(m, supplyIntervalMul(world, u)); // 6.0 stage D: the supply state slows fire (not stacked with low ammunition)
  const held = heldDown(u); // 5.2: suppression silences foot troops by state (squadMorale.ts)
  if (held) return m * Math.max(held.interval, groundIntervalMul(world, u)) * (t ? sustainMul(u, t) : 1);
  if (u.moraleState === 'pinned') m *= 1.5;
  // 5.1 tactics hook: a unit gone to ground fires slower (tacticsHooks.groundIntervalMul).
  m *= groundIntervalMul(world, u);
  return t ? m * sustainMul(u, t) : m;
}

/** Rotate turret/crew mount toward the target; returns true when aligned enough to fire. */
function aim(world: World, u: Unit, at: V2): boolean {
  const want = headingTo(u.pos, at);
  const k = u.def.kind;
  if (k === 'infantry') {
    u.turret = want;
    return true;
  }
  const rate = k === 'vehicle' ? u.def.turretTurnDegps : COMBAT.setupTurnDegps;
  if (k === 'vehicle' && rate === 0) return true;
  u.turret = turnToward(u.turret, want, rate * DEG * world.dt);
  if (k === 'crew' && u.setup === 'set' && !u.moving) u.heading = u.turret;
  return Math.abs(angleDiff(u.turret, want)) < 6 * DEG;
}

/** Per-tick weapon handling for one unit. */
export function updateWeapons(world: World, u: Unit): void {
  if (u.hp <= 0 || u.railGun || u.behavior === 'evacuate' || u.mounted || u.ridingTankId != null || world.time < u.mountUntil || u.rail?.stage === 'aboard' || u.rail?.stage === 'craft') return;
  u.cooldown1 = Math.max(0, u.cooldown1 - world.dt);
  u.cooldown2 = Math.max(0, u.cooldown2 - world.dt);
  if (u.routing) { if (u.fireOrder?.burst !== undefined) u.fireOrder = undefined; return; }
  // A pillbox occupant fires the pillbox's built-in MG instead of its own weapon (structures.ts).
  const w = weaponOf(u);
  if (w && isSalvo(u)) {
    if (u.fireOrder?.burst !== undefined) salvo(world, u, w, u.fireOrder, u.fireOrder.burst);
  } else if (w && u.fireOrder && isIndirect(w)) {
    // 6.0 stage E: a fire mission, at a place, before any target (fireMission.ts).
    const o = u.fireOrder;
    if (aim(world, u, o.at) && u.cooldown1 <= 0 && world.time >= o.notBefore && canLay(world, u, w, o.at) && fireAtPlace(world, u, w, o.at, o.sigma)) {
      u.cooldown1 = w.interval * intervalMul(world, u);
      noteMissionShot(world, u);
    }
  } else if (w) {
    const t = world.unitAlive(u.targetId);
    if (t) {
      const aligned = aim(world, u, t.pos);
      // 5.1: a foot squad on the move does not fire (fireHalt.ts).
      if (aligned && u.cooldown1 <= 0 && !holdsFireMoving(u) && canEngage(world, u, w, t) === null) {
        if (holdsForFriend(world, u, w, t)) u.cooldown1 = LINE_OF_FIRE.recheckS; // stage E: not through a friendly hull (lineOfFire.ts)
        else if (fire(world, u, w, t)) u.cooldown1 = w.interval * intervalMul(world, u, t) * soloMul(world, w, t);
      }
    } else if (needsSetup(u) && !u.moving && u.def.kind === 'crew') {
      // idle crew keeps facing its mount direction
    } else if (u.def.kind === 'vehicle') {
      u.turret = turnToward(u.turret, u.heading, u.def.turretTurnDegps * DEG * world.dt);
    }
  }
  const w2 = u.secondary;
  if (w2 && u.cooldown2 <= 0) {
    const t2 = pickSecondaryTarget(world, u, w2);
    if (t2 && fire(world, u, w2, t2)) u.cooldown2 = w2.interval * intervalMul(world, u);
    else u.cooldown2 = COMBAT.secondaryRetrySeconds; // nothing in range: don't rescan every tick
  }
  // 3.0 squad kit upgrade: AP grenades (upgradekit.ts).
  kitFire(world, u);
  // 6.0 stage E: a squad in position throws grenades back (closeAssault.ts); its rocket launcher (rocketTeam.ts).
  if (u.nades > 0) closeDefence(world, u);
  if (u.launcher) rocketFire(world, u);
}

/** A missile that finds no way out over the houses is tried again this often, so long (s); after that it stays aboard. */
const MISSILE_RETRY = { everyS: 1, forS: 15 } as const;
/** One launcher of a salvo: its rockets at their own pace, whatever the crew suffers; one that would burst on the crest before it is let go with the rest (not a missile: that is all there is). */
function salvo(world: World, u: Unit, w: WeaponDef, o: FireOrder, spread: number): void {
  if (u.moving || u.setup !== 'set') { u.fireOrder = undefined; return; } // (driven off: what is left stays aboard)
  const ship = o.ship === undefined ? null : world.unitAlive(o.ship);
  const hull = ship && !dived(world, ship) && (u.lastFiredAt >= o.notBefore || sighted(world, u.owner, ship)) ? ship : null;
  if (o.ship !== undefined && !hull && !o.anyway) { u.fireOrder = undefined; return; } // (sunk, or lost from sight before the first has gone: what is left is for another)
  const at = hull ? aheadOf(hull) : o.at;
  if (!aim(world, u, at) || u.cooldown1 > 0 || world.time < o.notBefore) return;
  const a = world.rngScatter.range(0, Math.PI * 2);
  const r = spread * Math.sqrt(world.rngScatter.range(0, 1));
  const gone = fireAtPlace(world, u, w, { x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r }, o.sigma, hull?.id ?? null);
  if (isMissile(u)) {
    if (gone && armOf(u) === 'missile') world.note(u.owner, 'log.missileAway', { x: Math.round(o.at.x), z: Math.round(o.at.z) }, 'info'); // (the enemy is told nothing: missileSight.ts)
    else if (!gone) {
      u.cooldown1 = MISSILE_RETRY.everyS;
      if (world.time > o.notBefore + MISSILE_RETRY.forS) u.fireOrder = undefined;
      return;
    }
  } else if (!gone) u.ammo = Math.max(0, u.ammo - w.ammoCost);
  u.cooldown1 = w.interval;
  if (u.ammo + 1e-6 < w.ammoCost) { u.ammo = 0; u.fireOrder = undefined; }
}

function pickSecondaryTarget(world: World, u: Unit, w: WeaponDef): Unit | null {
  const primaryT = world.unitAlive(u.targetId);
  if (primaryT && primaryT.def.kind !== 'vehicle' && dist(u.pos, primaryT.pos) <= w.range && canEngage(world, u, w, primaryT) === null) return primaryT;
  let best: Unit | null = null;
  let bd = Infinity;
  for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, w.range, hostileMask(world, u.owner), SC_SECONDARY)) {
    if (t.hp <= 0 || t.def.kind === 'vehicle' || !world.isHostile(u.owner, t.owner)) continue;
    const d = dist(u.pos, t.pos);
    if (d < bd && canEngage(world, u, w, t) === null) {
      bd = d;
      best = t;
    }
  }
  return best;
}

const MISSILE_BACK_M = { missile: 11, tactical: 7.3, salvo: 0 } as const;
/** (the missile stands behind its truck, which turns toward the place first) */
const missileAt = (u: Unit, heading: number): V3 => { const back = MISSILE_BACK_M[armOf(u)]; return { x: u.pos.x - Math.cos(heading) * back, y: u.y + 2.2, z: u.pos.z - Math.sin(heading) * back }; };
function muzzlePos(u: Unit): V3 {
  const rail = railGunRow(u.def);
  if (rail) return { x: u.pos.x + Math.cos(u.heading) * rail.muzzleM, y: u.y + rail.muzzleUpM, z: u.pos.z + Math.sin(u.heading) * rail.muzzleM };
  if (isMissile(u)) return missileAt(u, u.heading);
  const off = u.def.kind === 'vehicle' ? 3 : 0.5;
  return { x: u.pos.x + Math.cos(u.turret) * off, y: u.y + muzzleHeight(u), z: u.pos.z + Math.sin(u.turret) * off };
}

/** Fire one event; ammo and the muzzle effect are only spent when a round actually leaves. */
function fire(world: World, u: Unit, w: WeaponDef, t: Unit): boolean {
  faceWindow(world, u, t.pos);
  const m = muzzlePos(u);
  if (w.fireMode === 'hitscan') fireHitscan(world, u, w, t, m);
  else if (w.fireMode === 'direct_projectile') fireDirect(world, u, w, t, m);
  else if (!fireIndirect(world, u, w, t, m)) return false;
  spend(world, u, w, t.pos, m);
  return true;
}

/** The round has left: ammunition, the books, the sound-ranging fix and the muzzle effect. */
function spend(world: World, u: Unit, w: WeaponDef, at: V2, m: V3): void {
  u.ammo = Math.max(0, u.ammo - w.ammoCost);
  u.lastFiredAt = world.time;
  recordShot(world.stats, u);
  world.tap?.shot(u, w, { pos: at });
  if (w.fireMode === 'ballistic') {
    // Sound ranging: the enemy gets a rough fix on a firing battery (counter-battery intel).
    if (!isMissile(u)) revealBattery(world, u, world.batteryReveals); // (nobody is to know of a missile before it is down)
    u.salvos++;
  }
  world.emit({ t: 'muzzle', pos: m, dir: u.turret, big: w.fireMode !== 'hitscan', weapon: w.id });
}

/** 6.0 stage E: may an indirect weapon be fired at the place `at` now (range, load, set up, halted, an arc)? */
function canLay(world: World, u: Unit, w: WeaponDef, at: V2): boolean {
  const d = dist(u.pos, at);
  return d <= w.range && d >= w.minRange && u.ammo + 1e-9 >= w.ammoCost && !u.moving && (!needsSetup(u) || u.setup === 'set') && hasIndirectSolution(world, u, w, at);
}

/** 6.0 stage E: one round at a place, whoever is there. */
export function fireAtPlace(world: World, u: Unit, w: WeaponDef, at: V2, sigma: number, ship: number | null = null): boolean {
  const m = muzzlePos(u);
  if (!fireAt(world, u, w, at, sigma, m, ship)) return false;
  spend(world, u, w, at, m);
  return true;
}

interface Aim { readonly cover: CoverLevel; readonly mul: number }
/** Cover level for formulas.hitProbability, and what the target's cover and posture leave besides (5.2: protection.ts for foot troops). */
function aimOn(world: World, u: Unit, w: WeaponDef, t: Unit, hitscan: boolean): Aim {
  const cover = coverAgainst(world, t, u.pos);
  if (PROTECT_AB.on && t.def.kind !== 'vehicle') return { cover: 0, mul: footHitMul(world, t, u.pos, cover) };
  return { cover, mul: hitscan ? footTargetMul(w.id, t, cover, groundHitMul(world, t)) : groundHitMul(world, t) };
}

function fireHitscan(world: World, u: Unit, w: WeaponDef, t: Unit, m: V3): void {
  const d = dist(u.pos, t.pos);
  const on = aimOn(world, u, w, t, true);
  const held = heldDown(u);
  const charge = chargeMul(u, t, d); // 5.2: a steady squad shoots an assault down (closeAssault.ts)
  const p = hitProbability({
    baseAccuracy: w.accuracy * (held?.hit ?? 1), distance: d, maxRange: w.range, shooterMoving: u.moving,
    shooterSuppressed: !held && u.moraleState !== 'normal', targetMoving: t.moving, cover: on.cover,
    terrainMul: shotTerrainMul(world, u, t, u.y + muzzleHeight(u)) * accuracyMul(world, u) * on.mul * charge.hit,
  });
  const hit = world.rngCombat.chance(p);
  const fp = firepowerScale(u.def, u.hp, u.fixed ? 1400 : u.def.maxHp) * charge.damage;
  const to: V3 = { x: t.pos.x + world.rngScatter.range(-2.5, 2.5), y: t.y + centerHeight(t), z: t.pos.z + world.rngScatter.range(-2.5, 2.5) };
  if (!hit) {
    to.x += world.rngScatter.range(-4, 4);
    to.z += world.rngScatter.range(-4, 4);
    to.y = world.terrain.heightAt(to.x, to.z);
  }
  world.emit({ t: 'tracer', from: m, to, hit, weapon: w.id });
  // Resolved after every unit has fired this tick, so a same-tick duel is order-independent (§5).
  const from = { ...u.pos };
  const owner = u.owner;
  const src = u.def.id;
  if (hit) world.deferred.push(() => { world.tap?.source(u); resolveDirectHit(world, t, from, owner, w, fp, src); });
  else if (t.def.kind !== 'vehicle') world.deferred.push(() => addSuppression(world, t, w.suppression * COMBAT.nearMissSuppressionMul * fp * flankRow(world, t, from).suppression));
}

/**
 * Lead of a flat-trajectory round on a moving target (m along its course). At scale 1 there was none (a
 * tank does 3-8 m in the round's flight, about its own hit radius); only the extra way of a faster target
 * is led, from its real speed.
 */
function directLead(world: World, w: WeaponDef, t: Unit, range: number): number {
  if (!t.moving || t.speedNow <= 0.05) return 0;
  return scaledLead((t.speedNow * range) / w.muzzleSpeed, moveScale(world), () => 0);
}

/** `fp`: share of full damage (the squad's strength; one man with a launcher fires at full: rocketTeam.ts). */
export function fireDirect(world: World, u: Unit, w: WeaponDef, t: Unit, m: V3, fp = firepowerScale(u.def, u.hp, u.fixed ? 1400 : u.def.maxHp)): void { // (a fixed crew has 1400 hp: world.spawnUnit)
  const d = dist(u.pos, t.pos);
  const on = aimOn(world, u, w, t, false);
  const held = heldDown(u);
  const p = hitProbability({
    baseAccuracy: w.accuracy * (held?.hit ?? 1), distance: d, maxRange: w.range, shooterMoving: u.moving,
    shooterSuppressed: !held && u.moraleState !== 'normal', targetMoving: t.moving, cover: on.cover,
    terrainMul: shotTerrainMul(world, u, t, u.y + muzzleHeight(u)) * accuracyMul(world, u) * on.mul,
  });
  const hit = world.rngCombat.chance(p);
  const g = world.data.rules.simulation.gravity_mps2;
  const lead = directLead(world, w, t, d);
  const aimPt: V3 = { x: t.pos.x + Math.cos(t.heading) * lead, y: t.y + centerHeight(t), z: t.pos.z + Math.sin(t.heading) * lead };
  if (!hit) {
    // Deterministic miss offset: lateral + long/short, decided now (no second pHit roll on impact).
    const bearing = headingTo(u.pos, t.pos);
    const lat = (world.rngCombat.chance(0.5) ? 1 : -1) * world.rngCombat.range(4, 9);
    const lon = world.rngCombat.range(-10, 14);
    aimPt.x += Math.cos(bearing) * lon - Math.sin(bearing) * lat;
    aimPt.z += Math.sin(bearing) * lon + Math.cos(bearing) * lat;
    aimPt.y = world.terrain.heightAt(aimPt.x, aimPt.z) + 0.5;
  }
  const dd = Math.hypot(aimPt.x - m.x, aimPt.y - m.y, aimPt.z - m.z);
  const tf = Math.max(0.05, dd / w.muzzleSpeed);
  const vel: V3 = { x: (aimPt.x - m.x) / tf, y: (aimPt.y - m.y) / tf + 0.5 * g * tf, z: (aimPt.z - m.z) / tf };
  spawnProjectile(world, {
    owner: u.owner, weapon: w, kind: 'ap', pos: m, vel, targetId: t.id, intendedHit: hit, sourceId: u.id, srcType: u.def.id,
    damage: w.damage * fp, blastRadius: w.blastRadius, suppression: w.suppression, penetration: penAtRange(w, d), // stage E: less at range (armourFacing.ts)
  });
}

/** Dispersion sigma for aimed indirect fire (§8.2): the target is seen (observation.shellable). A place on the map: fireMission.placeSigma. */
export function indirectSigma(world: World, u: Unit, w: WeaponDef, t: Unit, range: number): number {
  let sigma = sigmaAt(w.id, range);
  // 5.1: a gun crew of the faction on a height sees the target through its optics (visionArtillery.ts): with a spotter.
  if (artilleryObserves(world, u.owner, t) || hasReconSpotter(world, u.owner, t)) sigma *= DISPERSION.reconMul;
  // Observer on a crest (≥ 8 m above the target) or a church or tower: tighter fall of shot.
  if (hasHighObserver(world, u.owner, t)) sigma *= TERRAIN_COMBAT.highObserverSigmaMul;
  return sigma;
}

/**
 * Units whose observers tighten the fall of shot (DISPERSION.reconMul). 5.1 roster cut: recon is no
 * longer produced, so the front commander's staff (posted behind its front) carries the spotter role.
 */
const SPOTTER_IDS: ReadonlySet<string> = new Set(['recon', 'commander']);

function hasReconSpotter(world: World, f: number, t: Unit): boolean {
  for (const o of world.spatial.query(t.pos.x, t.pos.z, DISPERSION.reconRange, SC_RECON)) {
    if (o.owner !== f || !SPOTTER_IDS.has(o.def.id) || o.hp <= 0 || o.routing || o.moraleState !== 'normal') continue;
    if (world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, t.pos.x, t.y + 1, t.pos.z)) return true;
  }
  return false;
}

/**
 * Where to lay the guns on a moving target: its position after the shell's flight time, extrapolated
 * along its heading (observers call the correction; BALANCE_SPEC §8.2). Stationary targets: as is.
 */
function leadPoint(world: World, u: Unit, w: WeaponDef, t: Unit, m: V3, g: number, preferHigh: boolean): V2 {
  if (!t.moving || t.speedNow <= 0.05) return massAim(world, u.owner, t, w.blastRadius);
  const res = solveArc(m, { x: t.pos.x, y: world.terrain.heightAt(t.pos.x, t.pos.z), z: t.pos.z }, w.muzzleSpeed, g, w.minElevationDeg, w.maxElevationDeg, preferHigh);
  if (!res.ok) return t.pos;
  // 5.1 moveScale.ts: the part the gunners do not lead stays what it was at scale 1.
  const lead = scaledLead(t.speedNow * res.sol.tFlight, moveScale(world), (d) => Math.min(DISPERSION.leadMaxM, d * DISPERSION.leadFactor));
  return aimAhead(t, lead); // 5.1 artilleryAim.ts: along its route
}

function fireIndirect(world: World, u: Unit, w: WeaponDef, t: Unit, m: V3): boolean {
  const range = dist(u.pos, t.pos);
  const sigma = indirectSigma(world, u, w, t, range);
  const g = world.data.rules.simulation.gravity_mps2;
  const preferHigh = indirectRow(w.id).high;
  return fireAt(world, u, w, leadPoint(world, u, w, t, m, g, preferHigh), sigma, m);
}

/** Lay on `aimAt` and fire with scatter `sigma`: the arc, its clearance, the shell. */
function fireAt(world: World, u: Unit, w: WeaponDef, aimAt: V2, sigma: number, m: V3, ship: number | null = null): boolean {
  const g = world.data.rules.simulation.gravity_mps2;
  const preferHigh = indirectRow(w.id).high;
  const land = { x: aimAt.x + world.rngScatter.normal() * sigma, z: aimAt.z + world.rngScatter.normal() * sigma };
  const p1: V3 = { x: land.x, y: world.terrain.surfaceAt(land.x, land.z), z: land.z };
  const res = solveArc(m, p1, w.muzzleSpeed, g, w.minElevationDeg, w.maxElevationDeg, preferHigh);
  if (!res.ok) {
    u.status = 'status.noArc';
    return false;
  }
  const h = (x: number, z: number): number => world.terrain.heightAt(x, z) + world.terrain.buildingH(x, z);
  let sol = res.sol;
  if (!arcClear(m, sol, g, h)) {
    // Neither arc clears this fall of shot: the crew does not fire into the crest or the wall in
    // front of it (balance lab 1.1: ~30 % of howitzer shells used to burst short, many on our own
    // troops). Next tick draws a new fall of shot; a masked gun gets NO_ARC from canEngage.
    if (!res.alt || !arcClear(m, res.alt, g, h)) {
      u.status = 'status.noArc';
      return false;
    }
    sol = res.alt;
  }
  const fp = firepowerScale(u.def, u.hp, u.def.maxHp);
  spawnProjectile(world, {
    owner: u.owner, weapon: w, kind: 'shell', pos: m, vel: sol.vel, targetId: ship, intendedHit: false, sourceId: u.id, srcType: u.def.id,
    damage: w.damage * fp, blastRadius: w.blastRadius, suppression: w.suppression, penetration: w.penetration,
  });
  return true;
}

/** Whether an indirect weapon has any legal arc to `t` (used by AI to choose firing positions). */
export function hasIndirectSolution(world: World, u: Unit, w: WeaponDef, at: V2): boolean {
  const m: V3 = isMissile(u) ? missileAt(u, headingTo(u.pos, at)) : { x: u.pos.x, y: u.y + muzzleHeight(u), z: u.pos.z };
  return arcFrom(world, w, m, at);
}
/** The same from the muzzle `m`. */
export function arcFrom(world: World, w: WeaponDef, m: V3, at: V2): boolean {
  const g = world.data.rules.simulation.gravity_mps2;
  const p1: V3 = { x: at.x, y: world.terrain.heightAt(at.x, at.z), z: at.z };
  const res = solveArc(m, p1, w.muzzleSpeed, g, w.minElevationDeg, w.maxElevationDeg, true);
  if (!res.ok) return false;
  const h = (x: number, z: number): number => world.terrain.heightAt(x, z) + world.terrain.buildingH(x, z);
  return arcClear(m, res.sol, g, h) || (!!res.alt && arcClear(m, res.alt, g, h));
}

export function spawnProjectile(world: World, p: Omit<Projectile, 'id' | 'prev' | 'age' | 'done'>): void {
  world.projectiles.push({ ...p, id: world.newId(), prev: { ...p.pos }, pos: { ...p.pos }, age: 0, done: false });
}

/** Integrate projectiles with swept collision against terrain and units (§4.3, C05). */
export function updateProjectiles(world: World): void {
  const g = world.data.rules.simulation.gravity_mps2;
  const dt = world.dt;
  for (const pr of world.projectiles) {
    if (pr.done) continue;
    if (isTorpedo(pr)) { runTorpedo(world, pr); continue; }
    // In place: no two object allocations per projectile per tick.
    pr.prev.x = pr.pos.x; pr.prev.y = pr.pos.y; pr.prev.z = pr.pos.z;
    const led = seaRound(pr);
    if (led) steer(world, pr);
    pr.vel.y -= g * dt;
    pr.pos.x += pr.vel.x * dt; pr.pos.y += pr.vel.y * dt; pr.pos.z += pr.vel.z * dt;
    pr.age += dt;
    if (led && shotDown(world, pr)) { pr.done = true; world.emit({ t: 'explosion', pos: { ...pr.pos }, radius: 9, kind: 'he' }); continue; }
    const segLen = Math.hypot(pr.pos.x - pr.prev.x, pr.pos.y - pr.prev.y, pr.pos.z - pr.prev.z);
    const steps = Math.max(1, Math.ceil(segLen / 1.5));
    let impact: V3 | null = null;
    let hitUnit: Unit | null = null;
    for (let k = 1; k <= steps && !impact; k++) {
      const t = k / steps;
      const x = pr.prev.x + (pr.pos.x - pr.prev.x) * t;
      const y = pr.prev.y + (pr.pos.y - pr.prev.y) * t;
      const z = pr.prev.z + (pr.pos.z - pr.prev.z) * t;
      if (pr.kind === 'ap') {
        hitUnit = apCollision(world, pr, x, y, z);
        if (hitUnit) impact = { x, y, z };
      }
      if (!impact && !world.terrain.inBounds(x, z)) impact = { x, y: world.terrain.heightAt(x, z), z };
      if (!impact) {
        // Ground or a building (shells burst on walls and roofs instead of passing through).
        const gy = world.terrain.surfaceAt(x, z);
        const roof = gy + world.terrain.buildingH(x, z);
        if (y <= roof) impact = { x, y: Math.max(gy, Math.min(y, roof)), z };
      }
    }
    if (pr.age > 45) pr.done = true; // (a missile is up for half a minute)
    if (!impact) continue;
    pr.done = true;
    const wid = pr.weapon?.id ?? pr.kind;
    world.tap?.impact(pr);
    if (hitUnit) {
      const wentIn = resolveDirectHit(world, hitUnit, { x: pr.prev.x, z: pr.prev.z }, pr.owner,
        { id: wid, damage: pr.damage, penetration: pr.penetration, suppression: pr.suppression }, 1, pr.srcType);
      resolveBlast(world, impact, pr.blastRadius, pr.damage, pr.suppression, pr.owner, wid, 'ap', hitUnit.id, pr.srcType, !wentIn && deflectCue());
    } else {
      resolveBlast(world, impact, pr.blastRadius, pr.damage, pr.suppression, pr.owner, wid, pr.kind, null, pr.srcType);
    }
    if (world.map.sea) blastAtSea(world, impact, pr.blastRadius, pr.damage, led ? Infinity : pr.penetration, pr.owner, wid, pr.srcType, hitUnit?.id ?? null);
    world.tap?.impact(null);
  }
  for (let i = world.projectiles.length - 1; i >= 0; i--) if (world.projectiles[i].done) world.projectiles.splice(i, 1);
}

function apCollision(world: World, pr: Projectile, x: number, y: number, z: number): Unit | null {
  const aimedAt = world.ships.length > 0 ? world.unitAlive(pr.targetId) : null;
  if (aimedAt?.ship) return pr.intendedHit && hullDist(aimedAt, { x, z }) <= 1.5 && y - aimedAt.y < 14 ? aimedAt : null;
  for (const u of world.spatial.query(x, z, 5, SC_AP)) {
    if (u.hp <= 0 || u.id === pr.sourceId) continue;
    const isTarget = u.id === pr.targetId;
    // Missed rounds only collide with vehicles they physically cross; squads let AP pass through.
    if (!isTarget && u.def.kind !== 'vehicle') continue;
    if (isTarget && !pr.intendedHit && u.def.kind !== 'vehicle') continue;
    const r = isTarget && pr.intendedHit ? hitRadius(u) : 2.6;
    const dy = y - (u.y + centerHeight(u));
    if (Math.hypot(u.pos.x - x, u.pos.z - z) <= r && Math.abs(dy) < 3.5) return u;
  }
  return null;
}

/** Enemy guns located by sound ranging are priority targets for our artillery. */
function counterBatteryBonus(world: World, f: number, t: Unit): number {
  if (!isArtillery(t)) return 0;
  for (const r of world.batteryReveals) {
    if (r.by === t.owner && r.until > world.time && world.isHostile(f, r.by) && dist(r.pos, t.pos) < 90) return 0.45;
  }
  return 0;
}
