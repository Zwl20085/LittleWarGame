/**
 * How long the dead stay (5.0 Phase 4): corpses for the whole battle, until the 4000 cap (and the
 * per-area cap) pushes the oldest out; they keep the level their distance gives them (with the
 * corpses' one-level bias). Stage 12: no more "retire to the coarsest level after 180 s": with the
 * bias, retiring only ever changed bodies at close range, where it drew the 222-triangle level as
 * pointed-legged mannequins (fx burn-close still, 2026-12-09); wrecks the whole battle (600 at most, the
 * oldest sinking away past that). `?unitlife=short` restores the 4.x lives (corpses 25 s, wrecks
 * 75 s) so the cost of the longer lives can be measured on its own.
 */
export interface DeadLives {
  readonly corpseS: number;
  /** Age from which corpses are drawn at the coarsest level only (undefined: never). */
  readonly retireS?: number;
  readonly wreckS: number;
  readonly wreckCap: number;
}

export const LONG_LIVES: DeadLives = { corpseS: Infinity, wreckS: Infinity, wreckCap: 600 };
export const SHORT_LIVES: DeadLives = { corpseS: 25, wreckS: 75, wreckCap: 600 };

export function deadLives(search: string): DeadLives {
  return new URLSearchParams(search).get('unitlife') === 'short' ? SHORT_LIVES : LONG_LIVES;
}
