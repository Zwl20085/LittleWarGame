import { chaikin, gridPath, simplify } from './gridPath';
import { pointAlong } from './rail';
import { Ground } from './terrain';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * WHERE A NEW TRACK RUNS (transportjobs.startRailExtension): from a station to a point of the map, over a grid of
 * `cell` metres. It winds round steep ground, houses and other towns and keeps to dry land: the bridges of the map's
 * own lines are damage sites counted once at the start (bridgeSites.ts), and a new line adds none. The same rules of
 * grade as the lines of the map (railgen.ts).
 */
export const TRACK = {
  cell: 16, marginM: 320,
  /** Steeper than this (deg) is not laid; the cost of grade rises with its square below it. */
  maxGradeDeg: 16, gradeCost: 0.08,
  /** A cell of another town, beside another track, or at the border of the map costs so much more. */
  townCost: 12, besideCost: 5, borderCost: 40, borderM: 64,
  /** Round its ends a track may pass houses (it stands in the town). */
  endM: 40,
  /** Half the width the track takes up (m). */
  halfW: 2.5,
  /** The far end stands on ground no steeper than this (deg). */
  endGradeDeg: 10,
} as const;

export type TrackPlan = { readonly ok: true; readonly pts: V2[]; readonly len: number } | { readonly ok: false; readonly reason: 'LENGTH' | 'NO_WAY' };

const trackLen = (pts: readonly V2[]): number => pts.reduce((s, p, k) => (k > 0 ? s + dist(pts[k - 1], p) : 0), 0);

/** Water, or the bank of it. */
function wet(world: World, x: number, z: number): boolean {
  const t = world.terrain;
  const g = t.groundAt(x, z);
  if (g === Ground.Water || g === Ground.Ford) return true;
  const i = Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
  const j = Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell)));
  return !Number.isNaN(t.waterSurface[j * t.nx + i]);
}

/** Could a line end here: dry, level, no house on it? */
export function trackEndOk(world: World, p: V2): boolean {
  const t = world.terrain;
  return t.inBounds(p.x, p.z) && !wet(world, p.x, p.z) && t.buildingH(p.x, p.z) === 0 && t.slopeAt(p.x, p.z) <= TRACK.endGradeDeg;
}

/** The place of a town's station for a line that comes from `from`: at the edge toward it, else round the edge, else farther in; null: none. */
export function townStation(world: World, objIdx: number, from: V2): V2 | null {
  const o = world.objectives[objIdx];
  const a0 = Math.atan2(from.z - o.pos.z, from.x - o.pos.x);
  for (const share of [0.85, 0.6, 1.1]) for (let k = 0; k <= 12; k++) {
    const a = a0 + (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 0.17;
    const p = { x: o.pos.x + Math.cos(a) * o.radius * share, z: o.pos.z + Math.sin(a) * o.radius * share };
    if (trackEndOk(world, p)) return p;
  }
  return null;
}

/** The track from `a` to `b`, no longer than `maxM` along it. */
export function planTrack(world: World, a: V2, b: V2, maxM: number): TrackPlan {
  if (dist(a, b) > maxM) return { ok: false, reason: 'LENGTH' };
  const t = world.terrain;
  const C = TRACK.cell;
  const x0 = Math.floor(Math.max(0, Math.min(a.x, b.x) - TRACK.marginM) / C) * C;
  const z0 = Math.floor(Math.max(0, Math.min(a.z, b.z) - TRACK.marginM) / C) * C;
  const nx = Math.floor((Math.min(t.width, Math.max(a.x, b.x) + TRACK.marginM) - x0) / C) + 1;
  const nz = Math.floor((Math.min(t.depth, Math.max(a.z, b.z) + TRACK.marginM) - z0) / C) + 1;
  const beside = new Uint8Array(nx * nz);
  for (const l of world.transport?.lines ?? []) for (let s = 0; s <= l.len; s += C / 2) {
    const p = pointAlong(l.pts, l.cum, s);
    const i = Math.round((p.x - x0) / C);
    const j = Math.round((p.z - z0) / C);
    if (i >= 0 && j >= 0 && i < nx && j < nz) beside[j * nx + i] = 1;
  }
  const seen = new Float64Array(nx * nz).fill(NaN);
  const cost = (i: number, j: number): number => {
    const k = j * nx + i;
    if (!Number.isNaN(seen[k])) return seen[k];
    const p = { x: x0 + i * C, z: z0 + j * C };
    const end = dist(p, a) < TRACK.endM || dist(p, b) < TRACK.endM;
    let c = 1;
    let steep = 0;
    // (the cell is looked at all over: a stream or a house is narrower than it)
    for (let q = 0; q < 9; q++) {
      const x = p.x + ((q % 3) - 1) * C * 0.45;
      const z = p.z + (Math.floor(q / 3) - 1) * C * 0.45;
      if (!t.inBounds(x, z) || wet(world, x, z) || (!end && t.buildingH(x, z) > 0)) { c = Infinity; break; }
      steep = Math.max(steep, t.slopeAt(x, z));
    }
    if (steep > TRACK.maxGradeDeg && !end) c = Infinity;
    if (c < Infinity) {
      c += steep * steep * TRACK.gradeCost + (beside[k] === 1 && !end ? TRACK.besideCost : 0);
      if (Math.min(p.x, p.z, t.width - p.x, t.depth - p.z) < TRACK.borderM) c += TRACK.borderCost;
      if (!end && world.objectives.some((o) => dist(o.pos, p) < o.radius && dist(o.pos, a) > o.radius * 1.2 && dist(o.pos, b) > o.radius * 1.2)) c += TRACK.townCost;
    }
    seen[k] = c;
    return c;
  };
  const way = gridPath(nx, nz, C, cost, { x: a.x - x0, z: a.z - z0 }, { x: b.x - x0, z: b.z - z0 });
  if (!way) return { ok: false, reason: 'NO_WAY' };
  const raw = way.map((p) => ({ x: p.x + x0, z: p.z + z0 }));
  const rough = [a, ...raw.slice(1, -1), b];
  // (the roundest one that keeps clear of water and houses)
  const pts = [chaikin(simplify(rough, 8), 2), chaikin(simplify(rough, 3), 2), chaikin(rough, 1), rough].find((x) => clear(world, x, a, b));
  if (!pts) return { ok: false, reason: 'NO_WAY' };
  const len = trackLen(pts);
  return len > maxM ? { ok: false, reason: 'LENGTH' } : { ok: true, pts: pts.map((p) => ({ ...p })), len };
}

/** Does the whole curve keep to dry land and off the houses (rounding a corner may cut across a bend of a stream)? */
function clear(world: World, pts: readonly V2[], a: V2, b: V2): boolean {
  const t = world.terrain;
  for (let k = 1; k < pts.length; k++) {
    const [p, q] = [pts[k - 1], pts[k]];
    const d = dist(p, q);
    const n = Math.max(1, Math.ceil(d / 4));
    for (let s = 0; s <= n; s++) {
      const x = p.x + ((q.x - p.x) * s) / n;
      const z = p.z + ((q.z - p.z) * s) / n;
      if (wet(world, x, z)) return false;
      if (d < 0.01 || dist({ x, z }, a) < TRACK.endM || dist({ x, z }, b) < TRACK.endM) continue;
      for (const w of [-TRACK.halfW, 0, TRACK.halfW]) if (t.buildingH(x - ((q.z - p.z) / d) * w, z + ((q.x - p.x) / d) * w) > 0) return false;
    }
  }
  return true;
}
