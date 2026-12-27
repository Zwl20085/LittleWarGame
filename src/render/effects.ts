/**
 * 5.0 effects rewrite: the 4.x CPU particle system (five files, deleted) is replaced by the GPU-driven,
 * recipe-based system in `fx/` (the router `fx/fxRouter.ts`, the pools `fx/fxSystem.ts`, town fires `fx/towns.ts`).
 * This module only keeps the names other modules import.
 */
export { FxRouter as Effects } from './fx/fxRouter';
export { WIND } from './fx/fxSystem';
export type { TownSite } from './fx/towns';
