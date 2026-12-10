import type { V2 } from '../../sim/vec';
import type { InkBuffer, StrokeStyle } from './inkBuffer';

/**
 * Stroke shapes built on InkBuffer: polylines along the ground and small marks (arrowheads,
 * ticks, blocks) whose size is given in screen pixels at a world anchor. Sections are streamed
 * straight into the buffer (no per-point objects).
 */

/** Cumulative distance (m) along a polyline. */
export function cumulative(pts: readonly V2[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return out;
}

/** Unit tangent at point `i` (central difference; ends one-sided). */
export function tangentAt(pts: readonly V2[], i: number): V2 {
  const a = pts[Math.max(0, i - 1)];
  const c = pts[Math.min(pts.length - 1, i + 1)];
  const dx = c.x - a.x;
  const dz = c.z - a.z;
  const l = Math.hypot(dx, dz);
  return l > 1e-9 ? { x: dx / l, z: dz / l } : { x: 1, z: 0 };
}

/** Evenly spaced points from a to b, about `step` m apart (both ends included). */
export function sampleSegment(a: V2, b: V2, step: number): V2[] {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / Math.max(0.5, step)));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n }));
}

export interface LineOpts {
  /** Core half-width (px) at every point, or per point. */
  readonly half: number | readonly number[];
  /** Centre shift (px) to the world-left of the direction of travel. */
  readonly shift?: number;
}

function length(pts: readonly V2[]): number {
  let t = 0;
  for (let i = 1; i < pts.length; i++) t += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return t;
}

/** A stroke along `pts` (metres, ground plane). */
export function polyline(b: InkBuffer, pts: readonly V2[], o: LineOpts, st: StrokeStyle): void {
  if (pts.length < 2) return;
  const total = length(pts);
  const shift = o.shift ?? 0;
  b.style(st);
  b.begin();
  let u = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) u += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    const a = pts[Math.max(0, i - 1)];
    const c = pts[Math.min(pts.length - 1, i + 1)];
    let dx = c.x - a.x;
    let dz = c.z - a.z;
    const l = Math.hypot(dx, dz);
    if (l > 1e-9) { dx /= l; dz /= l; } else { dx = 1; dz = 0; }
    b.section(pts[i].x, pts[i].z, dx, dz, 0, shift, typeof o.half === 'number' ? o.half : o.half[i], u, total);
  }
}

/**
 * A mark at world point `p`: cross-sections at `profile` = [along px, half px] pairs, along the
 * world direction `dir`, optionally shifted `shift` px to its left. Never tapered or dashed.
 */
export function mark(b: InkBuffer, p: V2, dir: V2, profile: readonly (readonly [number, number])[], st: StrokeStyle, shift = 0): void {
  b.style(st, true);
  b.begin();
  for (const [along, half] of profile) b.section(p.x, p.z, dir.x, dir.z, along, shift, half, 0, 0);
}

/** Barbed arrowhead with its tip at `tip`, pointing along `dir`: `len` px long, `half` px wide. */
export function arrowhead(b: InkBuffer, tip: V2, dir: V2, len: number, half: number, st: StrokeStyle): void {
  mark(b, tip, dir, [[-len, half * 0.82], [-len * 0.86, half], [-len * 0.5, half * 0.55], [0, 0.35]], st);
}

/** Straight tick from `p` along `dir`: from `from` to `to` px, `half` px wide. */
export function tick(b: InkBuffer, p: V2, dir: V2, from: number, to: number, half: number, st: StrokeStyle): void {
  b.style(st, true);
  b.begin();
  b.section(p.x, p.z, dir.x, dir.z, from, 0, half, 0, 0);
  b.section(p.x, p.z, dir.x, dir.z, to, 0, half, 0, 0);
}
