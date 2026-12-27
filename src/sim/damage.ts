import { damageDumps } from './supplyDumps';
import { tallyOf } from './supplyDumps';
import { worksProtect } from './works';
import { trenchProtection, trenchSuppressionMul } from './trenchSlots';
import { smallArmsMul } from './infantryFire';
import { directDamageMul, flankRow, protectionAgainst, type ProtectionRow } from './protection';
import { moraleHpLoss, moraleSuppressionLoss } from './squadMorale';
import { PROTECT_AB } from './squadTable';
import { absorbHit, damageStructure, garrisonBlastMul, garrisonCover, isStructure, leaveStructure } from './structures';
import { MOTOR } from './movement';
import { towDamageMul, tows } from './tow';
import { COMBAT, COVER, type CoverLevel } from './config';
import { crowding, OPS } from './operations';
import { armorSuppressionMul, blastFalloff, heTargetMul, isSupplyTruck, type ArmorFacing } from './formulas';
import { ARMOUR_FACING_AB, hitOn } from './armourFacing';
import { recordDamage, recordRemoval } from './stats';
import { moraleLossMul } from './groups/groupCommanders';
import { noteHit } from './events';
import { buildingsNear, isCollapsed, shieldBuilding } from './buildings';
import { noteBridgeHit } from './bridgeDamage';
import { exposureSuppressionMul } from './terrainrules';
import { hitBuilding, housedIn, insideBlastMul, noteShellBurst } from './shelter';
import type { Fort, ProjectileKind, Unit, V3 } from './types';
import { angleDiff, DEG, headingTo, type V2 } from './vec';
import type { World } from './world';
import { FRONTAGE } from './sectorTable';
import { crewBlastMul } from './artilleryAim';
import { scatterMul } from './routTactics';
import { teamPoints } from './squadFrontage';
import { damageEconAt } from './econ';
import { shipSunk } from './naval/navalFire';

/** A blast this wide (m) wears down every house in it, not only the one it falls on. */
const WIDE_BLAST_M = 40;

/**
 * 5.1 (owner: "reduce the damage reduction when the unit is near the building or cover"): being
 * near a wall, in a town or in a forest is at most this cover level; only occupying a building,
 * a work or a fort gives more. `lee` = in the lee of a house that stands between unit and shooter
 * (was 3, "garrisoned"); `terrain` caps terrain cover (was 2: town / near a wall).
 */
export const NEAR_COVER: { readonly lee: CoverLevel; readonly terrain: CoverLevel } = { lee: 1, terrain: 1 };

/** Query scratch arrays: the blast loop calls applyDamage, which queries with its own. */
const SC_WIPE: Unit[] = [];
const SC_BLAST: Unit[] = [];
const TEAMS: V2[] = [];

/**
 * Effective cover of `u` against an attack coming from `from` (fort cover is directional, 120° front).
 * A squad next to an intact building that stands between it and `from`: NEAR_COVER.lee (5.1, was 3).
 * `buildings=false` when the blast ray is already blocked by a building (no double counting, §4.3).
 */
export function coverAgainst(world: World, u: Unit, from: V2 | null, buildings = true): CoverLevel {
  if (u.def.kind === 'vehicle') return 0;
  // Inside a pillbox / bunker: its cover from every direction (structures.ts).
  const inside = garrisonCover(u);
  if (inside !== null) return inside;
  // 2.2: sheltering inside a building (shelter.ts): all-round cover while it stands.
  if (housedIn(world, u) >= 0) return 3;
  // Trench / sandbag line between us and the attacker: best cover.
  if (worksProtect(u, from)) return 3;
  if (u.fixed) {
    if (!from) return 3;
    return Math.abs(angleDiff(u.fixedFacing, headingTo(u.pos, from))) <= 60 * DEG ? 3 : 0;
  }
  if (u.fortId !== null) {
    const f = world.fortById(u.fortId);
    if (f && f.progress >= 1 && f.hp > 0) {
      const lvl: CoverLevel = f.kind === 'mg_bunker' ? 3 : 2;
      if (!from || Math.abs(angleDiff(f.facing, headingTo(f.pos, from))) <= 60 * DEG) return lvl;
    }
  }
  if (u.cover === 3 && buildings && from && shieldBuilding(world, u.pos, from) >= 0) return NEAR_COVER.lee;
  return u.cover > NEAR_COVER.terrain ? NEAR_COVER.terrain : u.cover;
}

/** Add suppression and the morale it costs (§5). */
export function addSuppression(world: World, u: Unit, amount: number): void {
  // 5.1 FIELDWORKS hook: a squad in a trench slot takes less suppression (fieldworksTable.ts).
  amount *= trenchSuppressionMul(u);
  if (amount <= 0 || u.hp <= 0) return;
  const before = u.suppression;
  u.suppression = Math.min(100, u.suppression + amount);
  const added = u.suppression - before;
  u.morale = Math.max(0, u.morale - moraleSuppressionLoss(u) * added * moraleLossMul(world, u));
  u.lastSuppressedAt = world.time;
}

/** The single HP mutation point. Handles death, resolve loss and logging. */
export function applyDamage(world: World, u: Unit, dmg: number, attackerOwner: number, weaponId: string, src = '?'): void {
  if (dmg <= 0 || u.hp <= 0 || (u.passOf !== undefined && u.passOf === attackerOwner)) return; // (safe conduct after a pact, pacts.ts)
  dmg *= world.data.rules.proposed_defaults.tempo_damage_multiplier ?? 1;
  if (u.mounted) dmg *= tows(u) ? towDamageMul(u) : MOTOR.mountedDamageMul; // packed in soft-skinned trucks; 6.0 stage E: a limbered gun and its truck (tow.ts)
  const maxHp = u.fixed ? 1400 : u.def.maxHp;
  const lost = Math.min(u.hp, dmg);
  u.hp -= lost;
  u.lastDamagedAt = world.time;
  if (isSupplyTruck(u.def)) noteTruckHit(world, u);
  u.morale = Math.max(0, u.morale - moraleHpLoss(u) * (lost / maxHp) * moraleLossMul(world, u));
  recordDamage(world.stats, attackerOwner, src, u, lost, u.hp <= 0, weaponId, world.time);
  world.tap?.damage(u, dmg, lost, attackerOwner, weaponId, src);
  noteHit(world, u, attackerOwner, lost, u.hp <= 0);
  if (u.hp > 0) return;
  u.hp = 0;
  world.emit({ t: 'death', pos: { x: u.pos.x, y: u.y, z: u.pos.z }, vehicle: u.def.kind === 'vehicle', unitType: u.def.id });
  world.note(u.owner, 'log.unitLost', { unit: u.def.id, weapon: weaponId, by: attackerOwner }, u.def.kind === 'vehicle' ? 'warn' : 'info');
  if (u.ship) shipSunk(world, u, attackerOwner);
  goneFromField(world, u, true);
}

/**
 * What every way of leaving the field has in common (death here, surrender and evacuation through `removeUnit`): a
 * truck's cargo is lost, the side's resolve and loss count (`loss`: not for the units of an eliminated side that leave
 * the map), the work or building slot is freed, the friends near lose a little morale. The unit's hp is already 0:
 * `world.removeDead` takes it off the lists, and a carrier's riders and a transport's load are dealt with by the
 * rules that watch for a dead carrier, whatever killed it.
 */
function goneFromField(world: World, u: Unit, loss: boolean): void {
  if (isSupplyTruck(u.def) && u.cargo > 0) tallyOf(world, u.owner).lost += u.cargo; // 6.0 stage D: the battle report's supply lost
  const f = world.factions[u.owner];
  if (loss && !u.fixed && f.alive) {
    if (world.data.rules.victory.resolve_enabled) f.resolve = Math.max(0, f.resolve - u.def.population * world.data.rules.victory.destroyed_population_resolve_multiplier);
    f.lostUnits++;
    (f.losses ??= { pop: 0, seen: 0, perMin: 0 }).pop += u.def.population;
  }
  if (u.fortId !== null) {
    const fort = world.fortById(u.fortId);
    if (fort && isStructure(fort.kind)) leaveStructure(world, u);
    else if (fort && (fort.occupant === u.id || loss)) fort.occupant = null;
    u.fortId = null;
  }
  if (!loss) return;
  // Nearby friends lose a little morale when a unit is wiped (rate-limited per unit).
  for (const n of world.spatial.query(u.pos.x, u.pos.z, 60, SC_WIPE)) {
    if (n.owner === u.owner && n.id !== u.id && n.hp > 0 && world.time - n.lastMoraleWipeAt > 10) {
      n.morale = Math.max(0, n.morale - COMBAT.friendWipeMoraleLoss);
      n.lastMoraleWipeAt = world.time;
    }
  }
}

/**
 * 6.0 stage D: a unit leaves the field WITHOUT being shot: it surrenders (credited to `by`, the captor: resolve and
 * the loss count fall as for a death) or is evacuated with an eliminated side (no loss booked against a side that is
 * gone). The one door beside applyDamage: stats, slots, cargo and morale are the same code as a death's.
 */
export function removeUnit(world: World, u: Unit, cause: 'surrendered' | 'evacuated', by: number): void {
  if (u.hp <= 0) return;
  recordRemoval(world.stats, u, cause, by, world.time);
  world.tap?.removed(u, cause, by);
  u.hp = 0;
  goneFromField(world, u, cause === 'surrendered');
}

/** Seconds a hit truck stays on its faction's "under fire" list (the rear-guard alert reads 90 s). */
export const TRUCK_HIT_MEMORY_S = 90;

/** Record a convoy truck taking fire so nearby combat units can escort it without scanning. */
function noteTruckHit(world: World, truck: Unit): void {
  const list = world.factions[truck.owner]?.trucksUnderFire;
  if (!list) return;
  for (let i = list.length - 1; i >= 0; i--) {
    if (world.time - list[i].at > TRUCK_HIT_MEMORY_S) list.splice(i, 1);
    else if (list[i].id === truck.id) {
      list[i].at = world.time;
      list[i].pos = { x: truck.pos.x, z: truck.pos.z };
      return;
    }
  }
  list.push({ id: truck.id, at: world.time, pos: { x: truck.pos.x, z: truck.pos.z } });
}

/** 5.2 protection row of a foot unit against fire from `from` (protection.ts); null: a vehicle, or the 5.1 numbers. */
const footRow = (world: World, u: Unit, from: V2 | null, cover: CoverLevel): ProtectionRow | null =>
  PROTECT_AB.on && u.def.kind !== 'vehicle' ? protectionAgainst(world, u, from, cover) : null;

/** A deflected round is shown by its ricochet alone. */
export const deflectCue = (): boolean => ARMOUR_FACING_AB.on;

/** Direct AP hit on a unit (projectile or hitscan). Returns whether it penetrated. */
export function resolveDirectHit(
  world: World, target: Unit, from: V2, attackerOwner: number,
  w: { id: string; damage: number; penetration: number; suppression: number }, firepower: number, src = '?',
): boolean {
  const def = target.def;
  const armored = def.armorFront > 0 || def.armorSide > 0;
  let penetrated = true;
  let arc: ArmorFacing | null = null;
  let dmg = w.damage * firepower;
  const cover0 = coverAgainst(world, target, from);
  const row = footRow(world, target, from, cover0);
  const flank = flankRow(world, target, from);
  if (armored) {
    // 6.0 stage E (armourFacing.ts): the plate the round meets, the chance to defeat it, damage by plate.
    const plate = hitOn(def, target.heading, headingTo(target.pos, from), w.penetration);
    arc = plate.arc;
    penetrated = world.rngCombat.chance(plate.chance);
    if (!penetrated) {
      dmg = 0;
      world.emit({ t: 'ricochet', pos: { x: target.pos.x, y: target.y + 2, z: target.pos.z } });
    } else dmg *= plate.damageMul;
  } else {
    // 5.1: small arms kill foot troops in the open faster; cover and trench bays keep that off (5.2: protection.ts).
    if (row) dmg *= directDamageMul(w.id, w.penetration, row) * flank.damage;
    else {
      dmg *= COVER[cover0].direct;
      dmg *= smallArmsMul(w.id, w.penetration, target, cover0, trenchProtection(target));
    }
    if (w.id === 'at_cannon') dmg *= COMBAT.atVsInfantryMul;
    dmg *= scatterMul(target); // 6.0: a broken squad is no knot of men (routTactics.ts)
    // A pillbox / bunker takes part of a direct hit on its occupants (structures.ts).
    dmg = absorbHit(world, target, dmg, w.penetration, attackerOwner);
  }
  const cover = coverAgainst(world, target, from);
  const supp = w.suppression * (row ? row.supp * flank.suppression : COVER[cover].supp) * armorSuppressionMul(def) * exposureSuppressionMul(world, target);
  if (dmg > 0 || !armored) addSuppression(world, target, supp);
  const before = target.hp;
  world.tap?.direct(target, from, attackerOwner, src, w.id, w.damage * firepower, dmg, arc, penetrated);
  applyDamage(world, target, dmg, attackerOwner, w.id, src);
  if (flank.morale > 0) target.morale = Math.max(0, target.morale - (flank.morale * (before - target.hp)) / target.def.maxHp);
  return penetrated;
}

/** HE blast at `at`; `exclude` is the primary target already resolved by the direct hit. */
export function resolveBlast(
  world: World, at: V3, radius: number, damage: number, suppression: number,
  attackerOwner: number, weaponId: string, kind: ProjectileKind | 'he', exclude: number | null, src = '?', quiet = false,
): void {
  // 5.1: the wider burst of artillery (data/artySplash.ts) is against troops; works and buildings see the old
  // radius, and so do sounds and the effects' choice of mortar bomb or howitzer shell; `burst` sizes what is drawn.
  const worksR = kind === 'shell' ? radius / (world.data.artySplash ?? 1) : radius;
  // `quiet` (stage E cue): a round the plate turned away shows its ricochet only, not the burst of a round that went in.
  if (!quiet) world.emit({ t: 'explosion', pos: at, radius: worksR, kind, ...(radius > worksR ? { burst: radius } : {}) });
  if (radius <= 0) return;
  // Structural damage: AP rounds are shaped for armour, not walls (capped and halved).
  const structural = kind === 'ap' ? Math.min(damage, 150) * 0.5 : damage;
  hitBuilding(world, at, structural, attackerOwner);
  if (worksR >= WIDE_BLAST_M) for (const k of buildingsNear(world.terrain, at, worksR)) {
    // (a missile takes the whole street, not only the house it falls on)
    const h = world.terrain.buildings[k];
    if (!isCollapsed(world, k)) hitBuilding(world, { x: h.x, y: at.y, z: h.z }, structural * blastFalloff(Math.hypot(h.x - at.x, h.z - at.z), worksR), attackerOwner);
  }
  noteBridgeHit(world, at, structural, attackerOwner);
  // 2.2: squads around an artillery / mortar burst look for a building to shelter in (shelter.ts).
  if (kind === 'shell') noteShellBurst(world, at);
  // 6.0: a squad deployed over its frontage is hit by the teams that are in the burst (squadFrontage.ts).
  // (a blast as big as that comes over a wall and a fold of the ground)
  const from = at.y + (worksR >= WIDE_BLAST_M ? 15 : 1);
  const hits = world.spatial.query(at.x, at.z, radius + 4 + FRONTAGE.frontageM / 2, SC_BLAST);
  for (const u of hits) {
    if (u.id === exclude || u.hp <= 0 || (u.rail && u.rail.trainId < -1)) continue; // (in the hold of a ship: with it or not at all)
    const d = Math.hypot(u.pos.x - at.x, u.pos.z - at.z, u.y - at.y);
    let fall = blastFalloff(d, radius);
    if (u.frontageM) {
      fall = 0;
      const teams = teamPoints(u, TEAMS);
      for (const p of teams) fall += blastFalloff(Math.hypot(p.x - at.x, p.z - at.z, u.y - at.y), radius);
      fall /= teams.length;
    }
    if (fall <= 0) continue;
    // Terrain fully separating blast and target: no HP damage; buildings in between: x.25 (par. 4.3).
    if (!world.terrain.los(at.x, from, at.z, u.pos.x, u.y + 1, u.pos.z, 1e9, 1e9, false)) continue;
    const blocked = !world.terrain.los(at.x, from, at.z, u.pos.x, u.y + 1, u.pos.z, 1e9);
    const blockMul = blocked ? 0.25 : 1;
    // Crowded troops suffer more under shellfire (shock + no room to go to ground).
    const crowdMul = kind === 'shell' && crowding(world, u) >= OPS.crowdThreshold ? 1.35 : 1;
    const cover = coverAgainst(world, u, { x: at.x, z: at.z }, !blocked);
    const kept = footRow(world, u, null, cover) ?? COVER[cover];
    // Inside a building (shelter.ts): reduced blast, the walls take part of it; no double count with the blocked ray.
    const inside = garrisonBlastMul(u) === null ? insideBlastMul(world, u, damage * fall * heTargetMul(u.def), attackerOwner) : null;
    const dmg = damage * fall * (garrisonBlastMul(u, d) ?? inside ?? kept.blast) * heTargetMul(u.def) * (inside !== null ? 1 : blockMul);
    const crew = (kind === 'shell' ? crewBlastMul(u) : 1) * scatterMul(u); // 6.0: half the men, half the harm (artilleryAim.ts); men on the run are no knot (routTactics.ts)
    const supMul = armorSuppressionMul(u.def) * (blocked ? 0.5 : 1) * crowdMul * exposureSuppressionMul(world, u);
    addSuppression(world, u, suppression * fall * kept.supp * supMul);
    applyDamage(world, u, dmg * crew, attackerOwner, weaponId, src);
  }
  for (const f of world.forts) damageFort(world, f, at, worksR, kind === 'ap' ? Math.min(damage, COMBAT.apStructureCap) : damage, attackerOwner);
  damageDumps(world, at, worksR, kind === 'ap' ? Math.min(damage, COMBAT.apStructureCap) : damage, attackerOwner, (d) => blastFalloff(d, worksR));
  // 2.2 economic buildings (econ.ts): shellfire wrecks factories, offices and depots.
  damageEconAt(world, at, worksR, (kind === 'ap' ? Math.min(damage, COMBAT.apStructureCap) : damage) * COMBAT.heTargetMul.fort);
}

/** Who last shelled a work (6.0 stage D: what stood on a sunk pontoon is credited to him: pontoon.sink). */
const fortHitBy = new WeakMap<Fort, number>();
export const lastFortAttacker = (f: Fort): number => fortHitBy.get(f) ?? -1;

function damageFort(world: World, f: Fort, at: V3, radius: number, damage: number, attackerOwner: number): void {
  if (f.hp <= 0) return;
  const d = Math.hypot(f.pos.x - at.x, f.pos.z - at.z);
  const fall = blastFalloff(Math.max(0, d - 3), radius);
  if (fall <= 0) return;
  if (isStructure(f.kind)) {
    // Pillbox / bunker: collapse throws the occupants out (structures.ts).
    damageStructure(world, f, damage * fall * COMBAT.heTargetMul.fort, attackerOwner);
    if (f.hp <= 0) world.emit({ t: 'explosion', pos: { x: f.pos.x, y: world.terrain.heightAt(f.pos.x, f.pos.z), z: f.pos.z }, radius: 8, kind: 'he' });
    return;
  }
  f.hp -= damage * fall * COMBAT.heTargetMul.fort;
  if (attackerOwner >= 0) fortHitBy.set(f, attackerOwner);
  if (f.hp <= 0) {
    f.hp = 0;
    const occ = world.unitAlive(f.occupant);
    if (occ) occ.fortId = null;
    f.occupant = null;
    world.emit({ t: 'explosion', pos: { x: f.pos.x, y: world.terrain.heightAt(f.pos.x, f.pos.z), z: f.pos.z }, radius: 6, kind: 'he' });
  }
}
