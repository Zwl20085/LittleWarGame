import { FOCUS } from '../warFocus';
import { dist, type V2 } from '../vec';
import type { Stretch } from './forcePlan';

/**
 * 6.0 THE LINE OF A SIDE THAT CONTRACTS (directive `contract`: the weaker side of a duel, warFocus.duelTrailer; a doctrine far
 * outmatched; the player). It gives ground up instead of holding everything with too little: its line is drawn in toward the
 * capital, the same shape, until its groups can man it side by side with the reserve kept back. THE LONGEST LINE IT CAN MAN:
 * so nothing is given up that could be held.
 *
 * Chosen once, when the contraction begins, as fixed ground; stretches beyond it are laid on it, those inside stay. So the new
 * cut of the line after the withdrawal draws it in no further. It is chosen again only when even with the reserve in it the
 * line can no longer be manned. Not nearer to the capital than FOCUS.homeHoldM.
 * Pure: plain data in, plain data out (PlanMemory.line).
 */
export type HeldLine = { a: V2; b: V2 }[];

const turn = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const long = (l: readonly { a: V2; b: V2 }[]): number => l.reduce((n, s) => n + dist(s.a, s.b), 0);

/** How far from the capital the line runs in the direction of `p`: where the ray meets it, beside its ends as far as the nearer end. */
export function lineDistance(line: HeldLine, hq: V2, p: V2): number {
  const at = Math.atan2(p.z - hq.z, p.x - hq.x);
  const ux = Math.cos(at);
  const uz = Math.sin(at);
  let hit = Infinity;
  let off = Infinity;
  let end = Infinity;
  for (const s of line) {
    const ex = s.b.x - s.a.x;
    const ez = s.b.z - s.a.z;
    const det = ux * ez - uz * ex;
    if (Math.abs(det) > 1e-6) {
      const wx = s.a.x - hq.x;
      const wz = s.a.z - hq.z;
      const r = (wx * ez - wz * ex) / det;
      const t = (wx * uz - wz * ux) / det;
      if (r > 0 && t >= -1e-6 && t <= 1 + 1e-6) hit = Math.min(hit, r);
    }
    for (const e of [s.a, s.b]) {
      const d = Math.abs(turn(Math.atan2(e.z - hq.z, e.x - hq.x) - at));
      if (d < off - 1e-9) { off = d; end = dist(e, hq); }
    }
  }
  return hit < Infinity ? hit : end;
}
/** Does the line cover `p`? */
export const insideLine = (line: HeldLine, hq: V2, p: V2): boolean => dist(p, hq) <= lineDistance(line, hq, p) + 1;

/** The line to contract to: `width` metres of front the groups can fill, `reserve` of them kept back. `old`: the one in force. */
export function contractLine(stretches: readonly Stretch[], hq: V2, width: number, reserve: number, old?: HeldLine): HeldLine {
  if (old && old.length > 0 && long(old) <= width) return old;
  const now = old && old.length > 0 ? old : stretches.filter((s) => s.id >= 0).map((s) => ({ a: { ...s.area.a }, b: { ...s.area.b } }));
  const can = width * (1 - reserve);
  if (now.length === 0 || long(now) <= can) return now;
  const pull = (p: V2, k: number): V2 => { const d = dist(p, hq); const r = d < 1 ? 1 : Math.max(Math.min(d, FOCUS.homeHoldM), d * k) / d; return { x: hq.x + (p.x - hq.x) * r, z: hq.z + (p.z - hq.z) * r }; };
  const at = (k: number): HeldLine => now.map((s) => ({ a: pull(s.a, k), b: pull(s.b, k) }));
  // (the length grows with k: halved until the metre no longer matters)
  let lo = 0;
  let hi = 1;
  while ((hi - lo) * long(now) > 1) { const k = (lo + hi) / 2; if (long(at(k)) <= can) lo = k; else hi = k; }
  return at(lo);
}

/** The stretches laid on the line: what lies beyond it comes back to it, with its floor by its new length. */
export function layOnLine(stretches: readonly Stretch[], line: HeldLine, hq: V2): Stretch[] {
  const on = (p: V2): V2 => { const d = dist(p, hq); const r = lineDistance(line, hq, p); return d <= r + 1 || !Number.isFinite(r) ? p : { x: hq.x + ((p.x - hq.x) * r) / d, z: hq.z + ((p.z - hq.z) * r) / d }; };
  return stretches.map((s) => {
    if (s.id < 0) return s;
    const a = on(s.area.a);
    const b = on(s.area.b);
    if (a === s.area.a && b === s.area.b) return s;
    const floor = s.floor * Math.min(1, dist(a, b) / Math.max(1, dist(s.area.a, s.area.b)));
    return { ...s, area: { ...s.area, a: { ...a }, b: { ...b } }, floor, hold: Math.max(floor, s.attacked ? s.hold : 0) };
  });
}
