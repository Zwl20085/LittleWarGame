/**
 * 5.0 effects rewrite: the old CPU particle system (particles.ts, impactFx.ts, artilleryFx.ts,
 * shellTrails.ts, townFires.ts) is replaced by the GPU-driven, recipe-based system in `fx/`.
 * This module only keeps the names other modules import.
 */
export { FxRouter as Effects } from './fx/fxRouter';
export { WIND } from './fx/fxSystem';
export type { TownSite } from './fx/towns';
