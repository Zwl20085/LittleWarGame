/**
 * Rail crossings of rivers as the track sees them (5.0, for the rail bridge art). A crossing is
 * a stretch of one line, by distance along it (s0..s1, the water run padded to the abutments as
 * the bridge layout pads it), so everything follows the line itself, curves included, and only
 * that line is lifted: whether track is drawn there in the crossing's state (intact; broken: none
 * over the span; repairing: back from s0 as far as the repair has got) and the bed height eased
 * up to the deck so the profile has no step or kink at the abutments. Pure functions.
 */

export interface P2 {
  readonly x: number;
  readonly z: number;
}

export interface LineCrossing {
  readonly line: number;
  /** Span along the line (m from its start). */
  readonly s0: number;
  readonly s1: number;
  /** Deck height the track runs at over the span (bed height, m). */
  readonly y: number;
  /** The span's ends (for the bridge art). */
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  /**
   * Ground beyond s0 / s1 (m, every NEAR_STEP_M out to NEAR_M): the banks hold the bed up to
   * their height until it has passed them, so it eases down from the deck without a hump.
   */
  readonly near0?: readonly number[];
  readonly near1?: readonly number[];
}

export type CrossingState = 'intact' | 'broken' | 'repairing';

export interface CrossingStatus {
  readonly state: CrossingState;
  /** Repair progress 0..1 (repairing only). */
  readonly progress: number;
  /**
   * The fallen part as fractions of the crossing (from < to); absent = the whole span (0..1).
   * Broken: no track inside it; repairing: track back into it from `from` over `progress` of it.
   */
  readonly gap?: CrossingGap;
}

export interface CrossingGap {
  readonly from: number;
  readonly to: number;
}

/** Sampling and padding as the bridge layout's (water/bridgeLayout.ts RAIL_BRIDGE): step, abutment pad, shortest run. */
export const CROSSING = { stepM: 2, padM: 5, minRunM: 6, mergeGapM: 10 } as const;
/** Ramp toward the deck: slope (rise per metre) and the length over which it eases in from level. */
export const RAMP_SLOPE = 1 / 15;
export const RAMP_EASE_M = 12;
/** Approach looked at beyond each abutment: the deck is at least as high as the ground there. */
export const NEAR_M = 15;
/** 6.0: 0.5 m (was 1): on the level bank of a wide valley floor the ground between two samples 1 m apart stood 0.03 mm above both, and the bed rose over it. */
export const NEAR_STEP_M = 0.5;
/** Length over which the ballast bed thins to the sleepers' foot as it meets the deck. */
export const TAPER_M = 4;

/** Cumulative distance at each point of a polyline. */
export function cumulative(pts: readonly P2[]): number[] {
  const c = [0];
  for (let k = 1; k < pts.length; k++) c.push(c[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
  return c;
}

/** The point `s` metres along a polyline (clamped to its ends). */
export function pointAt(pts: readonly P2[], cum: readonly number[], s: number): { x: number; z: number } {
  if (s <= 0) return { x: pts[0].x, z: pts[0].z };
  for (let k = 1; k < pts.length; k++) {
    if (cum[k] >= s) {
      const f = (s - cum[k - 1]) / Math.max(1e-9, cum[k] - cum[k - 1]);
      return { x: pts[k - 1].x + (pts[k].x - pts[k - 1].x) * f, z: pts[k - 1].z + (pts[k].z - pts[k - 1].z) * f };
    }
  }
  const e = pts[pts.length - 1];
  return { x: e.x, z: e.z };
}

/**
 * Crossings of one line: samples every 2 m along it, runs where `water` reports a crossing
 * (`deck` = the deck height wanted there, NaN = dry), runs less than 10 m apart joined, runs
 * shorter than 6 m dropped, each padded 5 m to its abutments; the deck is raised to the banks'
 * height at the abutments when they stand higher than the water + 1.2 m.
 */
export function lineCrossings(line: number, pts: readonly P2[], deck: (x: number, z: number) => number, ground: (x: number, z: number) => number = () => -Infinity): LineCrossing[] {
  if (pts.length < 2) return [];
  const cum = cumulative(pts);
  const len = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(len / CROSSING.stepM));
  const runs: { a: number; b: number; y: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const s = (len * i) / n;
    const p = pointAt(pts, cum, s);
    const y = deck(p.x, p.z);
    if (Number.isNaN(y)) continue;
    const last = runs[runs.length - 1];
    if (last && s - last.b <= CROSSING.mergeGapM) {
      last.b = s;
      last.y = Math.max(last.y, y);
    } else runs.push({ a: s, b: s, y });
  }
  return runs
    .filter((r) => r.b - r.a >= CROSSING.minRunM)
    .map((r) => {
      const s0 = Math.max(0, r.a - CROSSING.padM);
      const s1 = Math.min(len, r.b + CROSSING.padM);
      const p0 = pointAt(pts, cum, s0);
      const p1 = pointAt(pts, cum, s1);
      const near0 = approach(pts, cum, s0, -1, ground);
      const near1 = approach(pts, cum, s1, 1, ground);
      // The deck stands at least as high as the banks within NEAR_M of the abutments (no hump
      // before the deck, no step down onto it).
      const y = Math.max(r.y, ...near0, ...near1);
      return { line, s0, s1, y, x0: p0.x, z0: p0.z, x1: p1.x, z1: p1.z, near0, near1 };
    });
}

/** Ground every NEAR_STEP_M out to NEAR_M beyond `s` (direction `dir`). */
function approach(pts: readonly P2[], cum: readonly number[], s: number, dir: number, ground: (x: number, z: number) => number): number[] {
  const n = Math.round(NEAR_M / NEAR_STEP_M);
  const g: number[] = [];
  for (let k = 0; k <= n; k++) {
    const p = pointAt(pts, cum, s + dir * k * NEAR_STEP_M);
    g.push(ground(p.x, p.z));
  }
  return g;
}

/**
 * Floor `d` metres out on an approach: the deck and every bank sample within NEAR_M hold the bed
 * up to their height until it is passed, then let it down along the ramp. Each is non-increasing
 * outward, so their maximum is too: the bed eases down without a hump or a step.
 */
function approachFloor(deckY: number, near: readonly number[] | undefined, d: number): number {
  let y = deckY - rampDrop(d);
  if (!near) return y;
  for (let j = 0; j < near.length; j++) {
    const at = j * NEAR_STEP_M;
    const v = at >= d ? near[j] : near[j] - rampDrop(d - at);
    if (v > y) y = v;
  }
  return Math.min(deckY, y);
}

/** Index (into `cs`) of the crossing of `line` that covers distance `s`, or -1. */
export function crossingAt(cs: readonly LineCrossing[], line: number, s: number): number {
  for (let i = 0; i < cs.length; i++) if (cs[i].line === line && s >= cs[i].s0 && s <= cs[i].s1) return i;
  return -1;
}

/** Sleepers and rails are drawn at distance `s` of `line` in the crossings' states (off every span, and outside a span's gap: always). */
export function trackDrawn(cs: readonly LineCrossing[], status: readonly (CrossingStatus | undefined)[], line: number, s: number): boolean {
  const i = crossingAt(cs, line, s);
  if (i < 0) return true;
  const st = status[i];
  if (!st || st.state === 'intact') return true;
  const c = cs[i];
  const f = (s - c.s0) / Math.max(1e-9, c.s1 - c.s0);
  const from = st.gap?.from ?? 0;
  const to = st.gap?.to ?? 1;
  if (f < from || f > to) return true;
  if (st.state === 'broken') return false;
  return f <= from + st.progress * (to - from);
}

/** How far below the deck the ramp is `d` metres off the span: level at first, easing into the slope. */
export function rampDrop(d: number): number {
  if (d <= 0) return 0;
  if (d < RAMP_EASE_M) return (RAMP_SLOPE * d * d) / (2 * RAMP_EASE_M);
  return RAMP_SLOPE * (d - RAMP_EASE_M / 2);
}

/** Bed height at distance `s` of `line`: the deck on a span, a ramp down to `base` (the ground) on either side. */
export function bedHeightAlong(cs: readonly LineCrossing[], line: number, s: number, base: number): number {
  let y = base;
  for (const c of cs) {
    if (c.line !== line) continue;
    if (s >= c.s0 && s <= c.s1) return c.y;
    const before = s < c.s0;
    const d = before ? c.s0 - s : s - c.s1;
    const r = approachFloor(c.y, before ? c.near0 : c.near1, d);
    if (r > y) y = r;
  }
  return y;
}

/** Ballast bed thickness share at `s` of `line`: 0 at a span's ends (the sleepers' foot), 1 from TAPER_M out. */
export function bedTaper(cs: readonly LineCrossing[], line: number, s: number, taperM: number = TAPER_M): number {
  let t = 1;
  for (const c of cs) {
    if (c.line !== line) continue;
    const d = s < c.s0 ? c.s0 - s : s > c.s1 ? s - c.s1 : 0;
    const u = Math.min(1, d / taperM);
    t = Math.min(t, u * u * (3 - 2 * u));
  }
  return t;
}

/**
 * Bed height at a point near the rails (the cars, which do not know their line): the point is
 * projected onto the line of each crossing within reach and lifted as that line is. Off every
 * crossing's line (more than `nearM` from it) the base height is kept.
 */
export function bedHeightNear(cs: readonly LineCrossing[], lines: readonly (readonly P2[])[], cums: readonly (readonly number[])[], x: number, z: number, base: number, nearM = 4): number {
  let y = base;
  for (const c of cs) {
    const pts = lines[c.line];
    const cum = cums[c.line];
    if (!pts || !cum) continue;
    const reach = Math.max(NEAR_M, (c.y - base) / RAMP_SLOPE + RAMP_EASE_M);
    if (reach <= 0) continue;
    let best = Infinity;
    let bestS = 0;
    for (let k = 1; k < pts.length; k++) {
      if (cum[k] < c.s0 - reach || cum[k - 1] > c.s1 + reach) continue;
      const a = pts[k - 1];
      const b = pts[k];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const L2 = dx * dx + dz * dz;
      const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)) : 0;
      const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
      if (d < best) {
        best = d;
        bestS = cum[k - 1] + (cum[k] - cum[k - 1]) * t;
      }
    }
    if (best > nearM) continue;
    const h = bedHeightAlong([c], c.line, bestS, base);
    if (h > y) y = h;
  }
  return y;
}
