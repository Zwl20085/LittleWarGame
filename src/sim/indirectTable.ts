import type { UnitDef } from '../data/types';
import { DISPERSION } from './config';
import { isRailGun } from './railGunTable';
import { TACTICS } from './tacticsTable';
import type { Unit } from './types';

/**
 * WHAT EACH INDIRECT WEAPON DOES, one row each (docs/SALVO_DESIGN.md 4). A new one that is not listed is an error at its first
 * question, not a howitzer.
 */
export interface IndirectRow {
  /** Scatter (m, one sigma): base + perRange x distance. */
  readonly sigma: { readonly base: number; readonly perRange: number };
  /** Lobbed (the high arc first) or thrown flat. */
  readonly high: boolean;
  /** Kept between the aim and own troops, before the scatter and the splash scale (m). */
  readonly safeM: number;
}
const ROWS: Readonly<Record<string, IndirectRow>> = {
  mortar_shell: { sigma: DISPERSION.mortar_shell, high: true, safeM: TACTICS.mortarSafeM },
  howitzer_shell: { sigma: DISPERSION.howitzer_shell, high: false, safeM: TACTICS.howitzerSafeM },
  // Ships and the guns of the ports (naval/navalFire.ts).
  destroyer_gun: { sigma: { base: 6, perRange: 0.03 }, high: false, safeM: 35 },
  battleship_gun: { sigma: { base: 9, perRange: 0.032 }, high: false, safeM: 35 },
  home_gun: { sigma: { base: 7, perRange: 0.02 }, high: false, safeM: 35 },
  coastal_gun: { sigma: { base: 7, perRange: 0.03 }, high: false, safeM: 35 },
  // The railway guns (railGuns.ts).
  rail_light: { sigma: { base: 8, perRange: 0.012 }, high: false, safeM: 45 },
  rail_heavy: { sigma: { base: 10, perRange: 0.011 }, high: false, safeM: 65 },
  rail_super: { sigma: { base: 14, perRange: 0.01 }, high: false, safeM: 115 },
  salvo_rocket: { sigma: DISPERSION.salvo_rocket, high: false, safeM: 15 },
  // (thrown up steeply; its blast reaches 90 m, and next to nothing of it the last fifteen)
  missile: { sigma: { base: 6, perRange: 0.004 }, high: true, safeM: 75 },
  tactical_missile: { sigma: { base: 3, perRange: 0.003 }, high: true, safeM: 46 },
};
export function indirectRow(weapon: string): IndirectRow {
  const r = ROWS[weapon];
  if (!r) throw new Error(`indirectTable: no row for weapon ${weapon}`);
  return r;
}
export const sigmaAt = (weapon: string, range: number): number => { const s = indirectRow(weapon).sigma; return s.base + s.perRange * range; };

/** Who fires indirectly at targets of its own choosing. */
const TUBES: ReadonlySet<string> = new Set(['mortar', 'howitzer']);
export const isTube = (d: UnitDef): boolean => TUBES.has(d.arm);
/** What fires heavy ammunition (heavyAmmo.ts): the rocket launcher, the tactical and the ballistic missile truck. It never picks a target, is loaded only with what heavyAmmo.ts keeps, and fires all it has at once (groups/salvoPlan.ts). */
export type SalvoArm = 'salvo' | 'tactical' | 'missile';
const ARM_OF: Readonly<Record<string, SalvoArm>> = { salvo_launcher: 'salvo', tactical_launcher: 'tactical', missile_launcher: 'missile' };
export const isSalvo = (u: { readonly def: UnitDef }): boolean => u.def.arm in ARM_OF;
/** A truck that raises its missiles, small or large. */
export const isMissile = (u: { readonly def: UnitDef }): boolean => isSalvo(u) && armOf(u) !== 'salvo';
/** The same of what it fires (weapon id). */
export const missileRound = (weapon: string | undefined): boolean => weapon === 'missile' || weapon === 'tactical_missile';
/** Of a launcher (isSalvo). */
export const armOf = (u: { readonly def: UnitDef }): SalvoArm => ARM_OF[u.def.arm];
/** Everything that fires indirectly: worth a counter-battery, a raid; denies no ground. */
export const isArtillery = (u: Unit): boolean => isTube(u.def) || isSalvo(u) || isRailGun(u);
