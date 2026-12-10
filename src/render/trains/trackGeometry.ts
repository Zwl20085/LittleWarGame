import { BANK, bankSide, type BankColumn } from './trackBank';

export { BANK };

/**
 * Railway track geometry (5.0): a ballast bed strip with sloped shoulders along each rail line,
 * sleepers at their real pitch, and two rails of an I-like profile, built as plain arrays from the
 * line polylines and a bed-height function (pure, testable). The bed's UV runs in metres (u across
 * from the centre line, v along the line) so its shader can paint the sleepers and rails at the
 * same pitch as the modelled ones, for the zooms where those are not drawn.
 *
 * Track frame: the bed height y(x, z) is the ground (or a bridge deck); the bed top is at
 * y + BED_TOP, sleepers sit 6 cm proud of it, the rail top is y + RAIL_TOP_M.
 */

/**
 * Trains and track are drawn at the vehicles' scale (VEHICLE_SCALE 1.75, render only: the sim's
 * line polylines and stations are unchanged), so a train reads next to the tanks and soldiers.
 */
export const TRACK_SCALE = 1.75;
const S = TRACK_SCALE;
export const SLEEPER_PITCH = 0.72 * S;
export const SLEEPER = { len: 2.6 * S, w: 0.24 * S, h: 0.15 * S } as const;
export const GAUGE_M = 1.44 * S;
export const BED_TOP = 0.3 * S;
/** Ballast top half width: inside the sim's rail bridge deck (half width 3 m, bridgeSites.ts). */
export const BED_HALF_TOP = 2.9;
/** Shoulder foot half width on land; over a bridge the bed stops at its top width. */
export const BED_HALF_FOOT = 2.45 * S;
const BED_FOOT = -0.12;
const SLEEPER_TOP = 0.36 * S;
/** Sleepers' underside above the bed height (the deck surface on a bridge). */
const SLEEPER_FOOT = SLEEPER_TOP - SLEEPER.h;
/** Rail profile across the rail (u, y above the sleeper top): foot, web, head. */
const RAIL_PROFILE: readonly (readonly [number, number])[] = ([[-0.065, 0], [-0.03, 0.035], [-0.035, 0.115], [-0.036, 0.15], [0.036, 0.15], [0.035, 0.115], [0.03, 0.035], [0.065, 0]] as const).map(([u, h]) => [u * S, h * S] as const);
/** Rail height over the sleeper top (m). */
export const RAIL_H_M = 0.15 * S;
export const RAIL_TOP_M = SLEEPER_TOP + RAIL_H_M;
/** Bed and rail points are at most this far apart along a line (m), so they follow the ground. */
export const STEP_M = 6;

/** Material ids of the track (vertex attribute aKind). */
export const TRACK_KIND = { bed: 0, sleeper: 1, rail: 2, bank: 3 } as const;
/** `lift` of everything that is not the earth bank (the shader dissolves only low bank). */
export const NO_LIFT = 99;

export interface TrackP {
  readonly x: number;
  readonly z: number;
}

/** A growing set of non-indexed triangles with the track's vertex attributes. */
export class TrackMesh {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  kind: number[] = [];
  seed: number[] = [];
  /** Height above the ground (m): the earth bank's; NO_LIFT elsewhere. */
  lift: number[] = [];
  /** Across the earth bank: 0 at the ballast foot .. 1 at the toe; -1 elsewhere. */
  bankT: number[] = [];

  get triangles(): number {
    return this.pos.length / 9;
  }

  /** Quad a b c d (counter-clockwise seen from its front), flat normal. */
  quad(a: number[], b: number[], c: number[], d: number[], ua: number[], ub: number[], uc: number[], ud: number[], kind: number, seed: number): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const L = Math.hypot(nx, ny, nz) || 1;
    nx /= L; ny /= L; nz /= L;
    for (const [p, t] of [[a, ua], [b, ub], [c, uc], [a, ua], [c, uc], [d, ud]] as const) {
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(nx, ny, nz);
      this.uv.push(t[0], t[1]);
      this.kind.push(kind);
      this.seed.push(seed);
      this.lift.push(NO_LIFT);
      this.bankT.push(-1);
    }
  }

  /** Quad of smooth-shaded vertices (each its own normal and lift). */
  quadV(v: readonly BankColumn[], s: readonly number[], kind: number, seed: number): void {
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const c = v[k];
      this.pos.push(c.p[0], c.p[1], c.p[2]);
      this.nrm.push(c.n[0], c.n[1], c.n[2]);
      this.uv.push(c.u, s[k]);
      this.kind.push(kind);
      this.seed.push(seed);
      this.lift.push(c.lift);
      this.bankT.push(c.t);
    }
  }
}

/** Points along a polyline at most `step` apart, with cumulative distance and unit direction. */
export function stations(pts: readonly TrackP[], step = STEP_M): { x: number; z: number; s: number; dx: number; dz: number }[] {
  const out: { x: number; z: number; s: number; dx: number; dz: number }[] = [];
  let s = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 1e-6) continue;
    const dx = (b.x - a.x) / L;
    const dz = (b.z - a.z) / L;
    const n = Math.max(1, Math.ceil(L / step));
    for (let i = 0; i < n; i++) out.push({ x: a.x + dx * L * (i / n), z: a.z + dz * L * (i / n), s: s + L * (i / n), dx, dz });
    s += L;
    if (k === pts.length - 2) out.push({ x: b.x, z: b.z, s, dx, dz });
  }
  return out;
}

type Station = { x: number; z: number; s: number; dx: number; dz: number };

/**
 * Height of the track bed along a line: `s` is the distance along the line from its start (m),
 * (x, z) the point there. Lets a crossing lift only its own line, by arc length.
 */
export type TrackHeight = (s: number, x: number, z: number) => number;
/** A predicate on the distance along a line (m). */
export type AlongLine = (s: number) => boolean;
const ALWAYS: AlongLine = () => true;
const NEVER: AlongLine = () => false;

/** A station part way from a to b (fraction t). */
function lerpSt(a: Station, b: Station, t: number): Station {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, s: a.s + (b.s - a.s) * t, dx: b.dx, dz: b.dz };
}

/**
 * The parts of the stretch s0 -> s1 where `draw` holds, as [t0, t1] fractions: a change of `draw`
 * inside is found by bisection (one change per 6 m stretch is assumed), so the track is cut
 * cleanly at an abutment or at the edge of a repaired stretch.
 */
export function drawnParts(s0: number, s1: number, draw: AlongLine): [number, number][] {
  const da = draw(s0);
  const db = draw(s1);
  if (da && db) return [[0, 1]];
  if (!da && !db) return [];
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 18; k++) {
    const m = (lo + hi) / 2;
    if (draw(s0 + (s1 - s0) * m) === da) lo = m;
    else hi = m;
  }
  return da ? [[0, lo]] : [[hi, 1]];
}

/** Stations of a piece of line whose first point lies `s0` metres along the whole line. */
function stationsFrom(pts: readonly TrackP[], s0: number): Station[] {
  return stations(pts).map((p) => ({ ...p, s: p.s + s0 }));
}

export interface BedOptions {
  /** Distance along the whole line of the piece's first point (m). */
  readonly s0?: number;
  /** On a bridge span: no ballast there (bare sleepers and rails on the bridge's own deck). */
  readonly span?: AlongLine;
  /** Ground height: the shoulders reach down to it where the bed is raised (ramps to a deck). */
  readonly ground?: (x: number, z: number) => number;
  /** Bed thickness share 0..1 by distance along the line: 0 = thinned to the sleepers' foot (meeting a deck). */
  readonly taper?: (s: number) => number;
  /** Bank width share 0..1 by distance along the line: 0 = drawn in under a span end's wing wall. */
  readonly pull?: (s: number) => number;
}

/**
 * Ballast bed: top and two sloped shoulders between consecutive stations, every row shared by
 * the quads on both sides of it; none over a bridge span, closed with an end face where it stops.
 */
export function addBed(m: TrackMesh, pts: readonly TrackP[], h: TrackHeight, cut: boolean, o: BedOptions = {}): void {
  const st = stationsFrom(pts, o.s0 ?? 0);
  const c = cut ? 1 : 0;
  const span = o.span ?? NEVER;
  // A row across the track: the ballast (foot, top, top, foot, right to left) and the earth bank
  // on each side (trackBank.ts), columns from the ballast foot out to the toe.
  type Row = { p: number[][]; u: number[]; r: BankColumn[]; l: BankColumn[] };
  const flat = (q: number[], u: number, lift: number): BankColumn => ({ p: q, n: [0, 1, 0], u, lift, t: 0 });
  const row = (p: Station): Row => {
    const y = h(p.s, p.x, p.z);
    const top = o.taper ? SLEEPER_FOOT + (BED_TOP - SLEEPER_FOOT) * Math.max(0, Math.min(1, o.taper(p.s))) : BED_TOP;
    // Left = +90 degrees from the direction (three: x forward, z right => left is -z when dx = 1).
    const lx = p.dz;
    const lz = -p.dx;
    const at = (u: number, hh: number): number[] => [p.x + lx * u, y + hh, p.z + lz * u];
    const fr = at(BED_HALF_FOOT, BED_FOOT);
    const fl = at(-BED_HALF_FOOT, BED_FOOT);
    const frame = { x: p.x, z: p.z, s: p.s, lx, lz, dx: p.dx, dz: p.dz };
    const pull = o.pull ? o.pull(p.s) : 1;
    const g = o.ground;
    const side = (sd: number, foot: number[]): BankColumn[] => (g ? bankSide(frame, sd, BED_HALF_FOOT, foot, g, pull) : [flat(foot, sd * BED_HALF_FOOT, NO_LIFT)]);
    return { p: [fr, at(BED_HALF_TOP, top), at(-BED_HALF_TOP, top), fl], u: [BED_HALF_FOOT, BED_HALF_TOP, -BED_HALF_TOP, -BED_HALF_FOOT], r: side(1, fr), l: side(-1, fl) };
  };
  const land: AlongLine = (s) => !span(s);
  const cap = (r: Row, s: number, facing: number): void => {
    // End face where the bed stops at an abutment: the ballast, and under it the bank's section
    // (drawn in to the ballast foot at a span end, so it is a narrow wall of earth behind the
    // abutment), flat-shaded earth like the shoulders.
    const [f0, a, b, f1] = r.p;
    const [uf0, ua, ub, uf1] = r.u;
    const t0 = r.r[r.r.length - 1];
    const t1 = r.l[r.l.length - 1];
    const ue = BED_HALF_FOOT + 0.5;
    if (facing > 0) {
      if (r.r.length > 1) m.quad(t0.p as number[], f0, f1, t1.p as number[], [ue, s], [uf0, s], [uf1, s], [-ue, s], TRACK_KIND.bed, c);
      m.quad(f0, a, b, f1, [uf0, s], [ua, s], [ub, s], [uf1, s], TRACK_KIND.bed, c);
    } else {
      if (r.r.length > 1) m.quad(t1.p as number[], f1, f0, t0.p as number[], [-ue, s], [uf1, s], [uf0, s], [ue, s], TRACK_KIND.bed, c);
      m.quad(f1, b, a, f0, [uf1, s], [ub, s], [ua, s], [uf0, s], TRACK_KIND.bed, c);
    }
  };
  let prevRow: Row | null = null;
  let prevS = NaN;
  for (let i = 1; i < st.length; i++) {
    for (const [t0, t1] of drawnParts(st[i - 1].s, st[i].s, land)) {
      const a = lerpSt(st[i - 1], st[i], t0);
      const b = lerpSt(st[i - 1], st[i], t1);
      // Share the row at a's position with the previous quad (same point, same height).
      const ra = prevRow && Math.abs(prevS - a.s) < 1e-6 ? prevRow : row(a);
      if (ra !== prevRow && t0 > 0) cap(ra, a.s, -1);
      const rb = row(b);
      for (let k = 0; k < 3; k++) m.quad(ra.p[k + 1], rb.p[k + 1], rb.p[k], ra.p[k], [ra.u[k + 1], a.s], [rb.u[k + 1], b.s], [rb.u[k], b.s], [ra.u[k], a.s], TRACK_KIND.bed, c);
      for (let j = 0; j + 1 < ra.r.length; j++) {
        m.quadV([ra.r[j], rb.r[j], rb.r[j + 1], ra.r[j + 1]], [a.s, b.s, b.s, a.s], TRACK_KIND.bank, c);
        m.quadV([ra.l[j + 1], rb.l[j + 1], rb.l[j], ra.l[j]], [a.s, b.s, b.s, a.s], TRACK_KIND.bank, c);
      }
      if (t1 < 1) cap(rb, b.s, 1);
      prevRow = t1 < 1 ? null : rb;
      prevS = b.s;
    }
  }
}

/** Sleepers at SLEEPER_PITCH along the line (top and four sides; the bottom is buried). */
export function addSleepers(m: TrackMesh, pts: readonly TrackP[], h: TrackHeight, keep: AlongLine = ALWAYS): void {
  let s0 = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 1e-6) continue;
    const dx = (b.x - a.x) / L;
    const dz = (b.z - a.z) / L;
    const first = Math.ceil(s0 / SLEEPER_PITCH - 0.5);
    for (let n = first; (n + 0.5) * SLEEPER_PITCH < s0 + L; n++) {
      const s = (n + 0.5) * SLEEPER_PITCH;
      const t = s - s0;
      if (t < 0) continue;
      if (!keep(s)) continue;
      const x = a.x + dx * t;
      const z = a.z + dz * t;
      box(m, x, h(s, x, z) + SLEEPER_TOP - SLEEPER.h, z, dx, dz, SLEEPER.w, SLEEPER.h, SLEEPER.len, n);
    }
    s0 += L;
  }
}

/** An oriented box (long side across the track), no bottom face. Along = (dx, dz). */
function box(m: TrackMesh, x: number, y: number, z: number, dx: number, dz: number, w: number, h: number, len: number, n: number): void {
  const lx = dz;
  const lz = -dx;
  const seed = ((n * 0.6180339) % 1 + 1) % 1;
  const p = (a: number, u: number, hh: number): number[] => [x + dx * a + lx * u, y + hh, z + dz * a + lz * u];
  const hw = w / 2;
  const hl = len / 2;
  // Top.
  m.quad(p(-hw, hl, h), p(hw, hl, h), p(hw, -hl, h), p(-hw, -hl, h), [hl, 0], [hl, 1], [-hl, 1], [-hl, 0], TRACK_KIND.sleeper, seed);
  // Front / back (facing along / against the line).
  m.quad(p(hw, hl, 0), p(hw, -hl, 0), p(hw, -hl, h), p(hw, hl, h), [hl, 1], [-hl, 1], [-hl, 0.7], [hl, 0.7], TRACK_KIND.sleeper, seed);
  m.quad(p(-hw, -hl, 0), p(-hw, hl, 0), p(-hw, hl, h), p(-hw, -hl, h), [-hl, 0], [hl, 0], [hl, 0.3], [-hl, 0.3], TRACK_KIND.sleeper, seed);
  // Ends.
  m.quad(p(-hw, hl, 0), p(hw, hl, 0), p(hw, hl, h), p(-hw, hl, h), [hl, 0], [hl, 1], [hl, 1], [hl, 0], TRACK_KIND.sleeper, seed);
  m.quad(p(hw, -hl, 0), p(-hw, -hl, 0), p(-hw, -hl, h), p(hw, -hl, h), [-hl, 1], [-hl, 0], [-hl, 0], [-hl, 1], TRACK_KIND.sleeper, seed);
}

/**
 * Both rails along the line: the profile swept between consecutive stations where `keep` holds,
 * each ring shared by the stretches on both sides of it. `s0` as for the bed.
 */
export function addRails(m: TrackMesh, pts: readonly TrackP[], h: TrackHeight, keep: AlongLine = ALWAYS, s0 = 0): void {
  const st = stationsFrom(pts, s0);
  const headY = 0.14 * S;
  for (const side of [-1, 1]) {
    const ring = (p: Station): number[][] => {
      const y = h(p.s, p.x, p.z) + SLEEPER_TOP;
      const lx = p.dz;
      const lz = -p.dx;
      const c = side * GAUGE_M * 0.5;
      return RAIL_PROFILE.map(([u, hh]) => [p.x + lx * (c + u), y + hh, p.z + lz * (c + u)]);
    };
    let prevRing: number[][] | null = null;
    let prevS = NaN;
    for (let i = 1; i < st.length; i++) {
      for (const [t0, t1] of drawnParts(st[i - 1].s, st[i].s, keep)) {
        const a = lerpSt(st[i - 1], st[i], t0);
        const b = lerpSt(st[i - 1], st[i], t1);
        const ra = prevRing && Math.abs(prevS - a.s) < 1e-6 ? prevRing : ring(a);
        const rb = ring(b);
        for (let k = 0; k < RAIL_PROFILE.length - 1; k++) {
          const ua = RAIL_PROFILE[k][0];
          const ub = RAIL_PROFILE[k + 1][0];
          const head = RAIL_PROFILE[k + 1][1] > headY && RAIL_PROFILE[k][1] > headY ? 1 : 0;
          m.quad(ra[k], ra[k + 1], rb[k + 1], rb[k], [ua, a.s], [ub, a.s], [ub, b.s], [ua, b.s], TRACK_KIND.rail, head);
        }
        prevRing = t1 < 1 ? null : rb;
        prevS = b.s;
      }
    }
  }
}

/**
 * A line's corners rounded (two rounds of corner cutting, ends kept): the sim's lines are
 * polylines with hard corners, which the rails showed as kinks. Render only; the cars are strung
 * along the same rounded line. Points closer than 1 m are merged first.
 */
export function roundCorners(pts: readonly TrackP[], rounds = 2): TrackP[] {
  let p: TrackP[] = [];
  for (const q of pts) if (!p.length || Math.hypot(q.x - p[p.length - 1].x, q.z - p[p.length - 1].z) > 1) p.push(q);
  if (p.length < 3) return p.length ? p : [...pts];
  for (let r = 0; r < rounds; r++) {
    const out: TrackP[] = [p[0]];
    for (let k = 0; k < p.length - 1; k++) {
      const a = p[k];
      const b = p[k + 1];
      out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}
