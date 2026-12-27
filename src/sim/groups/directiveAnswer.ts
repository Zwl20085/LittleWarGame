import type { Faction } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import type { ForcePlan, OpOption, PlanInput } from './forcePlan';

/**
 * 6.0 THE HQ ANSWERS THE PLAYER'S DIRECTIVE (docs/CUTOVER_6.md gap 17): what the force plan makes of the direction he named, and
 * when it does not go there, why. The plan decides; this reads its table. The answer is kept on the directive
 * (`Directive.answer`): a directive given again is answered again. A repetition moves no main effort: an operation under way
 * ends only for a reason in itself (forcePlan.ts), and the answer says that it is still going on.
 */
export interface DirectiveAnswer { key: string; params: Record<string, string | number> }

/** The place an option goes for, as the log names places. */
function goal(world: World, o: OpOption): Record<string, string | number> {
  const p: V2 = o.kind === 'envelop' ? o.pocket ?? o.axis[o.axis.length - 1] : o.axis[o.axis.length - 1];
  const at = (q: V2): number => Math.hypot(q.x - p.x, q.z - p.z);
  const f = world.factions.find((e) => at(world.hqPos(e.id)) < 1);
  if (f) return { city: f.id };
  const near = world.objectives.reduce<{ id: string; d: number } | null>((b, x) => (b === null || at(x.pos) < b.d ? { id: x.id, d: at(x.pos) } : b), null);
  return near ? { point: near.id } : {};
}

export function directiveAnswer(world: World, f: Faction, inp: PlanInput, plan: ForcePlan): DirectiveAnswer | null {
  const d = f.directive;
  if (!d.manual || !d.axis || (d.kind !== 'offensive' && d.kind !== 'advance')) return null;
  const named = inp.options.find((o) => o.id === inp.prefer?.option);
  const op = plan.main?.option;
  const why = named ? plan.refused.find((r) => r.startsWith(`#${named.id} `)) : undefined;
  if (op && (!named || op.id === named.id)) return { key: named ? 'log.plan6.goes' : 'log.plan6.busy', params: goal(world, op) };
  // (another one is under way: it is not broken off for a direction. Chosen at this very look instead of the named one: why)
  if (op && !why) return { key: 'log.plan6.busy', params: goal(world, op) };
  if (!named) return { key: 'log.plan6.none', params: {} };
  const total = inp.groups.reduce((n, g) => n + (g.kind === 'infantry' || g.kind === 'armour' ? inp.worth(g) : 0), 0);
  const r = (Math.max(1, named.enemy + (named.enemy2 ?? 0)) / Math.max(1, total)).toFixed(1);
  return { key: why?.includes(' failed with ') ? 'log.plan6.failed' : 'log.plan6.weak', params: { ...goal(world, named), r } };
}

/** The answer, when the directive has none yet or it changes; null: what was said stands. */
export function newAnswer(world: World, f: Faction, inp: PlanInput, plan: ForcePlan): DirectiveAnswer | null {
  const a = directiveAnswer(world, f, inp, plan);
  const old = f.directive.answer;
  // (a refusal stands while the operation chosen in its place runs)
  if (a?.key === 'log.plan6.busy' && (old?.key === 'log.plan6.weak' || old?.key === 'log.plan6.failed')) return null;
  return !a || (old && old.key === a.key && old.params.point === a.params.point && old.params.city === a.params.city) ? null : a;
}

/** After the plan (forcePlanInput.takeForce): it is written on the directive and told. */
export function giveAnswer(world: World, f: Faction, a: DirectiveAnswer): void {
  f.directive = { ...f.directive, answer: a };
  world.note(f.id, a.key, a.params, a.key === 'log.plan6.goes' ? 'info' : 'warn');
}
