/**
 * Shell damage to plants (5.0 vegetation, stage 1), render-side only: the explosions the sim
 * already sends (FxEvent 'explosion': position and blast radius) strip and burn trees near the
 * impact and blow those at its centre down to a splintered stump; bushes and ferns are blown away.
 * Visual only: sim trees still block sight and give cover as before (a sim change, not made here).
 * A plant never heals; the ledger lives as long as the renderer (like the building damage ledger).
 */

export const ALIVE = 0;
/** Leaves stripped, bark charred (shell-stripped trunk and limbs). */
export const BURNT = 1;
/** Blown down: a splintered stump (trees), nothing left (bushes, ferns). */
export const BLOWN = 2;

export const DAMAGE = {
  /** Blasts smaller than this (m) do not touch plants (bullets, small AP bursts). */
  minRadius: 2.5,
  /** Within this share of the radius: blown down (most), else burnt. */
  core: 0.45,
  coreBlown: 0.8,
  /** Within this share: burnt with `nearChance`; out to `outer`: burnt with `farChance`. */
  near: 0.9,
  nearChance: 0.65,
  outer: 1.3,
  farChance: 0.18,
} as const;

/** New state of a plant at `dist` m from a blast of `radius` m; `roll` in [0, 1). */
export function treeHit(dist: number, radius: number, roll: number, prev: number): number {
  if (radius < DAMAGE.minRadius) return prev;
  const d = dist / radius;
  let s = ALIVE;
  if (d < DAMAGE.core) s = roll < DAMAGE.coreBlown ? BLOWN : BURNT;
  else if (d < DAMAGE.near) s = roll < DAMAGE.nearChance ? BURNT : ALIVE;
  else if (d < DAMAGE.outer) s = roll < DAMAGE.farChance ? BURNT : ALIVE;
  return Math.max(prev, s);
}
