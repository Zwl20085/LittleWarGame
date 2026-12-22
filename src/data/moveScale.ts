import type { Rules } from './types';

/**
 * 5.1 movement-speed scale (user direction: every unit moves much faster, the whole game goes quicker).
 * rules.json `move_speed_scale` multiplies units.csv `speed_mps` of every unit type once, where the
 * tables are loaded (loader.buildGameData), so relative speeds stay and every reader of `def.speed`
 * (movement, ETAs, UI) sees the scaled value. The few speeds and march times kept in code tables go
 * through src/sim/moveScale.ts. Weapons, build times and income are not scaled.
 */
export const MOVE_SCALE_AB = { on: true };

/** The scale in force: 1 when switched off or absent. Throws on a value that is not a positive number. */
export function moveScaleOf(rules: Rules): number {
  const k = rules.move_speed_scale ?? 1;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error('rules.json: move_speed_scale must be > 0');
  return MOVE_SCALE_AB.on ? k : 1;
}
