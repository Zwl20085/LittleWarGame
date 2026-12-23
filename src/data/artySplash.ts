import type { Rules, WeaponDef } from './types';

/**
 * 5.1 artillery splash scale (user decision with the movement-speed scale, data/moveScale.ts): targets now
 * leave the beaten zone two to three times as fast, so howitzer and mortar shells burst wider. rules.json
 * `arty_splash_scale` multiplies the blast radius (full-damage core and falloff together, sim/damage.ts
 * blastFalloff) of the ballistic weapons once, where the tables are loaded. Range and rate of fire
 * stay; damage per shell has its own scale below. Against works and buildings a shell keeps its old radius (damage.resolveBlast), and guns keep
 * the wider burst off their own troops (tacticsTarget.ts).
 */
export const ARTY_SPLASH_AB = { on: true };

/**
 * 5.1 artillery damage scale (user decision): rules.json `arty_damage_scale` multiplies the damage of the same
 * ballistic weapons (mortar_shell, howitzer_shell) at load, so every target kind takes it: troops, crews,
 * vehicles, works, buildings and bridges. Direct-fire guns stay.
 */
export const ARTY_DAMAGE_AB = { on: true };

/** The scale in force: 1 when switched off or absent. Throws on a value that is not a positive number. */
export function artySplashOf(rules: Rules): number {
  const k = rules.arty_splash_scale ?? 1;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error('rules.json: arty_splash_scale must be > 0');
  return ARTY_SPLASH_AB.on ? k : 1;
}

/** The damage scale in force: 1 when switched off or absent. Throws on a value that is not a positive number. */
export function artyDamageOf(rules: Rules): number {
  const k = rules.arty_damage_scale ?? 1;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error('rules.json: arty_damage_scale must be > 0');
  return ARTY_DAMAGE_AB.on ? k : 1;
}

/** `weapons` with the blast radius of every ballistic weapon x `scale`. */
export function withSplash(weapons: Map<string, WeaponDef>, scale: number): Map<string, WeaponDef> {
  if (scale === 1) return weapons;
  return new Map([...weapons].map(([id, w]) => [id, w.fireMode === 'ballistic' ? { ...w, blastRadius: w.blastRadius * scale } : w]));
}

/** `weapons` with the damage of every ballistic weapon x `scale`. */
export function withShellDamage(weapons: Map<string, WeaponDef>, scale: number): Map<string, WeaponDef> {
  if (scale === 1) return weapons;
  return new Map([...weapons].map(([id, w]) => [id, w.fireMode === 'ballistic' ? { ...w, damage: w.damage * scale } : w]));
}
