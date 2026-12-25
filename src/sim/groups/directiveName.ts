import { autoCommandActive, setDirective } from '../directive';
import type { Directive, DirectiveKind, Faction } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import type { ForcePlan, OpOption, PlanMemory } from './forcePlan';

/**
 * 6.0 WHO LEADS, AND THE NAME OF WHAT IS DONE (docs/CUTOVER_6.md section 8).
 *
 * `leading`: what the force plan and its neighbours READ as the order from above: the directive the player gave while it
 * stands, else the stance of the side's own doctrine (Faction.stance, doctrineInput.thinkDirective).
 * `nameDirective`: while the HQ commands by itself the directive that is SHOWN is written after the plan and says what the
 * plan does. Nothing in the plan reads it back, so there is no second judge and no loop; a player's directive is never written.
 */
export const leading = (f: Faction): Directive => (f.directive.manual ? f.directive : f.stance ?? f.directive);

const goal = (o: OpOption): V2 => (o.kind === 'envelop' && o.pocket ? o.pocket : o.axis[o.axis.length - 1]);

/** What the plan is doing, from its state alone. */
export function planName(stance: DirectiveKind, m: PlanMemory, plan: Pick<ForcePlan, 'main' | 'tasks'>, was?: DirectiveKind): { kind: DirectiveKind; axis: V2 | null } {
  const op = m.op;
  // the go was given: a later step of the same operation (through its entry, sealed, once more together) waits for its own go, the operation goes on
  const gone = !!op && (op.phase === 'sealed' || !!op.through || (op.again ?? 0) > 0 || (plan.main?.first ?? []).some((a) => a.some((g) => plan.tasks.get(g)?.go === true)));
  // (one operation follows on another: the side is on the offensive until it has none; it was "defend" for the second the next one needs for its go)
  if (op && (gone || (was === 'offensive' && !m.out?.homeAlert))) return { kind: 'offensive', axis: goal(op.option) };
  if (m.line) return { kind: 'contract', axis: null };
  if (m.breakIn || (m.inside?.length ?? 0) > 0 || m.out?.homeAlert) return { kind: 'defend', axis: null };
  if (op) return { kind: 'advance', axis: null }; // (still gathering for it)
  // (no operation because none is allowed: the side holds, as its doctrine says it)
  return { kind: stance === 'offensive' ? 'advance' : stance, axis: null };
}

export function nameDirective(world: World, f: Faction, m: PlanMemory, plan: ForcePlan): void {
  const cur = f.directive;
  if (cur.manual || (f.isPlayer && !autoCommandActive(world, f))) return;
  const n = planName(f.stance?.kind ?? 'advance', m, plan, cur.kind);
  if (cur.kind === n.kind && (cur.axis === null ? n.axis === null : n.axis !== null && dist(cur.axis, n.axis) < 1)) return;
  setDirective(world, f, n.kind, n.axis, null, false);
}
