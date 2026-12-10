import type { FortKind } from './manifest';

/**
 * Construction, damage and ruin states of an authored structure (5.0), as pure functions of the
 * sim record. Construction keeps the 4.x stages (footing below 15 %, walls rising to 85 %, then
 * the roof), drawn by clipping the finished model at a height in the shader: the footing slab
 * rises from below ground, then the walls to their top, then the roof to the top of everything.
 * The construction site (formwork, rebar) shows while building, the dressing (sandbags, earth
 * cover, yard) once complete.
 */

export const STAGE = { walls: 0.15, roof: 0.85 } as const;
/** Clip height (model m) meaning "not clipped". */
export const CLIP_NONE = 1e4;
/** Below ground: where the footing starts rising from. */
const FOOT_BOTTOM = -0.3;
/** Progress steps the art distinguishes (instances are refilled when a structure crosses one). */
export const ART_STEPS = 96;

/** Clip height for build progress p (0..1) of a kind. */
export function clipHeight(p: number, k: Pick<FortKind, 'slab' | 'wall' | 'top'>): number {
  if (p >= 1) return CLIP_NONE;
  const q = Math.max(0, p);
  if (q < STAGE.walls) return FOOT_BOTTOM + (k.slab - FOOT_BOTTOM) * (q / STAGE.walls);
  if (q < STAGE.roof) return k.slab + (k.wall - k.slab) * ((q - STAGE.walls) / (STAGE.roof - STAGE.walls));
  return k.wall + (k.top - k.wall) * ((q - STAGE.roof) / (1 - STAGE.roof));
}

/** Progress quantised to the art's steps (so a slowly rising wall refills its instance seldom). */
export function artStep(progress: number): number {
  return Math.max(0, Math.min(ART_STEPS, Math.floor(Math.max(0, progress) * ART_STEPS + 1e-9)));
}

/** Damage step: 0 (hp >= 66 %), 1 (>= 33 %), 2 (below); 0 without a max. */
export function damageOf(hp: number, maxHp: number): 0 | 1 | 2 {
  const r = maxHp > 0 ? hp / maxHp : 1;
  return r >= 0.66 ? 0 : r >= 0.33 ? 1 : 2;
}

export type FortMode = 'site' | 'complete' | 'ruin';

export interface FortState {
  readonly mode: FortMode;
  /** Clip height (model m); CLIP_NONE when complete or ruined. */
  readonly clip: number;
  readonly damage: 0 | 1 | 2;
}

/** What to draw for a record: ruin (destroyed, ruined, or gone with its ruin kept), site or complete. */
export function fortState(rec: { readonly progress: number; readonly hp: number; readonly maxHp: number }, ruined: boolean, k: Pick<FortKind, 'slab' | 'wall' | 'top'>): FortState {
  if (ruined) return { mode: 'ruin', clip: CLIP_NONE, damage: 2 };
  const p = artStep(rec.progress) / ART_STEPS;
  const damage = damageOf(rec.hp, rec.maxHp);
  if (p >= 1) return { mode: 'complete', clip: CLIP_NONE, damage };
  return { mode: 'site', clip: clipHeight(p, k), damage };
}
