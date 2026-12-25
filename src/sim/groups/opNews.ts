import type { Faction } from '../types';
import type { World } from '../world';
import type { PlanMemory } from './forcePlan';

/**
 * 6.0 THE HQ'S OPERATION, TOLD TO ITS OWN SIDE (in the place of the old fronts' "front opened / merged / declined").
 *
 * One message for each EVENT of the operation the force plan keeps (forcePlan.ts, PlanMemory.op and .ended), read off
 * the plan's own memory and never decided here:
 *   begun           a new commitment (op.since changed)            log.op.begun.single / .envelop   (with the ratio it went with)
 *   entry taken     op.through became true                         log.op.through
 *   pocket closed   an end 'sealed' (the operation goes on, sealed) log.op.sealed
 *   pocket destroyed, reached, limited objective taken             log.op.done.<reason>
 *   given up, with why                                              log.op.end.<reason>
 * Each goes to the side's own log only (world.note with its faction), with the place, so a click looks at it.
 * What was already told is kept beside the world (not in the snapshot: after a load an operation under way is told
 * once more as begun, nothing else).
 */
interface Told { since: number; through: boolean; endedAt: number; at: { x: number; z: number } | null }
const TOLD = new WeakMap<World, Map<number, Told>>();

const DONE = new Set(['reached', 'taken', 'pocket empty']);
const WHY = new Set(['stopped', 'outweighed', 'recalled', 'blocked', 'reinforced', 'directive', 'objective gone', 'line', 'ring broken off']);
const keyOf = (reason: string): string => reason.replace(/ (\w)/g, (_, c: string) => c.toUpperCase());

/** Off: nothing is told (the determinism check runs once without, to show the messages change nothing else). */
export const OP_NEWS = { on: true };

export function opNews(world: World, f: Faction): void {
  if (!OP_NEWS.on) return;
  const m = (f as { forcePlan?: PlanMemory }).forcePlan;
  if (!m) return;
  let by = TOLD.get(world);
  if (!by) TOLD.set(world, (by = new Map()));
  let t = by.get(f.id);
  // (the first look: what ended before is not news)
  if (!t) by.set(f.id, (t = { since: -1, through: false, endedAt: m.ended?.length ? m.ended[m.ended.length - 1].at : -1, at: null }));
  const round = (p: { x: number; z: number }): { x: number; z: number } => ({ x: Math.round(p.x), z: Math.round(p.z) });
  for (const e of m.ended ?? []) {
    if (e.at <= t.endedAt) continue;
    t.endedAt = e.at;
    const at = t.at ?? round(world.hqPos(f.id));
    if (e.reason === 'sealed') world.note(f.id, 'log.op.sealed', at, 'info');
    else if (DONE.has(e.reason)) world.note(f.id, `log.op.done.${keyOf(e.reason)}`, at, 'info');
    else world.note(f.id, WHY.has(e.reason) ? `log.op.end.${keyOf(e.reason)}` : 'log.op.end.other', at, 'warn');
  }
  const op = m.op;
  if (!op) { t.since = -1; t.through = false; return; }
  // (a pocket that has closed is the same operation going on: its new clock begins nothing)
  if (op.phase === 'sealed' && t.since >= 0) t.since = op.since;
  if (op.since !== t.since) {
    t.since = op.since;
    t.through = false;
    const o = op.option;
    t.at = round(o.axis[o.axis.length - 1] ?? o.entry);
    const enemy = o.enemy + (o.kind === 'envelop' ? o.enemy2 ?? 0 : 0);
    const ratio = op.force !== undefined && enemy > 0 ? Math.round((op.force / enemy) * 10) / 10 : -1;
    world.note(f.id, `log.op.begun.${o.kind}${ratio >= 0 ? '' : '.bare'}`, { ...round(o.entry), ...(ratio >= 0 ? { ratio: ratio.toFixed(1) } : {}) }, 'info');
  }
  if (op.through && !t.through) {
    t.through = true;
    world.note(f.id, 'log.op.through', round(op.option.entry), 'info');
  }
}
