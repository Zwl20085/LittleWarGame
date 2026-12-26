import { segDist } from './roadnet';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';

/**
 * 6.0 the road network of a capital (owner: "a traffic network near the capital, ring roads, and thinner building: part of
 * the outer defence ring, and the army moves faster in and near its capital").
 *
 *    0 m HQ - inner ring round the core - outer ring just inside the defence perimeter (capitalDefence.ts, 210 m) - bunkers
 *
 * Avenues join the two rings and the roads of the map. All of it is plain `MapDef.roads`: the path search finds the
 * ring because it is a road, and columns, trucks, road files and supply use it as they use every other. No rule of movement
 * knows of it. The defender's lines are the inner ones: from one side of the capital to the other behind his own works.
 *
 * - Map roads stop at the outer ring. Those `mainSepDeg` apart go on straight to the HQ (nearest the front first), the
 *   others end on the ring. Where two neighbours lie more than `gapDeg` apart, avenues from ring to ring fill the gap.
 * - The outer ring gives way inward before water, steep ground and the map's edge, by `giveM` at a time down to
 *   `outerMinM`; where that is not enough it is an open arc, and each end of the arc is an avenue: no dead ends.
 *
 * Pure geometry, deterministic, no RNG; bearings are taken from the way forward, so equal capitals get equal networks.
 */
export const CAPITAL_ROADS = {
  /** Centre line of the outer ring: 30 m behind the perimeter, inside the last houses' edge (190 m). */
  outerM: 180,
  outerMinM: 156,
  giveM: 8,
  /** Inner ring of a capital with a big town, and how far outside a small town's edge it runs. */
  innerM: 88,
  bigTownM: 120,
  smallTownGapM: 16,
  /** Bearing step of the ground test, and of the drawn polygon. */
  probeDeg: 5,
  drawDeg: 10,
  /** The ring's radius changes by at most this from one probe to the next (m). */
  easeM: 4,
  /** Centre lines keep this far from the map's edge and from water (m). */
  edgeM: 28,
  wetM: 12,
  maxSlopeDeg: 18,
  /** An arc shorter than this is not built. */
  minArcDeg: 45,
  mainSepDeg: 34,
  gapDeg: 68,
  fillDeg: 56,
  /** Avenues at the ends of an open arc stand at least this far from the next one; a closer end is cut back to it. */
  endSepDeg: 25,
  /** Two map roads this close on the ring share one junction. */
  snapDeg: 4,
} as const;

/** The built-up radius of a big capital (generated maps, Two Wings Plain), and its houses at most (320 before the ring roads). */
export const CAPITAL_TOWN_R = 190;
export const CAPITAL_HOUSES = 150;

/** What the rest of the game reads of a capital's network (CityDef.ring); the roads themselves are MapDef.roads. */
export interface CapitalRing {
  readonly innerM: number;
  readonly outerM: number;
  /** Where an avenue meets the outer ring; `main`: a road of the map comes in there. By bearing. */
  readonly gates: readonly { readonly at: V2; readonly out: V2; readonly main: boolean }[];
  /** Why the outer ring is an open arc (null: it is closed). */
  readonly open: 'edge' | 'ground' | null;
}

export interface CapitalGround {
  readonly width: number;
  readonly depth: number;
  wet(p: V2): boolean;
  slopeDeg(p: V2): number;
}

export interface CapitalPlan { readonly roads: V2[][]; readonly ring: CapitalRing | null }

const R = CAPITAL_ROADS;
const N = 360 / R.probeDeg;

/** A ring by bearing from the way forward: its radius at each probe (0: no road there). */
class Ring {
  readonly rad: Float64Array;
  constructor(readonly hq: V2, readonly fwd: number, most: number, least: number, ok: (p: V2) => boolean) {
    this.rad = new Float64Array(N);
    const good = (k: number, r: number): boolean => ok(this.point(k * R.probeDeg * DEG, r));
    for (let k = 0; k < N; k++) for (let r = most; r >= least && this.rad[k] === 0; r -= R.giveM) if (good(k, r)) this.rad[k] = r;
    // Eased: no kink where it gives way. A place that is no good at the eased radius is a gap.
    for (let changed = true; changed;) {
      changed = false;
      for (let k = 0; k < N; k++) for (const q of [(k + 1) % N, (k + N - 1) % N]) {
        if (this.rad[k] === 0 || this.rad[q] === 0 || this.rad[k] <= this.rad[q] + R.easeM) continue;
        this.rad[k] = good(k, this.rad[q] + R.easeM) ? this.rad[q] + R.easeM : 0;
        changed = true;
      }
    }
  }

  /** The point `r` m out at `off` (rad, from the way forward). */
  point(off: number, r: number): V2 {
    return { x: this.hq.x + Math.cos(this.fwd + off) * r, z: this.hq.z + Math.sin(this.fwd + off) * r };
  }

  offOf(p: V2): number { return angleDiff(this.fwd, headingTo(this.hq, p)); }

  /** Radius at any bearing (0 in a gap). */
  at(off: number): number {
    const x = (((off / DEG / R.probeDeg) % N) + N) % N;
    const k = Math.floor(x) % N;
    const a = this.rad[k];
    const b = this.rad[(k + 1) % N];
    const t = x - Math.floor(x);
    return t < 1e-6 ? a : a > 0 && b > 0 ? a + (b - a) * t : 0;
  }

  get closed(): boolean { return this.rad.every((r) => r > 0); }

  /** Runs of road as [from, to] offsets (rad, to > from); one of a full turn when closed. */
  arcs(): [number, number][] {
    if (this.closed) return [[-Math.PI, Math.PI]];
    const out: [number, number][] = [];
    const k0 = this.rad.findIndex((r) => r === 0);
    let from = -1;
    for (let i = 1; i <= N; i++) {
      const on = this.rad[(k0 + i) % N] > 0;
      if (on && from < 0) from = k0 + i;
      if (on || from < 0) continue;
      // (counted from -180 to 180 degrees, so that a mirrored capital has the mirrored arc)
      const shift = (from + k0 + i - 1) / 2 >= N / 2 ? N : 0;
      if ((i - 1 + k0 - from) * R.probeDeg >= R.minArcDeg) out.push([(from - shift) * R.probeDeg * DEG, (k0 + i - 1 - shift) * R.probeDeg * DEG]);
      from = -1;
    }
    return out;
  }

  /** The road from offset a to b (b > a), with a vertex at every junction in `at`. */
  line(a: number, b: number, at: readonly number[]): V2[] {
    const step = R.drawDeg * DEG;
    const inside = at.map((x) => { let y = x; while (y < a - 1e-9) y += 2 * Math.PI; return y; }).filter((y) => y <= b + 1e-9);
    const bends: number[] = [];
    for (let k = Math.ceil(a / step - 1e-9); k * step <= b + 1e-9; k++) if (!inside.some((y) => Math.abs(y - k * step) < step / 2)) bends.push(k * step);
    const closed = b - a > 2 * Math.PI - 1e-6;
    const ends = closed ? [] : [a, b].filter((e) => !inside.some((y) => Math.abs(y - e) < 1e-6));
    const all = [...inside, ...bends.filter((k) => closed || (k > a + step / 3 && k < b - step / 3)), ...ends].sort((p, q) => p - q);
    const uniq = all.filter((y, i) => i === 0 || y - all[i - 1] > 1e-6);
    if (closed && uniq.length > 1 && uniq[uniq.length - 1] - uniq[0] > 2 * Math.PI - 1e-6) uniq.pop();
    const pts = uniq.map((y) => this.point(y, this.at(y)));
    return closed ? [...pts, { ...pts[0] }] : pts;
  }
}

interface Spoke { readonly off: number; readonly main: boolean }

/** `road` without what lies inside the ring: the pieces outside, each cut end on the ring. */
function outside(road: readonly V2[], ring: Ring): { pts: V2[]; cut: (0 | 1)[] }[] {
  const inside = (p: V2): boolean => { const r = ring.at(ring.offOf(p)); return r > 0 && dist(p, ring.hq) < r; };
  const out: { pts: V2[]; cut: (0 | 1)[] }[] = [];
  let cur: { pts: V2[]; cut: (0 | 1)[] } | null = inside(road[0]) ? null : { pts: [road[0]], cut: [] };
  for (let s = 0; s + 1 < road.length; s++) {
    const a = road[s];
    const b = road[s + 1];
    const lerp = (t: number): V2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    const n = Math.max(1, Math.ceil(dist(a, b) / 4));
    for (let k = 1; k <= n; k++) {
      const was = cur === null;
      if (inside(lerp(k / n)) === was) continue;
      let lo = (k - 1) / n;
      let hi = k / n;
      for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (inside(lerp(m)) === was) lo = m; else hi = m; }
      if (cur) { cur.pts.push(lerp(lo)); cur.cut.push(1); out.push(cur); cur = null; } else cur = { pts: [lerp(hi)], cut: [0] };
    }
    if (cur) cur.pts.push(b);
  }
  if (cur) out.push(cur);
  return out.filter((p) => p.pts.length > 1 && lineLength(p.pts) > 20);
}

const lineLength = (l: readonly V2[]): number => l.reduce((s, p, i) => (i > 0 ? s + dist(l[i - 1], p) : 0), 0);

/** The capital's network at `hq`: `roads` as they are with it in place. No ring (roads unchanged) where the ground allows none. */
export function planCapitalRoads(roads: readonly V2[][], hq: V2, forwardDeg: number, townR: number, g: CapitalGround): CapitalPlan {
  const onMap = (p: V2): boolean => p.x >= R.edgeM && p.z >= R.edgeM && p.x <= g.width - R.edgeM && p.z <= g.depth - R.edgeM;
  const dry = (p: V2): boolean => !g.wet(p) && g.slopeDeg(p) <= R.maxSlopeDeg;
  const ok = (p: V2): boolean => onMap(p) && dry(p);
  const fwd = forwardDeg * DEG;
  const innerM = townR >= R.bigTownM ? R.innerM : townR + R.smallTownGapM;
  const outer = new Ring(hq, fwd, R.outerM, R.outerMinM, ok);
  const inner = new Ring(hq, fwd, innerM, innerM, ok);
  const arcs = outer.arcs();
  if (arcs.length === 0) return { roads: roads.map((l) => l), ring: null };

  // 1. The roads of the map, cut at the ring.
  const pieces = roads.flatMap((l) => outside(l, outer));
  const crossings: number[] = [];
  const endOf = (p: V2[], e: 0 | 1): V2 => (e === 0 ? p[0] : p[p.length - 1]);
  for (const p of pieces) for (const e of p.cut) {
    const at = endOf(p.pts, e);
    const off = outer.offOf(at);
    if (Math.abs(dist(at, hq) - outer.at(off)) > 3) continue; // (it came in through a gap of the arc: it ends on the avenue there)
    const near = crossings.find((c) => Math.abs(angleDiff(c, off)) < R.snapDeg * DEG);
    if (near === undefined) crossings.push(off);
    const j = outer.point(near ?? off, outer.at(near ?? off));
    if (e === 0) p.pts[0] = j; else p.pts[p.pts.length - 1] = j;
  }

  // 2. The avenues.
  const clear = (off: number, from: number, to: number): boolean => {
    for (let r = from; r <= to; r += R.giveM) if (!ok(outer.point(off, r))) return false;
    return true;
  };
  const spokes: Spoke[] = [];
  const far = (off: number, deg: number): boolean => spokes.every((s) => Math.abs(angleDiff(s.off, off)) >= deg * DEG - 1e-9);
  for (const off of [...crossings].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b)) if (far(off, R.mainSepDeg) && clear(off, 0, outer.at(off))) spokes.push({ off, main: true });
  if (spokes.length === 0) {
    const arc = arcs.find(([a, b]) => a <= 0 && b >= 0) ?? arcs[0];
    spokes.push({ off: Math.max(arc[0], Math.min(arc[1], 0)), main: true });
  }
  const lines: V2[][] = [];
  const add = (off: number): void => { if (clear(off, inner.at(off), outer.at(off))) spokes.push({ off, main: false }); };
  for (const [a, b] of arcs) {
    const closed = b - a > 2 * Math.PI - 1e-6;
    if (!closed) for (const e of [a, b]) if (far(e, R.endSepDeg)) add(e);
    const mine = (): number[] => spokes.map((s) => s.off).flatMap((o) => [o - 2 * Math.PI, o, o + 2 * Math.PI]).filter((o) => o >= a - 1e-9 && o <= b + 1e-9).sort((p, q) => p - q);
    const stand = mine();
    if (stand.length === 0) { add((a + b) / 2); continue; }
    const pairs = stand.slice(1).map((o, i) => [stand[i], o]);
    if (closed) pairs.push([stand[stand.length - 1], stand[0] + 2 * Math.PI]);
    for (const [p, q] of pairs) {
      const n = q - p > R.gapDeg * DEG ? Math.ceil((q - p) / (R.fillDeg * DEG) - 1e-9) : 1;
      for (let i = 1; i < n; i++) add(angleDiff(0, p + ((q - p) * i) / n));
    }
    // 3. The outer ring; the loose end of an arc is cut back to its last junction.
    const used = [...mine(), ...crossings.filter((c) => c >= a && c <= b)].sort((p, q) => p - q);
    lines.push(closed ? outer.line(a, b, used) : outer.line(used[0], used[used.length - 1], used));
  }
  for (const s of spokes) {
    const out = outer.point(s.off, outer.at(s.off));
    const r = inner.at(s.off);
    lines.push(s.main || r === 0 ? [hq, ...(r > 0 ? [inner.point(s.off, r)] : []), out] : [inner.point(s.off, r), out]);
  }
  for (const [a, b] of inner.arcs()) lines.push(inner.line(a, b, spokes.map((s) => s.off).filter((o) => inner.at(o) > 0)));

  const gates = [...spokes].sort((p, q) => p.off - q.off).map((s) => {
    const o = outer.point(s.off, 1);
    return { at: outer.point(s.off, outer.at(s.off)), out: { x: o.x - hq.x, z: o.z - hq.z }, main: s.main };
  });
  const edge = outer.rad.some((r, k) => r === 0 && !onMap(outer.point(k * R.probeDeg * DEG, R.outerMinM)));
  return { roads: [...pieces.map((p) => p.pts), ...lines.filter((l) => l.length > 1)], ring: { innerM, outerM: R.outerM, gates, open: outer.closed ? null : edge ? 'edge' : 'ground' } };
}

/**
 * Bearing for a work of the perimeter: `bearing`, or the nearest one either side where it stands `clearM` off every road
 * (a bunker beside the road commands it; one on the road is in the way of its own columns).
 */
export function offRoadBearing(roads: readonly (readonly V2[])[], hq: V2, bearing: number, radiusM: number, clearM = 18, mostDeg = 28): number {
  for (let d = 0; d <= mostDeg; d += 2) for (const s of d === 0 ? [1] : [1, -1]) {
    const a = bearing + s * d * DEG;
    const p = { x: hq.x + Math.cos(a) * radiusM, z: hq.z + Math.sin(a) * radiusM };
    if (roads.every((l) => l.every((q, i) => i === 0 || segDist(p, l[i - 1], q) >= clearM))) return a;
  }
  return bearing;
}
