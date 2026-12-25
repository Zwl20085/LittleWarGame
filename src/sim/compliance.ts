import type { Directive, Faction } from './types';
import { type V2 } from './vec';
import type { World } from './world';

/**
 * When a directive of the player is a BINDING ORDER (docs/V30_SPEC.md §6): he re-issues it within
 * `command.insist_window_s`, or sets the HUD's Force toggle (`Directive.forced`). What it means for the operation in
 * the direction he named: groups/directiveName.ts, forcePlan.ts.
 */

/** Same directive content (kind, axis, line within 30 m): a re-issue does not restart the answer. */
export function directiveSig(d: Pick<Directive, 'kind' | 'axis' | 'line'>): string {
  const p = (v: V2 | null | undefined): string => (v ? `${Math.round(v.x / 30)},${Math.round(v.z / 30)}` : '-');
  return `${d.kind}|${p(d.axis)}|${p(d.line?.a)}|${p(d.line?.b)}`;
}

/**
 * The player insists (V30 §6): the same directive again within `insist_window_s` of the last one,
 * or an explicit force flag from the HUD toggle (true / false wins over the re-issue rule).
 */
export function insisted(world: World, f: Faction, next: Pick<Directive, 'kind' | 'axis' | 'line'>, force: boolean | undefined): boolean {
  if (force !== undefined) return force;
  const cur = f.directive;
  if (cur.forced && directiveSig(cur) === directiveSig(next)) return true;
  return cur.manual && cur.kind !== 'advance' && directiveSig(cur) === directiveSig(next) && world.time - cur.issuedAt <= world.data.rules.command.insist_window_s;
}
