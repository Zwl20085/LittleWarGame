import { leading } from './groups/directiveName';
import { FORCE } from './groups/forcePlan';
import { armies } from './armyWorth';
import type { Faction } from './types';
import type { World } from './world';

/**
 * 5.1 war focus (lead: wars must end, no time / territory rule). Two measured causes of games that never
 * finish (.probe/5.1/endgame/out/on3_s*.jsonl, .probe/5.1/focus):
 *
 * - Duel: from the second elimination on, BOTH survivors were finishers on each other (ENDGAME
 *   duelPopRatio 0.9 lets each side at 0.9-1.1 of the other's population finish). Each massed every
 *   front on the other's capital; the two armies met midway (siege fronts in form / dig with a median
 *   1.4-2.2 km from their target, storm mass 0 for 12 min on seed 7) and neither capital was ever reached.
 *   Now only the duel LEADER finishes (`duelLead`): the side with the larger population, kept until the
 *   other has `duelSwitchRatio` x its population (hysteresis; since 6.0 the trailer goes by the worth of the armies as he knows it, armyWorth.ts; equal numbers: the side that led first; nobody
 *   leading yet: the match's dice decide, 6.0). The trailer CONTRACTS onto a ring `homeHoldM` round its own capital
 *   (`duelTrailer`, groups/doctrineInput.ts), so the
 *   leader's siege forms at the capital, the storm mass counts, and the siege stops the trailer's
 *   roll-outs.
 *
 * - Mutual pairs with 3-4 sides alive: every faction picks one finish target (command.chooseFinishTarget),
 *   and on every seed two factions picked EACH OTHER (s7/s3: f1<->f2, s11: f0<->f1) while a third side
 *   also attacked each of them: the pair's armies met midway as in the duel. The weaker of a mutual pair
 *   now scores the stronger one `pairYieldScoreMul` x worse (`finishScoreMul`), so it turns its offensive
 *   on another enemy when one qualifies; the existing finishKeepS (120 s) is the slow cadence, and a side
 *   already on the stronger one yields only once it has `pairSwitchRatio` x our population (hysteresis).
 */
export const FOCUS = {
  /** Duel trailer: its groups hold on a ring this far from its own capital (m), toward each front. */
  homeHoldM: 600,
} as const;

/**
 * A/B switches (scripts only): duel leader only (off: storm.ENDGAME's duel ratios; on, the leader's capital
 * siege is always forced), trailer home ring, mutual-pair yield, and `forcedGather`: a forced siege whose
 * body is not at the capital yet goes to its assault phase at once WITHOUT a wave, so the front gathers on
 * the assembly line (frontAssembly.assemblyPlan) and goes in as a formed wave (fz1_s7: f0, forced at an
 * army ratio of 4-15, sat 400 s in form / dig 1.4-1.6 km out, mass 0, waiting on stormBodyReady, while the
 * push line crept with the control-map front at ~1 m/s; form / dig do not use the assembly line).
 */
/** `pairYield` and `forcedGather` default off: with everything on, seed 11 fell from 2 eliminations to 1 and the cause was not attributed (.probe/5.1/focus). */
export const FOCUS_AB = { duelLeader: true, duelHome: true, pairYield: false, forcedGather: false };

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
  // a main effort against everything we have. It is over when he no longer could begin one.)
  if (!e) return false;
  const a = armies(world, f);
  return (a.theirs.get(e.id) ?? 0) >= Math.max(1, a.mine) * (leading(f).kind === 'contract' && !f.directive.manual ? FORCE.minRatio : FORCE.ratio);
}

