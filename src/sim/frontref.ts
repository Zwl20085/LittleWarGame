import type { Faction, Front } from './types';

/**
 * Front lookup by stable id (docs/COMMAND_V2.md). Fronts are created, merged and dissolved during
 * a match (theatre.ts), so a front's id is NOT its index in `f.fronts`; every consumer looks fronts
 * up through here. Leaf module (types only) so low-level systems can use it without import cycles.
 */
const indexes = new WeakMap<readonly Front[], Map<number, Front>>();
export const frontById = (f: Faction, id: number): Front | undefined => {
  if (f.fronts[id]?.id === id) return f.fronts[id];
  // 3.0 (unlimited fronts): an id map cached per `f.fronts` array (replaced on every change, never spliced).
  let m = indexes.get(f.fronts);
  if (!m) {
    m = new Map(f.fronts.map((s) => [s.id, s]));
    indexes.set(f.fronts, m);
  }
  return m.get(id);
};

/** The unit's front, or the faction's first front for a stale id (dissolved front, until reassigned). */
export const frontOf = (f: Faction, id: number): Front | undefined => frontById(f, id) ?? f.fronts[0];

/**
 * 6.0 P1 PARTIES (docs/AI_DESIGN.md section 3, "the front is the executor of an attack mission"). The force of an
 * operation's arm (drawnAxis.ts, tasks `manual: false`) is a PARTY: a Front object of its own that is NOT on the
 * faction's roll (`f.fronts`), planned by the same front planner (fronts.planParty) and read by the unit AI in place
 * of the unit's home front. The unit keeps its `frontId` (its home roll: supply, reinforcement, the front it goes back
 * to). The map is rebuilt by drawnAxis from the task board every step (not in the snapshot).
 */
const parties = new WeakMap<object, Front>();
export const partyOf = (u: object): Front | undefined => parties.get(u);
export function setParty(u: object, s: Front | null): void {
  if (s) parties.set(u, s);
  else parties.delete(u);
}
/** The front that plans for unit `u` and whose posture, objective and slots it reads: its party's, else its home front's. */
export const unitFront = (f: Faction, u: { frontId: number }): Front | undefined => parties.get(u) ?? frontOf(f, u.frontId);
/** Is `s` a party (off the roll)? Their ids are negative. */
export const isParty = (s: Front): boolean => s.id < 0;

/**
 * 2.1 binding orders (user: "最高统帅部的指挥命令为强约束"): a manual (player) order other than
 * `auto` binds its front — no detachments (town garrisons, occupations, raids, rear guard) are drawn
 * from it, and the commander's own initiative is limited to the order's intent (COMMAND_V2 §3).
 * The capital's standing garrison and HQ-point squads are exempt (homeguard, user rule 8).
 */
export const boundOrder = (s: Front): boolean => s.order.manual && s.order.kind !== 'auto';

/** 5.1 endgame A/B (scripts and tests): AI fronts attacking a capital get the binding-attack small-unit rules. */
export const ASSAULT_BOUND_AB = { on: true };

/**
 * A front pressing an attack: a binding attack order, or (5.1 endgame) an AI front whose target is an enemy
 * capital. Its riflemen wait for an enemy tank only with no friendly AT gun / tank near (tacticsThreat.avoidTank)
 * and take shelter from shells only after several close bursts, briefly (shelter.ts). Time-by-status for
 * capital-bound infantry, 1200-1500 s: tankAlert 18 % (seed 3) / 8 % (seed 7) at 0.04-0.07 m/s net toward the
 * target, takingCover 6 % / 12 % moving away from it.
 */
export const assaultBound = (s: Front): boolean => (boundOrder(s) && s.order.kind === 'attack')
  || (ASSAULT_BOUND_AB.on && !s.order.manual && s.targetCity !== null && (s.order.kind === 'attack' || s.order.kind === 'auto')
    && s.posture !== 'withdraw' && s.posture !== 'hold' && s.posture !== 'fortify' && s.reason !== 'reason.defendCity' && s.reason !== 'reason.homeDefence');

/** A binding line order (defend / fortify / fall back): every unit holds the ordered line. */
export const boundLine = (s: Front): boolean => boundOrder(s) && s.order.kind !== 'attack';

/**
 * 2.2: may the HQ draw town garrisons from this front? Not from a binding order — except under the
 * Contract directive, whose fronts give up exposed ground and garrison the towns they keep.
 */
export const lendsGarrisons = (f: Faction, s: Front): boolean => !boundOrder(s) || f.directive.kind === 'contract';

/** Is unit `u` (front id `frontId`) on a front with a binding order? */
export const onBoundFront = (f: Faction, frontId: number): boolean => {
  const s = frontById(f, frontId);
  return !!s && boundOrder(s);
};

/**
 * Fronts sent by the AI supreme HQ against an enemy capital emptied by an all-in attack on ours
 * (theatre.counterStrike). Home-defence recall takes them last (homeguard.recall).
 */
export const counterStrikes = new WeakSet<Front>();
