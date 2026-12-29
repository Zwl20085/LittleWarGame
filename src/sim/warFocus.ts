import { leading } from './groups/directiveName';
import { FORCE } from './groups/forcePlan';
import { armies } from './armyWorth';
import type { Faction } from './types';
import type { World } from './world';

/**
 * 5.1 war focus (lead: wars must end, no time / territory rule). A measured cause of games that never
 * finish (.probe/5.1/endgame/out/on3_s*.jsonl, .probe/5.1/focus):
 *
 * - Duel: from the second elimination on, BOTH survivors were finishers on each other (ENDGAME
 *   duelPopRatio 0.9 lets each side at 0.9-1.1 of the other's population finish). Each massed every
 *   front on the other's capital; the two armies met midway (siege fronts in form / dig with a median
 *   1.4-2.2 km from their target, storm mass 0 for 12 min on seed 7) and neither capital was ever reached.
 *   Now only the duel LEADER finishes (`duelLead`): the side with the larger population, kept until the
 *   other has `duelSwitchRatio` x its population (hysteresis; since 6.0 the trailer goes by the worth of the armies as he knows it, armyWorth.ts; equal numbers: the side that led first; nobody
 *   leading yet: the match's dice decide, 6.0). The trailer CONTRACTS onto a ring `homeHoldM` round its own capital
 *   (`duelTrailer`, groups/stance.ts), so the
 *   leader's siege forms at the capital, the storm mass counts, and the siege stops the trailer's
 *   roll-outs.
 */
export const FOCUS = {
  /** Duel trailer: its groups hold on a ring this far from its own capital (m), toward each front. */
  homeHoldM: 600,
} as const;

/** Off (labs only): no duel trailer goes home, so that a war in its middle can be studied. */
export const FOCUS_AB = { duelHome: true };

/** The one living hostile faction of `f` in a duel, else null. (Enemies by the set-up: with an ally by pact in the war it is no duel.) */
export function soleEnemy(world: World, f: Faction): Faction | null {
  let e: Faction | null = null;
  for (const g of world.factions) {
    if (!g.alive || g.id === f.id || !world.rivals(f.id, g.id)) continue;
    if (e) return null;
    e = g;
  }
  return e;
}


/** Duel trailer (FOCUS_AB.duelHome): the sole enemy finishes us and we do not finish it. */
export function duelTrailer(world: World, f: Faction): boolean {
  if (!FOCUS_AB.duelHome) return false;
  const e = soleEnemy(world, f);
  // (clearly weaker is the plan's own measure, over the whole of both armies as we know or guess them: he can carry
  // a main effort against everything we have. It is over when he no longer could begin one without massed guns.)
  if (!e) return false;
  const a = armies(world, f);
  return (a.theirs.get(e.id) ?? 0) >= Math.max(1, a.mine) * (leading(f).kind === 'contract' && !f.directive.manual ? FORCE.minRatio : FORCE.ratio);
}

