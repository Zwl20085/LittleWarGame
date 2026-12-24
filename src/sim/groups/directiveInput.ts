import type { Directive } from '../types';
import type { V2 } from '../vec';
import type { OpOption, Stretch } from './forcePlan';

/**
 * 6.0 THE PLAYER'S DIRECTIVE AS AN INPUT OF THE FORCE PLAN (docs/ARCHITECTURE_6.md section 5; AI_DESIGN 1.2).
 *
 * The directive's KIND already rules whether operations are begun (PlanInput.noAttack). Its DIRECTION, the point or
 * the line the player named with it, becomes a preference among what the plan would do anyway; it invents nothing:
 *   offensive, advance   `option`: the offered operation whose way in passes nearest the point (its entry, its axis,
 *                        the second arm of an envelopment too). The plan begins that one first when it begins one.
 *   defend, fortify,     `stretches`: the stretches of the line at the point, or along the drawn line: the plan holds
 *   contract             those best (their full `hold` before the others' risk is taken).
 * A directive the player gave (manual) with a point or a line gives a preference, and so does the HQ's own OFFENSIVE with
 * a point: the objective its doctrine names (doctrineInput.ts).
 * Pure: plain data in, plain data out.
 */
export interface PlanPrefer {
  /** OpOption.id the player's direction points at. */
  option?: number;
  /**
   * 强制执行: the player INSISTS on `option` (a manual directive with a named direction, given forced). The plan begins it
   * although its ratio is under the minimum (never with what the capital's floor needs) and does not give it up as
   * outweighed while the order stands; the ratio is shown as a warning, not a refusal. Read in forcePlan.planForce.
   */
  force?: boolean;
  /** Stretch ids the player's direction names, nearest first. */
  stretches?: number[];
}

const segDist = (p: V2, a: V2, b: V2): number => {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
};
const lineDist = (p: V2, pts: readonly V2[]): number => {
  let best = pts.length > 0 ? Math.hypot(p.x - pts[0].x, p.z - pts[0].z) : Infinity;
  for (let i = 0; i + 1 < pts.length; i++) best = Math.min(best, segDist(p, pts[i], pts[i + 1]));
  return best;
};
const mid = (s: Stretch): V2 => ({ x: (s.area.a.x + s.area.b.x) / 2, z: (s.area.a.z + s.area.b.z) / 2 });
const len = (s: Stretch): number => Math.hypot(s.area.b.x - s.area.a.x, s.area.b.z - s.area.a.z);

export function directivePrefer(d: Directive, options: readonly OpOption[], stretches: readonly Stretch[]): PlanPrefer | undefined {
  if ((!d.manual && d.kind !== 'offensive') || (!d.axis && !d.line)) return undefined;
  if (d.kind === 'offensive' || d.kind === 'advance') {
    if (!d.axis) return undefined;
    let best: OpOption | null = null;
    let near = Infinity;
    for (const o of options) {
      const dist = Math.min(lineDist(d.axis, [o.entry, ...o.axis]), o.axis2 ? lineDist(d.axis, [...(o.entry2 ? [o.entry2] : []), ...o.axis2]) : Infinity);
      if (dist < near || (dist === near && best !== null && o.id < best.id)) { near = dist; best = o; }
    }
    return best ? { option: best.id, ...(d.manual && d.forced ? { force: true } : {}) } : undefined;
  }
  // the stretches the point or the line lies on: within a stretch's own length of its middle; at least the nearest
  const dOf = (s: Stretch): number => (d.line ? segDist(mid(s), d.line.a, d.line.b) : Math.hypot(mid(s).x - d.axis!.x, mid(s).z - d.axis!.z));
  const ranked = stretches.map((s) => ({ s, d: dOf(s) })).sort((p, q) => p.d - q.d || p.s.id - q.s.id);
  const out = ranked.filter((x, i) => i === 0 || x.d <= len(x.s)).map((x) => x.s.id);
  return out.length > 0 ? { stretches: out } : undefined;
}
