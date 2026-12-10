/**
 * Plan shape of the drawn rail lines (5.0 stage 3). The sim's lines are chains of short arcs that
 * meet at kinks of 20-40 degrees (an S-wiggle where two meet in opposite senses), and a bridge
 * deck is straight. smoothLine() resamples a line and smooths it with a Gaussian along its length
 * (ends pinned, every point moved at most `maxShiftM` so the cars still snap to it), and
 * straightenSpans() lays each crossing's span on its chord with a smoothstep blend either side,
 * so the plan is tangent-continuous into and over the deck. Pure functions.
 */
import { cumulative, pointAt, type P2 } from './crossings';

export const LINE_SHAPE = { stepM: 3, sigmaM: 9, maxShiftM: 3, blendM: 40, maxBendM: 4 } as const;

/** Points every `stepM` along the line (first and last kept). */
export function resample(pts: readonly P2[], stepM: number = LINE_SHAPE.stepM): P2[] {
  if (pts.length < 2) return pts.map((p) => ({ x: p.x, z: p.z }));
  const cum = cumulative(pts);
  const len = cum[cum.length - 1];
  const n = Math.max(1, Math.round(len / stepM));
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) out.push(pointAt(pts, cum, (len * i) / n));
  return out;
}

/** Gaussian-smoothed copy of a line, resampled; ends pinned, each point moved at most maxShiftM. */
export function smoothLine(pts: readonly P2[], o: Partial<typeof LINE_SHAPE> = {}): P2[] {
  const step = o.stepM ?? LINE_SHAPE.stepM;
  const sigma = o.sigmaM ?? LINE_SHAPE.sigmaM;
  const maxShift = o.maxShiftM ?? LINE_SHAPE.maxShiftM;
  const p = resample(pts, step);
  if (p.length < 3) return p;
  const reach = Math.ceil((3 * sigma) / step);
  const w: number[] = [];
  for (let k = 0; k <= reach; k++) w.push(Math.exp(-0.5 * ((k * step) / sigma) ** 2));
  return p.map((q, i) => {
    // Symmetric window shrunk toward the ends: no drift, and the ends stay where they are.
    const r = Math.min(reach, i, p.length - 1 - i);
    let sx = q.x * w[0];
    let sz = q.z * w[0];
    let sw = w[0];
    for (let k = 1; k <= r; k++) {
      sx += (p[i - k].x + p[i + k].x) * w[k];
      sz += (p[i - k].z + p[i + k].z) * w[k];
      sw += 2 * w[k];
    }
    let dx = sx / sw - q.x;
    let dz = sz / sw - q.z;
    const d = Math.hypot(dx, dz);
    if (d > maxShift) {
      dx *= maxShift / d;
      dz *= maxShift / d;
    }
    return { x: q.x + dx, z: q.z + dz };
  });
}

/** Smoothstep 0..1 (zero slope at both ends: the offset it weights joins tangentially). */
function smoothstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

export interface SpanAlong {
  readonly s0: number;
  readonly s1: number;
}

/**
 * Each span laid on the chord between its ends, the offset to the chord's line faded out over
 * `blendM` either side with a smoothstep (tangent-continuous). A span whose line bends more than
 * `maxBendM` off its chord (a bridge on a curve) is left as it is.
 */
export function straightenSpans(pts: readonly P2[], spans: readonly SpanAlong[], o: Partial<typeof LINE_SHAPE> = {}): P2[] {
  const blend = o.blendM ?? LINE_SHAPE.blendM;
  const maxBend = o.maxBendM ?? LINE_SHAPE.maxBendM;
  if (pts.length < 2 || !spans.length) return pts.map((p) => ({ x: p.x, z: p.z }));
  const cum = cumulative(pts);
  const out = pts.map((p) => ({ x: p.x, z: p.z }));
  for (const sp of spans) {
    const a = pointAt(pts, cum, sp.s0);
    const b = pointAt(pts, cum, sp.s1);
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 1e-6) continue;
    const ux = (b.x - a.x) / L;
    const uz = (b.z - a.z) / L;
    const off = (p: P2): number => (p.x - a.x) * -uz + (p.z - a.z) * ux;
    let bend = 0;
    for (let k = 0; k < pts.length; k++) if (cum[k] > sp.s0 && cum[k] < sp.s1) bend = Math.max(bend, Math.abs(off(pts[k])));
    if (bend > maxBend) continue;
    for (let k = 0; k < out.length; k++) {
      const s = cum[k];
      const d = s < sp.s0 ? sp.s0 - s : s > sp.s1 ? s - sp.s1 : 0;
      if (d >= blend) continue;
      const wgt = 1 - smoothstep(d / blend);
      const e = off(out[k]) * wgt;
      out[k] = { x: out[k].x + uz * e, z: out[k].z - ux * e };
    }
  }
  return out;
}
