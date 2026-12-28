// Shared building blocks for the challenge strategies (2.2: one universal directive, no per-front orders).
import type { StrategyCtx } from '../types';
import { armyValue, directive, enemiesByDistance, towards } from '../worldq';

/** Hold near home: `defend` with the place `r` m out toward the nearest enemy as its axis. */
export function holdRing(ctx: StrategyCtx, r: number): void {
  const e = enemiesByDistance(ctx.world, ctx.me)[0];
  directive(ctx, 'defend', e !== undefined ? towards(ctx.world.hqPos(ctx.me), ctx.world.hqPos(e), r) : undefined);
}

/** Weakest (by army value) of the `n` nearest enemies. */
export function weakestNeighbour(ctx: StrategyCtx, n = 2): number | undefined {
  const near = enemiesByDistance(ctx.world, ctx.me).slice(0, n);
  let best: number | undefined;
  let bv = Infinity;
  for (const e of near) {
    const v = armyValue(ctx.world, e);
    if (v < bv) { bv = v; best = e; }
  }
  return best;
}

/** General offensive with `target`'s capital as the axis (the main effort and every front near it go for it). */
export function allOnCapital(ctx: StrategyCtx, target: number): void {
  ctx.markAttack(target);
  directive(ctx, 'offensive', ctx.world.hqPos(target));
}
