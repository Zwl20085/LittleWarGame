import { leading } from './groups/directiveName';
import { COMMAND6_AB } from './groups/contracts';
import { FORCE } from './groups/forcePlan';
import type { Faction, Front } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 war focus (lead: wars must end, no time / territory rule). Two measured causes of games that never
 * finish (.probe/5.1/endgame/out/on3_s*.jsonl, .probe/5.1/focus):
 *
 * - Duel: from the second elimination on, BOTH survivors were finishers on each other (storm.ENDGAME
 *   duelPopRatio 0.9 lets each side at 0.9-1.1 of the other's population finish). Each massed every
 *   front on the other's capital; the two armies met midway (siege fronts in form / dig with a median
 *   1.4-2.2 km from their target, storm mass 0 for 12 min on seed 7) and neither capital was ever reached.
 *   Now only the duel LEADER finishes (`duelLead`): the side with the larger population, kept until the
 *   other has `duelSwitchRatio` x its population (hysteresis; equal numbers: the side that led first; nobody
 *   leading yet: the match's dice decide, 6.0). The trailer CONTRACTS onto a ring `homeHoldM` round its own capital
 *   (`duelTrailer`, directive.chooseDirective; frontresponse.anchorOf takes `duelHomePoint`), so the
 *   leader's siege forms at the capital, the storm mass counts, and the siege stops the trailer's
 *   roll-outs (production.capitalBesieged).
 *
 * - Mutual pairs with 3-4 sides alive: every faction picks one finish target (command.chooseFinishTarget),
 *   and on every seed two factions picked EACH OTHER (s7/s3: f1<->f2, s11: f0<->f1) while a third side
 *   also attacked each of them: the pair's armies met midway as in the duel. The weaker of a mutual pair
 *   now scores the stronger one `pairYieldScoreMul` x worse (`finishScoreMul`), so it turns its offensive
 *   on another enemy when one qualifies; the existing finishKeepS (120 s) is the slow cadence, and a side
 *   already on the stronger one yields only once it has `pairSwitchRatio` x our population (hysteresis).
 */
export const FOCUS = {
  /** Duel: a side with at least this x the enemy's population leads when the enemy does not lead yet. */
  duelLeadRatio: 1,
  /** Duel: the trailer takes the lead at this x the leader's population (the leader keeps it down to 1 / this). */
  duelSwitchRatio: 1.15,
  /** Duel trailer: its fronts hold on a ring this far from its own capital (m), toward each front. */
  homeHoldM: 600,
  /** Mutual pair (3+ sides): the weaker side scores the stronger one this x worse as its finish target. */
  pairYieldScoreMul: 4,
  /** Mutual pair: a side already on the stronger one yields only when it has this x our population. */
  pairSwitchRatio: 1.1,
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

/** The one living hostile faction of `f` in a duel, else null. */
export function soleEnemy(world: World, f: Faction): Faction | null {
  let e: Faction | null = null;
  for (const g of world.factions) {
    if (!g.alive || g.id === f.id || !world.isHostile(f.id, g.id)) continue;
    if (e) return null;
    e = g;
  }
  return e;
}

/** Exact tie in a duel: one draw of the match's AI dice (once per match) picks the lower or the higher id. */
const tieCoin = new WeakMap<World, boolean>();
function tieFavours(world: World, f: Faction, e: Faction): boolean {
  let low = tieCoin.get(world);
  if (low === undefined) tieCoin.set(world, (low = world.rngAi.next() < 0.5));
  return low === f.id < e.id;
}

/** Factions holding a duel lead won by `duelLead` (sim-only scratch, like the muster registry). */
const led = new WeakSet<Faction>();

/** `e` is a finisher on `f`. */
const finishing = (e: Faction, f: Faction): boolean => e.command.finisher && e.command.finishTarget === f.id;

/**
 * Duel leadership (storm.assessFinisher, FOCUS_AB.duelLeader): does `f` finish its sole enemy, at
 * population ratio `ratio` (ours / theirs)? A leader keeps the lead down to 1 / duelSwitchRatio unless
 * the enemy also leads and is larger (exact tie: the lower id); a non-leader takes it at duelLeadRatio
 * when the enemy does not lead, at duelSwitchRatio when it does.
 */
export function duelLead(world: World, f: Faction, ratio: number): boolean {
  const e = soleEnemy(world, f);
  if (!e) return false;
  const theyLead = finishing(e, f);
  let lead: boolean;
  // Only a lead won in the duel is kept (fz1_s7: a finisher carried over from the 3-side phase kept
  // "leading" at 0.87-0.93 of the enemy's population and never stormed).
  if (led.has(f) && f.command.finisher && f.command.finishTarget === e.id) {
    lead = ratio >= 1 / FOCUS.duelSwitchRatio && (!theyLead || ratio > 1 || (ratio === 1 && f.id < e.id));
  } else {
    // 6.0: exactly equal numbers and nobody leads yet: the match's dice decide, not the order the HQs think in
    // (the first to think, faction 0, took every equal duel: command lab, mirror-equal scenarios).
    lead = ratio >= FOCUS.duelSwitchRatio || (!theyLead && ratio >= FOCUS.duelLeadRatio && (ratio !== 1 || tieFavours(world, f, e)));
  }
  if (lead) led.add(f);
  else led.delete(f);
  return lead;
}

/** `f` leads its duel (a finisher whose lead was won in the duel). */
export const duelLeader = (world: World, f: Faction): boolean => FOCUS_AB.duelLeader && f.command.finisher && led.has(f) && soleEnemy(world, f) !== null;

/** Duel trailer (FOCUS_AB.duelHome): the sole enemy finishes us and we do not finish it. */
export function duelTrailer(world: World, f: Faction): boolean {
  if (!FOCUS_AB.duelHome || f.command.finisher) return false;
  const e = soleEnemy(world, f);
  // (6.0 command structure: no finisher; clearly weaker is the plan's own measure, over the whole of both sides: he can carry
  // a main effort against everything we have. It is over when he no longer could begin one.)
  if (COMMAND6_AB.on) return !!e && e.popPresent >= Math.max(1, f.popPresent) * (leading(f).kind === 'contract' && !f.directive.manual ? FORCE.minRatio : FORCE.ratio);
  return !!e && finishing(e, f);
}

/** Duel trailer's hold point for front `s` (frontresponse.anchorOf under `contract`): homeHoldM out from the capital toward the front; else null. */
export function duelHomePoint(world: World, f: Faction, s: Front): V2 | null {
  if (!duelTrailer(world, f)) return null;
  const hq = world.hqPos(f.id);
  const d = dist(hq, s.front);
  const k = d > 1 ? FOCUS.homeHoldM / d : 0;
  const p = { x: hq.x + (s.front.x - hq.x) * k, z: hq.z + (s.front.z - hq.z) * k + (d > 1 ? 0 : FOCUS.homeHoldM) };
  return world.nav(false, 35).nearestPassable(p, 120) ?? p;
}

/**
 * Mutual pair (FOCUS_AB.pairYield, 3+ sides alive): `x` is a finisher target candidate of `f` that has
 * picked `f` as its own finish target and is the stronger side (population; exact tie: the lower id
 * keeps). Hysteresis: while `f` is already on `x`, it yields only at pairSwitchRatio.
 */
export function pairYields(world: World, f: Faction, x: Faction): boolean {
  if (!FOCUS_AB.pairYield || x.command.finishTarget !== f.id || soleEnemy(world, f)) return false;
  const need = f.command.finishTarget === x.id ? FOCUS.pairSwitchRatio : 1;
  const theirs = x.popPresent;
  const ours = Math.max(1, f.popPresent);
  return theirs > ours * need || (theirs === ours * need && x.id < f.id);
}

/** Score multiplier of candidate `x` in command.chooseFinishTarget (lower score wins). */
export const finishScoreMul = (world: World, f: Faction, x: Faction): number => (pairYields(world, f, x) ? FOCUS.pairYieldScoreMul : 1);
