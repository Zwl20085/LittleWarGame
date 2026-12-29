import type { V2 } from './vec';
import { dist } from './vec';
import { Ground, type Terrain } from './terrain';

/**
 * THE GROUND OF AN AIRFIELD: a level oblong with a runway, a taxiway beside it and a row of stands beside that: along one long side at a town, in the middle with a taxiway and a row on either side at a capital. The capital's is chosen and levelled while the map is
 * made (mapgen.ts, terrain.ts), a town's is found on the ground as it is (settlements.initPlaces). Pure geometry; the field itself is a building (econ.ts), what goes on there airfields.ts.
 */
export interface Strip {
  /** The middle of the oblong, and the way of the runway (rad). */
  readonly x: number;
  readonly z: number;
  readonly heading: number;
}

export const STRIP = {
  /** Half the length; half the width of the oblong at a capital and at a town (m). */
  halfL: 85,
  capitalW: 34,
  townW: 23,
  /** A town's runway lies so far inside its long side (its middle); the taxiway and the stands so far from the runway (middles); the stands of a row so far apart; one row behind another so far. */
  runwayIn: 9,
  runwayHalfW: 8,
  taxiM: 14.8,
  rowM: 28.5,
  standM: 20,
  behindM: 19,
  perRow: 8,
  /** Wings are drawn so wide at most on the ground (m): one that rolls passes those on the runway and those that stand. */
  spanM: 15,
  /** The site: seen from the place so far out at most (the last figure of a capital's: where nearer there is no room, and on rougher ground), at steps of `outStepM`; the ground of a town's may rise so much along it (share), lie so far off its line (m) and be so steep (deg). */
  capitalOut: [35, 420, 900],
  townOut: [40, 360],
  outStepM: 25,
  grade: 0.06,
  offM: 4.5,
  slopeDeg: 10,
  /** It keeps so far from roads and rails (m beside the oblong). */
  wayM: 7,
} as const;

/** How far `p` is along the runway's way from the middle of the oblong, and beside it. */
export const onStrip = (s: Strip, p: V2): { a: number; b: number } => {
  const c = Math.cos(s.heading);
  const q = Math.sin(s.heading);
  return { a: (p.x - s.x) * c + (p.z - s.z) * q, b: -(p.x - s.x) * q + (p.z - s.z) * c };
};
export const atStrip = (s: Strip, a: number, b: number): V2 => ({ x: s.x + Math.cos(s.heading) * a - Math.sin(s.heading) * b, z: s.z + Math.sin(s.heading) * a + Math.cos(s.heading) * b });

/** Middles of discs that cover it, for those who keep clear of points. */
export const stripDiscs = (s: Strip): V2[] => [-70, -35, 0, 35, 70].map((a) => atStrip(s, a, 0));

/** How far `p` lies outside the oblong (0: on it). */
export function offStrip(s: Strip, halfW: number, p: V2): number {
  const { a, b } = onStrip(s, p);
  return Math.hypot(Math.max(0, Math.abs(a) - STRIP.halfL), Math.max(0, Math.abs(b) - halfW));
}

/** May the oblong lie there, and what speaks against it (the least is taken; Infinity: it may not)? */
export type StripJudge = (s: Strip) => number;

/** The best site round `c` between `r0` and `r1` metres from it (null: none). */
export function findStrip(c: V2, r0: number, r1: number, judge: StripJudge): Strip | null {
  let best: Strip | null = null;
  let bw = Infinity;
  for (let r = r0; r <= r1; r += STRIP.outStepM) {
    // (what lies farther out is never better by more than the way there)
    if (best && r > bw) break;
    const n = Math.max(16, Math.round((2 * Math.PI * r) / 45));
    for (let k = 0; k < n; k++) {
      const a = (k * 2 * Math.PI) / n;
      for (let h = 0; h < 8; h++) {
        const s: Strip = { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r, heading: (h * Math.PI) / 8 };
        const w = r + judge(s);
        if (w < bw) { bw = w; best = s; }
      }
    }
  }
  return best;
}

/** The points of the oblong and `m` metres round it, `step` apart; false as soon as one is refused. */
export function overStrip(s: Strip, halfW: number, m: number, step: number, ok: (p: V2, a: number, b: number) => boolean): boolean {
  const L = STRIP.halfL + m;
  const B = halfW + m;
  const na = Math.ceil((2 * L) / step);
  const nb = Math.ceil((2 * B) / step);
  for (let i = 0; i <= na; i++) for (let j = 0; j <= nb; j++) {
    const a = -L + (2 * L * i) / na;
    const b = -B + (2 * B * j) / nb;
    if (!ok(atStrip(s, a, b), a, b)) return false;
  }
  return true;
}

/** Does a way (road, railway) come onto the oblong or `m` metres near it? `segs`: the pieces that may (ax, az, bx, bz). */
export function crossed(s: Strip, halfW: number, m: number, segs: readonly (readonly [V2, V2])[]): boolean {
  for (const [p, q] of segs) {
    const a = onStrip(s, p);
    const b = onStrip(s, q);
    // the piece against the box, side after side
    let t0 = 0;
    let t1 = 1;
    let out = false;
    for (const [u, v, h] of [[a.a, b.a, STRIP.halfL + m], [a.b, b.b, halfW + m]] as const) {
      const d = v - u;
      if (Math.abs(d) < 1e-9) { if (Math.abs(u) > h) out = true; continue; }
      const x = (-h - u) / d;
      const y = (h - u) / d;
      t0 = Math.max(t0, Math.min(x, y));
      t1 = Math.min(t1, Math.max(x, y));
    }
    if (!out && t0 <= t1) return true;
  }
  return false;
}

/** The pieces of `lines` that come within `r` of `c`. */
export function waysNear(c: V2, r: number, lines: readonly (readonly V2[])[]): (readonly [V2, V2])[] {
  const out: (readonly [V2, V2])[] = [];
  for (const l of lines) for (let k = 0; k + 1 < l.length; k++) {
    const m = { x: (l[k].x + l[k + 1].x) / 2, z: (l[k].z + l[k + 1].z) / 2 };
    if (dist(m, c) <= r + dist(l[k], l[k + 1]) / 2) out.push([l[k], l[k + 1]]);
  }
  return out;
}

/** The site of a town's airfield on the ground as it is: level, dry, open, off the ways, `taken` and `lots` left alone (null: there is no room). */
export function townStrip(t: Terrain, c: V2, townR: number, lots: readonly V2[], taken: readonly Strip[], ways: readonly (readonly V2[])[]): Strip | null {
  const near = waysNear(c, townR + STRIP.townOut[1] + 120, ways);
  const L = STRIP.halfL;
  return findStrip(c, townR + STRIP.townOut[0], townR + STRIP.townOut[1], (s) => {
    const p0 = atStrip(s, -L, 0);
    const p1 = atStrip(s, L, 0);
    if (!t.inBounds(p0.x, p0.z) || !t.inBounds(p1.x, p1.z)) return Infinity;
    const h0 = t.heightAt(p0.x, p0.z);
    const h1 = t.heightAt(p1.x, p1.z);
    if (Math.abs(h1 - h0) / (2 * L) > STRIP.grade) return Infinity;
    if (taken.some((o) => dist(o, s) < 2 * L + 20) || lots.some((o) => offStrip(s, STRIP.townW, o) < 16)) return Infinity;
    if (crossed(s, STRIP.townW, STRIP.wayM, near)) return Infinity;
    // (the wide steps first: most sites fail there)
    for (const step of [30, 9]) if (!overStrip(s, STRIP.townW, 4, step, (p, a) => {
      if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0 || t.slopeAt(p.x, p.z) > STRIP.slopeDeg) return false;
      const g = t.groundAt(p.x, p.z);
      if (g !== Ground.Open) return false;
      return Math.abs(t.heightAt(p.x, p.z) - (h0 + ((h1 - h0) * (a + L)) / (2 * L))) <= STRIP.offM;
    })) return Infinity;
    return 0;
  });
}
