import { COMBAT, type CoverLevel } from './config';
import type { Unit } from './types';

/**
 * 5.1 engagement round (owner: "raise infantry output so infantry destroy each other's men faster, and make
 * cover matter more"): small arms against foot troops. In the open every hit does `open` times the table
 * damage of weapons.csv; behind cover level 2 / 3 it does the table damage; at light cover (level 1: a wood, a
 * street, the lee of a house) `lightShare` of the extra stays. Tank and pillbox MGs, guns, shells and everything fired at
 * vehicles are unchanged.
 */
export const SMALL_ARMS_AB = { on: true };

export const INFANTRY_FIRE = {
  /** Damage multiplier on foot troops in the open, by weapon (not listed: 1). */
  open: { rifle: 1.9, recon_rifle: 1.9, engineer_rifle: 1.9, mg: 1.5 } as Record<string, number>,
  /** Share of that extra damage left at light cover (level 1). */
  lightShare: 0.4,
  /** Target score taken off a foot target in a pillbox (selectTarget scores run about 0.3-1). */
  coveredPenalty: 0.15,
  /** Hit multiplier on foot troops on the move (was COMBAT.targetMovingMul 0.85: running was safer than standing). */
  movingTargetMul: 1,
  /** Hit multiplier on foot troops lying flat on bare ground (TACTICS.groundHitMul 0.6 stays for those in cover). */
  lyingOpenMul: 0.8,
} as const;

/** Rifle-calibre direct fire (the same cutoff as armour uses). */
export const isSmallArms = (penetration: number): boolean => penetration <= COMBAT.smallArmsPenCutoff;

/** Damage multiplier of a small-arms hit on foot unit `t` at cover level `cover`. */
export function smallArmsMul(weaponId: string, penetration: number, t: Unit, cover: CoverLevel): number {
  if (!SMALL_ARMS_AB.on || t.def.kind === 'vehicle' || !isSmallArms(penetration)) return 1;
  if (cover >= 2) return 1;
  const extra = (INFANTRY_FIRE.open[weaponId] ?? 1) - 1;
  return 1 + extra * (cover === 1 ? INFANTRY_FIRE.lightShare : 1);
}

/**
 * Hit-chance multiplier of an infantry weapon on foot target `t`. `lying`: the gone-to-ground multiplier
 * (tacticsHooks.groundHitMul, 1 = upright); lying flat helps less on bare ground than behind something.
 */
export function footTargetMul(weaponId: string, t: Unit, cover: CoverLevel, lying: number): number {
  if (!SMALL_ARMS_AB.on || t.def.kind === 'vehicle' || INFANTRY_FIRE.open[weaponId] === undefined) return lying;
  // hitProbability has applied COMBAT.targetMovingMul already.
  if (t.moving) return lying * INFANTRY_FIRE.movingTargetMul / COMBAT.targetMovingMul;
  return lying < 1 && cover === 0 ? Math.max(lying, INFANTRY_FIRE.lyingOpenMul) : lying;
}

/** Score taken off target `t` for infantry weapon `weaponId` because it is behind cover (tacticsTarget.targetBias). */
export function coveredPenalty(weaponId: string, t: Unit): number {
  if (t.def.kind === 'vehicle' || INFANTRY_FIRE.open[weaponId] === undefined) return 0;
  return t.fortId !== null ? INFANTRY_FIRE.coveredPenalty : 0;
}
