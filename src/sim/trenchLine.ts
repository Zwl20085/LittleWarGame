import { FIELDWORKS_TABLE } from './fieldworksTable';
import type { V2 } from './vec';

/**
 * 5.1 trench line tracing. A defended line a–b becomes one or more continuous runs of short
 * straight bays (each bay later one trench `Fort`): the trace moves forward or back of the ordered
 * line (within `shiftM`) to where the ground ahead does not hide the approach, keeps smooth, breaks
 * where it would touch a road, rail, water, a wood or a building footprint (the probe's mask already
 * holds the clearances), ties a flank into a nearby wood / village / river when one is within reach,
 * and is cut into bays with traverses (alternate bays offset either side of the trace). Pure and
 * deterministic: same probe and inputs, same runs.
 */

/** Mask classes the probe returns. `anchor` cells block the trench but are good flanks to tie into. */
export const CELL = { free: 0, hard: 1, anchor: 2 } as const;

export interface LineProbe {
  cell(x: number, z: number): number;
  height(x: number, z: number): number;
}

export type TraceSpec = typeof FIELDWORKS_TABLE.trace;

interface Frame {
  readonly ux: number;
  readonly uz: number;
  /** Unit normal toward the enemy. */
  readonly nx: number;
  readonly nz: number;
}

function frameOf(a: V2, b: V2, facing: number): Frame {
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const ux = (b.x - a.x) / l;
  const uz = (b.z - a.z) / l;
  const s = -uz * Math.cos(facing) + ux * Math.sin(facing) >= 0 ? 1 : -1;
  return { ux, uz, nx: -uz * s, nz: ux * s };
}

/** Candidate offsets from the ordered line, nearest first, rearward before forward at equal distance. */
function offsets(spec: TraceSpec): number[] {
  const out = [0];
  for (let o = spec.shiftStepM; o <= spec.shiftM + 1e-9; o += spec.shiftStepM) out.push(-o, o);
  return out;
}

const free = (p: LineProbe, x: number, z: number): boolean => p.cell(x, z) === CELL.free;

/** Every metre between a and b is free. */
export function segmentFree(probe: LineProbe, a: V2, b: V2): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z)));
  for (let k = 0; k <= n; k++) if (!free(probe, a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n)) return false;
  return true;
}

/** How much the ground ahead (toward the enemy) rises above p, beyond what is harmless. */
function hiddenRise(probe: LineProbe, f: Frame, x: number, z: number, spec: TraceSpec): number {
  const h = probe.height(x, z);
  let rise = 0;
  for (const k of [0.5, 1]) rise = Math.max(rise, probe.height(x + f.nx * spec.lookM * k, z + f.nz * spec.lookM * k) - h);
  return Math.max(0, rise - spec.riseFreeM);
}

/** One sited point per sample along a–b (null where no offset is free). */
function siteSamples(probe: LineProbe, a: V2, b: V2, f: Frame, spec: TraceSpec): (V2 | null)[] {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.round(len / spec.sampleM));
  const offs = offsets(spec);
  const out: (V2 | null)[] = [];
  let prev: number | null = null;
  for (let i = 0; i <= n; i++) {
    const bx = a.x + f.ux * ((len * i) / n);
    const bz = a.z + f.uz * ((len * i) / n);
    let best: number | null = null;
    let bestScore = Infinity;
    for (const o of offs) {
      const x = bx + f.nx * o;
      const z = bz + f.nz * o;
      if (!free(probe, x, z)) continue;
      const score = Math.abs(o) * spec.wShift + (prev === null ? 0 : Math.abs(o - prev) * spec.wBend) + hiddenRise(probe, f, x, z, spec) * spec.wRise;
      if (score < bestScore - 1e-9) {
        bestScore = score;
        best = o;
      }
    }
    prev = best;
    out.push(best === null ? null : { x: bx + f.nx * best, z: bz + f.nz * best });
  }
  return out;
}

/** Contiguous sampled points, split where a point is missing or the way between two is not free. */
function splitRuns(probe: LineProbe, pts: readonly (V2 | null)[]): V2[][] {
  const runs: V2[][] = [];
  let cur: V2[] = [];
  for (const p of pts) {
    if (p && cur.length > 0 && segmentFree(probe, cur[cur.length - 1], p)) {
      cur.push(p);
      continue;
    }
    if (cur.length > 0) runs.push(cur);
    cur = p ? [p] : [];
  }
  if (cur.length > 0) runs.push(cur);
  return runs;
}

/** Walk out from `end` along (dx, dz): the last free point before an anchor within reach, or null. */
function anchorFrom(probe: LineProbe, end: V2, dx: number, dz: number, spec: TraceSpec): V2 | null {
  let last: V2 | null = null;
  for (let d = 1; d <= spec.anchorReachM; d += 1) {
    const x = end.x + dx * d;
    const z = end.z + dz * d;
    const c = probe.cell(x, z);
    if (c === CELL.anchor) return last;
    if (c !== CELL.free) return null;
    last = { x, z };
  }
  return null;
}

/** Tie each run's ends into an anchor within reach (wood edge, village, river, building). */
function anchorRuns(probe: LineProbe, runs: V2[][], f: Frame, spec: TraceSpec): V2[][] {
  return runs.map((r) => {
    const s = anchorFrom(probe, r[0], -f.ux, -f.uz, spec);
    const e = anchorFrom(probe, r[r.length - 1], f.ux, f.uz, spec);
    return [...(s ? [s] : []), ...r, ...(e ? [e] : [])];
  });
}

const runLength = (r: readonly V2[]): number => r.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - r[i].x, p.z - r[i].z), 0);

/** Point at arc length `d` along polyline r. */
function pointAt(r: readonly V2[], d: number): V2 {
  let left = d;
  for (let i = 1; i < r.length; i++) {
    const l = Math.hypot(r[i].x - r[i - 1].x, r[i].z - r[i - 1].z);
    if (left <= l || i === r.length - 1) {
      const t = l > 0 ? Math.min(1, left / l) : 0;
      return { x: r[i - 1].x + (r[i].x - r[i - 1].x) * t, z: r[i - 1].z + (r[i].z - r[i - 1].z) * t };
    }
    left -= l;
  }
  return r[r.length - 1];
}

/** Cut a run into bays of about `bayM` with traverses; bays that would touch a blocked cell split it. */
function bays(probe: LineProbe, r: readonly V2[], f: Frame, spec: TraceSpec, bayM: number): V2[][] {
  const len = runLength(r);
  const n = Math.max(1, Math.round(len / bayM));
  const verts: V2[] = [];
  for (let k = 0; k <= n; k++) {
    const p = pointAt(r, (len * k) / n);
    const side = k === 0 || k === n ? 0 : k % 2 ? 1 : -1;
    const q = { x: p.x + f.nx * spec.traverseM * side, z: p.z + f.nz * spec.traverseM * side };
    verts.push(free(probe, q.x, q.z) ? q : p);
  }
  return splitRuns(probe, verts).filter((x) => x.length >= 2);
}

/**
 * Trace a trench line along a–b facing `facing` (toward the enemy). Returns runs of bay vertices:
 * every consecutive pair in a run is one straight bay.
 */
export function traceTrenchLine(probe: LineProbe, a: V2, b: V2, facing: number, spec: TraceSpec = FIELDWORKS_TABLE.trace, bayM: number = FIELDWORKS_TABLE.bayM): V2[][] {
  if (Math.hypot(b.x - a.x, b.z - a.z) < 1) return [];
  const f = frameOf(a, b, facing);
  const runs = anchorRuns(probe, splitRuns(probe, siteSamples(probe, a, b, f, spec)), f, spec);
  return runs.filter((r) => runLength(r) >= spec.minRunM).flatMap((r) => bays(probe, r, f, spec, bayM)).filter((r) => runLength(r) >= spec.minRunM * 0.5);
}
