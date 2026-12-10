/**
 * Stringing a train's cars along the track (5.0). The main thread knows only the head of a
 * train (position and heading, transportsnap.ts), not its route, so the cars are laid back along
 * the rail line under the head: the nearest line segment is found (and remembered per train), the
 * direction of travel picks which way is "behind", and each car's buffers are placed on the
 * polyline so cars bend round curves. At a line's end the walk carries on into the line that
 * meets it there (a junction station); at a dead end (a terminus) the whole consist is slid
 * forward so it stands on the track instead of running off it: a train boarding at a terminus
 * waits with its rear buffer at the end of the line. Off any line the string runs straight.
 * Pure functions over plain points.
 */

export interface P2 {
  readonly x: number;
  readonly z: number;
}

/** One car placed: centre (on the chord between its ends), heading (rad, atan2(dz, dx)), ends. */
export interface CarPose {
  x: number;
  z: number;
  heading: number;
  fx: number;
  fz: number;
  bx: number;
  bz: number;
}

/** Where on the track a train's head was found. */
export interface TrackHit {
  line: number;
  seg: number;
  /** Fraction along the segment. */
  t: number;
  dist: number;
}

/**
 * Farther than this from every line (m): the train is laid out straight behind its heading. The
 * drawn line stands at most LINE_SHAPE.maxShiftM (3 m) off the sim line (smoothLine); the sim's
 * straight deck approaches need no render fit (tests/trackApproachMaps.test.ts).
 */
export const SNAP_M = 4;
/** Line ends closer than this (m) are joined (lines meet at their stations). */
export const JOIN_M = 3;

function segHit(a: P2, b: P2, x: number, z: number): { t: number; d2: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const L2 = dx * dx + dz * dz;
  const t = L2 > 1e-9 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L2)) : 0;
  const px = a.x + dx * t - x;
  const pz = a.z + dz * t - z;
  return { t, d2: px * px + pz * pz };
}

/** Nearest segment of any line to (x, z); `hint` (last frame's hit) is tried first and kept when still close. */
export function findTrack(lines: readonly (readonly P2[])[], x: number, z: number, hint: TrackHit | null): TrackHit | null {
  if (hint && hint.line < lines.length) {
    const pts = lines[hint.line];
    for (let s = Math.max(0, hint.seg - 2); s < Math.min(pts.length - 1, hint.seg + 3); s++) {
      const h = segHit(pts[s], pts[s + 1], x, z);
      if (h.d2 < 0.25) return { line: hint.line, seg: s, t: h.t, dist: Math.sqrt(h.d2) };
    }
  }
  let best: TrackHit | null = null;
  let bd = SNAP_M * SNAP_M;
  for (let l = 0; l < lines.length; l++) {
    const pts = lines[l];
    for (let s = 0; s < pts.length - 1; s++) {
      const h = segHit(pts[s], pts[s + 1], x, z);
      if (h.d2 < bd) {
        bd = h.d2;
        best = { line: l, seg: s, t: h.t, dist: Math.sqrt(h.d2) };
      }
    }
  }
  return best;
}

/**
 * The track from a point onward in one direction, at least `want` metres if the rails go that
 * far: the points of the line from the start, then (at its end) of the line that meets it there
 * and runs on most nearly straight. Returns the points (first = the start) and the length.
 */
export function chain(lines: readonly (readonly P2[])[], line: number, start: P2, next: number, dir: number, want: number): { pts: P2[]; len: number } {
  const pts: P2[] = [start];
  let len = 0;
  let cur = start;
  let l = line;
  let k = next;
  let d = dir;
  for (let guard = 0; guard < 4096 && len < want; guard++) {
    const p = lines[l];
    if (k >= 0 && k < p.length) {
      const n = p[k];
      len += Math.hypot(n.x - cur.x, n.z - cur.z);
      pts.push(n);
      cur = n;
      k += d;
      continue;
    }
    // End of this line: carry on into a line meeting it here, the straightest continuation.
    const prev = pts.length > 1 ? pts[pts.length - 2] : null;
    let best = -1;
    let bestDot = -2;
    let bestDir = 0;
    for (let o = 0; o < lines.length; o++) {
      if (o === l || lines[o].length < 2) continue;
      const q = lines[o];
      for (const [end, dd, second] of [[q[0], 1, q[1]], [q[q.length - 1], -1, q[q.length - 2]]] as const) {
        if (Math.hypot(end.x - cur.x, end.z - cur.z) > JOIN_M) continue;
        let dot = 0;
        if (prev) {
          const ax = cur.x - prev.x;
          const az = cur.z - prev.z;
          const bx = second.x - end.x;
          const bz = second.z - end.z;
          dot = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1);
        }
        if (dot > bestDot) {
          bestDot = dot;
          best = o;
          bestDir = dd;
        }
      }
    }
    if (best < 0 || bestDot < 0) break;
    l = best;
    d = bestDir;
    k = d > 0 ? 1 : lines[l].length - 2;
  }
  return { pts, len };
}

/** Point `s` metres along a chain; past its end, straight on along its last direction (or `fallback`). */
function along(c: { pts: P2[]; len: number }, s: number, fx: number, fz: number, out: { x: number; z: number }): void {
  const p = c.pts;
  let left = s;
  for (let i = 1; i < p.length; i++) {
    const L = Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z);
    if (L >= left) {
      const f = L > 1e-9 ? left / L : 0;
      out.x = p[i - 1].x + (p[i].x - p[i - 1].x) * f;
      out.z = p[i - 1].z + (p[i].z - p[i - 1].z) * f;
      return;
    }
    left -= L;
  }
  const n = p.length;
  let dx = fx;
  let dz = fz;
  if (n > 1) {
    dx = p[n - 1].x - p[n - 2].x;
    dz = p[n - 1].z - p[n - 2].z;
    const L = Math.hypot(dx, dz) || 1;
    dx /= L;
    dz /= L;
  }
  out.x = p[n - 1].x + dx * left;
  out.z = p[n - 1].z + dz * left;
}

const _f = { x: 0, z: 0 };
const _b = { x: 0, z: 0 };

/**
 * Lay out cars of `lengths` behind a head at (x, z) facing `heading` (the front buffer of the
 * first car at the head, unless a terminus behind slides the consist forward). Writes `out[i]`
 * for each car; returns the track hit (to remember).
 */
export function layCars(lines: readonly (readonly P2[])[], x: number, z: number, heading: number, lengths: readonly number[], hint: TrackHit | null, out: CarPose[]): TrackHit | null {
  const hit = findTrack(lines, x, z, hint);
  const hx = Math.cos(heading);
  const hz = Math.sin(heading);
  const total = lengths.reduce((a, b) => a + b, 0);
  let back: { pts: P2[]; len: number } | null = null;
  let fwd: { pts: P2[]; len: number } | null = null;
  let shift = 0;
  if (hit) {
    const pts = lines[hit.line];
    const a = pts[hit.seg];
    const b = pts[hit.seg + 1];
    const start = { x: a.x + (b.x - a.x) * hit.t, z: a.z + (b.z - a.z) * hit.t };
    // Running toward b (up the line): behind is toward lower indices.
    const up = (b.x - a.x) * hx + (b.z - a.z) * hz >= 0;
    back = chain(lines, hit.line, start, up ? hit.seg : hit.seg + 1, up ? -1 : 1, total + 1);
    fwd = chain(lines, hit.line, start, up ? hit.seg + 1 : hit.seg, up ? 1 : -1, total + 1);
    // A terminus behind: slide the consist forward so it stays on the rails.
    if (back.len < total) shift = total - back.len;
  }
  let s = -shift;
  for (let i = 0; i < lengths.length; i++) {
    const L = lengths[i];
    place(back, fwd, s, x, z, hx, hz, _f);
    place(back, fwd, s + L, x, z, hx, hz, _b);
    const o = out[i];
    o.fx = _f.x;
    o.fz = _f.z;
    o.bx = _b.x;
    o.bz = _b.z;
    o.x = (_f.x + _b.x) / 2;
    o.z = (_f.z + _b.z) / 2;
    o.heading = Math.abs(_f.x - _b.x) + Math.abs(_f.z - _b.z) > 1e-6 ? Math.atan2(_f.z - _b.z, _f.x - _b.x) : heading;
    s += L;
  }
  return hit;
}

/** Signed distance behind the head (negative: ahead) to a point on the track. */
function place(back: { pts: P2[]; len: number } | null, fwd: { pts: P2[]; len: number } | null, s: number, x: number, z: number, hx: number, hz: number, out: { x: number; z: number }): void {
  if (!back || !fwd) {
    out.x = x - hx * s;
    out.z = z - hz * s;
    return;
  }
  if (s >= 0) along(back, s, -hx, -hz, out);
  else along(fwd, -s, hx, hz, out);
}

export function newPoses(n: number): CarPose[] {
  return Array.from({ length: n }, () => ({ x: 0, z: 0, heading: 0, fx: 0, fz: 0, bx: 0, bz: 0 }));
}
