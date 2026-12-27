import { COMBAT, type CoverLevel } from './config';
import { atWindows, housedIn } from './shelter';
import { Ground } from './terrain';
import { ENFILADE, FLANK, PROTECT_AB, type FlankRow } from './squadTable';
import { isStructure } from './structures';
import { grounded } from './tacticsHooks';
import { slotOf, trenchProtection } from './trenchSlots';
import type { Unit } from './types';
import { angleDiff, DEG, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 one protection table for foot troops (replaces config.COVER x infantryFire.smallArmsMul): what a cover
 * level leaves of the fire on a squad. `hit`: hit chance; `small`: damage of a small-arms hit (x LETHALITY);
 * `direct`: of a gun's direct hit; `blast`: of splash; `supp`: suppression.
 */
export type ProtectionLevel = 'open' | 'light' | 'field' | 'house' | 'work' | 'trench' | 'water';
export interface ProtectionRow { readonly hit: number; readonly small: number; readonly direct: number; readonly blast: number; readonly supp: number }

export const PROTECTION: Readonly<Record<ProtectionLevel, ProtectionRow>> = {
  open: { hit: 1, small: 1, direct: 1, blast: 1, supp: 1 },
  /** A wood, a street, the lee of a house; a scrape or a communication trench. */
  light: { hit: 0.9, small: 0.7, direct: 0.95, blast: 0.95, supp: 0.85 },
  /** A dug pit (field cover). */
  field: { hit: 0.8, small: 0.48, direct: 0.88, blast: 0.875, supp: 0.65 },
  /** Inside a house, from before its windows (shelter.atWindows; from elsewhere: light): stops bullets; blast is shelter.insideBlastMul (more than a trench lets through is for that table). */
  house: { hit: 0.75, small: 0.45, direct: 0.85, blast: 0.8, supp: 0.55 },
  /** Behind sandbags, in a pillbox or strongpoint (its own absorb share comes on top). */
  work: { hit: 0.725, small: 0.42, direct: 0.825, blast: 0.775, supp: 0.5 },
  /**
   * UNTUNED, for the balance pass: 5.1's trench numbers were measured while the squad manning a bay got no trench
   * protection at all (trenchSlots.TRENCH_BAY_AB), so they are no guide.
   * In a trench bay, from its front. Its tier (fieldworksTable: small arms, gun hits, splash, suppression) comes on top. */
  trench: { hit: 0.875, small: 0.42, direct: 0.875, blast: 1, supp: 0.65 },
  /**
   * 6.0 wading a ford (riverProfile.ts): worse than the open. Slow men upright in the water are easier to hit and cannot
   * go to ground; the water takes some of a shell's splash. Suppression: terrainrules.exposureSuppressionMul comes on top.
   * UNTUNED, for the numbers lab.
   */
  water: { hit: 1.2, small: 1.15, direct: 1, blast: 0.85, supp: 1 },
};

/** Damage of a small-arms hit on foot troops in the open, x weapons.csv (not listed: 1). The 5.1 values. */
export const LETHALITY: Readonly<Record<string, number>> = { rifle: 1.9, recon_rifle: 1.9, engineer_rifle: 1.9, mg: 1.5 };

/** Hit chance on foot troops by posture, on top of the level: lying, pinned flat, running back in small groups. */
export const POSTURE = { ground: 0.65, pinned: 0.5, running: 0.6 } as const;

const BY_NUMBER: readonly ProtectionLevel[] = ['open', 'light', 'field', 'work'];

/** Is `u` in a trench bay (its fortId may be the bay itself), not inside a building? */
export function inTrench(world: World, u: Unit): boolean {
  if (trenchProtection(u) === null) return false;
  const f = u.fortId === null ? undefined : world.fortById(u.fortId);
  return !f || !isStructure(f.kind);
}

/** Level of foot unit `t` against fire from `from` (null: from anywhere); `cover`: damage.coverAgainst for the same shot. */
export function levelOf(world: World, t: Unit, from: V2 | null, cover: CoverLevel): ProtectionLevel {
  if (inTrench(world, t)) return 'trench';
  if (world.terrain.groundAt(t.pos.x, t.pos.z) === Ground.Ford) return 'water';
  if (cover !== 3 || t.fortId !== null || housedIn(world, t) < 0) return BY_NUMBER[cover];
  return !from || atWindows(world, t, from) ? 'house' : 'light';
}

/** The way the bay under `t` faces for its side (null: none). */
function bayFacing(world: World, t: Unit): number | null {
  const f = t.fortId === null ? undefined : world.fortById(t.fortId);
  if (f?.kind === 'trench') return f.owner === t.owner ? f.facing : f.facing + Math.PI;
  return slotOf(world, t)?.facing ?? null;
}

/** The way a foot unit faces the fight: its bay or work, else its target, else its heading. */
export function footFacing(world: World, t: Unit): number {
  const bay = inTrench(world, t) ? bayFacing(world, t) : null;
  if (bay !== null) return bay;
  if (t.worksFacing !== null) return t.worksFacing;
  if (t.fixed) return t.fixedFacing;
  const target = world.unitAlive(t.targetId);
  return target ? headingTo(t.pos, target.pos) : t.heading;
}

/** Row of FLANK for an angle (rad) off the way the target faces. */
export function flankAt(off: number): FlankRow {
  const deg = Math.abs(angleDiff(0, off)) / DEG;
  return FLANK.find((r) => deg <= r.deg) ?? FLANK[FLANK.length - 1];
}

/** Flank row of fire from `from` on `t`; troops on the move or inside walls have no flank. */
export function flankRow(world: World, t: Unit, from: V2): FlankRow {
  if (!PROTECT_AB.on || t.def.kind === 'vehicle' || t.moving || t.routing || housedIn(world, t) >= 0) return FLANK[0];
  const f = t.fortId === null ? undefined : world.fortById(t.fortId);
  if (f && isStructure(f.kind)) return FLANK[0];
  return flankAt(angleDiff(footFacing(world, t), headingTo(t.pos, from)));
}

/** Share of its protection a bay keeps against fire from `from` (enfilade along it, or from behind). */
function bayShare(world: World, t: Unit, from: V2 | null): number {
  const face = from ? bayFacing(world, t) : null;
  return from && face !== null && Math.abs(angleDiff(face, headingTo(t.pos, from))) > ENFILADE.deg * DEG ? ENFILADE.share : 1;
}

/**
 * Protection of foot unit `t` against fire from `from`; `cover` = damage.coverAgainst for it. In a bay the row is what is
 * left to apply here: structures.absorbHit multiplies by the bay's own small-arms / direct-hit value afterwards.
 */
export function protectionAgainst(world: World, t: Unit, from: V2 | null, cover: CoverLevel): ProtectionRow {
  const level = levelOf(world, t, from, cover);
  const row = PROTECTION[level];
  if (level !== 'trench') return row;
  const bay = trenchProtection(t)!;
  const k = bayShare(world, t, from);
  const keep = (m: number): number => 1 - (1 - m) * k;
  const small = bay.smallArms < 1 ? row.small * bay.smallArms : PROTECTION.light.small;
  return { hit: keep(row.hit), small: keep(small) / bay.smallArms, direct: keep(row.direct * bay.directHit) / bay.directHit, blast: row.blast, supp: row.supp };
}

/** Damage multiplier of a direct hit on foot troops behind `row`. */
export const directDamageMul = (weaponId: string, penetration: number, row: ProtectionRow): number =>
  penetration <= COMBAT.smallArmsPenCutoff ? (LETHALITY[weaponId] ?? 1) * row.small : row.direct;

/** Hit-chance multiplier by posture. */
export function postureMul(world: World, t: Unit): number {
  if (t.def.kind === 'vehicle') return 1;
  if (t.moving) return t.routing || t.combat === 'withdraw' ? POSTURE.running : 1;
  return t.moraleState === 'pinned' ? POSTURE.pinned : grounded(world, t) ? POSTURE.ground : 1;
}

/** Hit chance on foot unit `t` relative to a standing squad in the open (formulas.hitProbability gets cover 0 and applies targetMovingMul, taken out here). */
export function footHitMul(world: World, t: Unit, from: V2, cover: CoverLevel): number {
  return protectionAgainst(world, t, from, cover).hit * postureMul(world, t) / (t.moving ? COMBAT.targetMovingMul : 1);
}

/** Share of rifle fire a level keeps off (position scores). */
export const worthOf = (level: ProtectionLevel): number => 1 - PROTECTION[level].hit * PROTECTION[level].small;
