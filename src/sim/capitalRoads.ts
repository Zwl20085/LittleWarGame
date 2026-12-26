import { Rng } from './rng';
import { segDist } from './roadnet';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';

/**
 * 6.0 the road network of a capital (owner: "a traffic network near the capital, ring roads, and thinner building: part of
 * the outer defence ring, and the army moves faster in and near its capital"; then "four rings, the inner two as they are").
 *
 *    HQ - 1st ring round the core - 2nd ring, the city's edge, just inside the bunkers (capitalDefence.ts, 210 m) - suburb -
 *    3rd ring - loose suburb - 4th ring, the capital's edge: the farmsteads and the trench line lie before it.
 *
 * Avenues join the rings and the roads of the map; in the wide outer bands they branch, so the whole is a web and not only
 * spokes. All of it is plain `MapDef.roads`: the path search finds the rings because they are roads, and columns, trucks,
 * road files and supply use them as they use every other. No rule of movement knows of them.
 *
 * - Map roads stop at the outermost ring there is on their bearing. Those `mainSepDeg` apart go on straight to the HQ (nearest
 *   the front first), the others end on the ring. An avenue runs on outward from ring to ring; where the next ones lie farther
 *   apart than `webM` in the middle of a band, avenues from ring to ring fill the gap.
 * - A ring gives way inward before water, steep ground and the map's edge, by `giveM` at a time down to its `least`; where
 *   that is not enough it is an open arc, and each end of the arc is an avenue: no dead ends. So does
 *   a 3rd or 4th ring before a settlement or another capital's ground (`CapitalGround.taken`); where it cannot pass before the
 *   city's front, or runs less than `minRoundDeg` in all, it is not built: the capital's edge is the outermost ring there is.
 *
 * - The 3rd and 4th ring are grown, not drawn with a compass: their radius wanders softly by up to `wander` of itself, and
 *   the avenues outside the 2nd ring bend by up to `bendM` (`CapitalGround.grown`: from the map's seed; absent: true circles).
 *
 * Pure geometry, deterministic; bearings are taken from the way forward, so equal capitals get equal networks.
 */
export const CAPITAL_ROADS = {
  /** Centre lines of the rings, inside outward, and how far in each may give way (m). The 2nd runs 30 m behind the bunkers. */
  ringsM: [88, 180, 290, 410] as readonly number[],
  leastM: [88, 156, 258, 362] as readonly number[],
  giveM: 8,
  /** Share of its radius a 3rd or 4th ring wanders in and out, and how far an avenue outside the 2nd ring leaves the straight (m). */
  wander: 0.06,
  bendM: 11,
  /** 1st ring round a small town: this far outside its edge. */
  bigTownM: 120,
  smallTownGapM: 16,
  /** Bearing step of the ground test, and the longest side of the drawn polygon (m). */
  probeDeg: 5,
  sideM: 32,
  /** The ring's radius changes by at most this from one probe to the next (m). */
  easeM: 4,
  /** Centre lines keep this far from the map's edge and from water (m). */
  edgeM: 28,
  wetM: 12,
  maxSlopeDeg: 18,
  /** An arc shorter than this is not built, nor a 3rd or 4th ring of less than this in all. */
  minArcDeg: 45,
  minRoundDeg: 90,
  mainSepDeg: 34,
  /** Between the 1st and the 2nd ring: a gap wider than this is filled, an avenue every so often. */
  gapDeg: 68,
  fillDeg: 56,
  /** Avenues in the middle of a band lie at most about this far apart (m along the band's middle). */
  webM: 190,
  /** Avenues at the ends of an open arc stand at least this far from the next one; a closer end is cut back to it. */
  endSepDeg: 25,
  /** Two map roads this close on the ring share one junction. */
  snapDeg: 4,
  /** The built-up edge lies this far outside the outermost ring (m). */
  edgeOutM: 10,
} as const;

/** The city proper of a big capital (generated maps, Two Wings Plain): inside the 2nd ring, as before the 3rd and 4th. */
export const CAPITAL_CITY_R = 190;
/** Houses at most: in the city, and in the suburbs outside it. */
export const CAPITAL_HOUSES = { city: 150, suburb: 245 } as const;

/** What the rest of the game reads of a capital's network (CityDef.ring); the roads themselves are MapDef.roads. */
export interface CapitalRing {
  /** Centre lines of the rings there are, inside outward: the farthest each runs from the HQ (m). */
  readonly ringsM: readonly number[];
  /** The radius of each ring every probeDeg from the way forward (m; 0: a gap). */
  readonly radiiM: readonly (readonly number[])[];
  /** The outermost one. */
  readonly outerM: number;
  /** Where the avenues meet it (an open one's gaps: the ring inside), by bearing: the units come out there. `main`: a road of the map comes in there. */
  readonly gates: readonly RingGate[];
  /** Why the outermost ring is an open arc (null: it is closed). */
  readonly open: 'edge' | 'ground' | null;
}
export interface RingGate { readonly at: V2; readonly out: V2; readonly main: boolean }

/** THE measure of a capital's size: the edge of what is built up. `town`: its settlement's own radius, for one without rings. */
export const capitalEdgeM = (c: { readonly ring?: CapitalRing }, town: number): number => (c.ring ? Math.max(town, c.ring.outerM + CAPITAL_ROADS.edgeOutM) : town);

/** Radius of ring `k` of a capital at `bearing` (rad, of the map; m; 0: a gap). */
export function ringRadiusM(c: { readonly ring?: CapitalRing; readonly forwardDeg: number }, k: number, bearing: number): number {
  const rad = c.ring?.radiiM[k];
  if (!rad) return 0;
  const n = rad.length;
  const x = ((((bearing / DEG - c.forwardDeg) / CAPITAL_ROADS.probeDeg) % n) + n) % n;
  const a = rad[Math.floor(x) % n];
  const b = rad[(Math.floor(x) + 1) % n];
  return a > 0 && b > 0 ? a + (b - a) * (x - Math.floor(x)) : 0;
}

export interface CapitalGround {
  readonly width: number;
  readonly depth: number;
  wet(p: V2): boolean;
  slopeDeg(p: V2): number;
  /** A 3rd or 4th ring keeps off here (a settlement, the next capital's ground); absent: nowhere. */
  readonly taken?: (p: V2) => boolean;
  /** `turn` -1: the mirrored picture of the same seed. */
  readonly grown?: { readonly seed: number; readonly turn: 1 | -1 };
}

export interface CapitalPlan { readonly roads: V2[][]; readonly ring: CapitalRing | null }

const R = CAPITAL_ROADS;
const N = 360 / R.probeDeg;

/** A ring by bearing from the way forward: its radius at each probe (0: no road there). */
class Ring {
  readonly rad: Float64Array;
  constructor(readonly hq: V2, readonly fwd: number, most: number, least: number, ok: (p: V2) => boolean, wander: (off: number) => number = () => 1) {
    this.rad = new Float64Array(N);
    const good = (k: number, r: number): boolean => ok(this.point(k * R.probeDeg * DEG, r));
    // (reckoned as a share of the radius the ring would have there: only where it gives way does it leave its own course)
    const course = Float64Array.from({ length: N }, (_, k) => most * wander(k * R.probeDeg * DEG));
    for (let k = 0; k < N; k++) for (let r = course[k]; r >= Math.min(least, course[k]) && this.rad[k] === 0; r -= R.giveM) if (good(k, r)) this.rad[k] = r;
    // Eased: no kink where it gives way. A place that is no good at the eased radius is a gap.
    for (let changed = true; changed;) {
      changed = false;
      for (let k = 0; k < N; k++) for (const q of [(k + 1) % N, (k + N - 1) % N]) {
        const r = this.rad[q] + course[k] - course[q] + R.easeM;
        if (this.rad[k] === 0 || this.rad[q] === 0 || this.rad[k] <= r + 1e-9) continue;
        this.rad[k] = good(k, r) ? r : 0;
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

  get roundDeg(): number { return this.arcs().reduce((n, [a, b]) => n + (b - a) / DEG, 0); }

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
    const step = Math.min(10, 180 / Math.ceil((Math.PI * Math.max(...this.rad)) / R.sideM)) * DEG;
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

/** An avenue: bearing, the first and last ring it touches (from -1: the HQ). */
interface Spoke { readonly off: number; readonly main: boolean; readonly from: number; to: number }

/** `road` without what lies inside `edge` (the outermost ring on that bearing, 0: none): the pieces outside, each cut end on it. */
function outside(road: readonly V2[], hq: V2, edge: (p: V2) => number): { pts: V2[]; cut: (0 | 1)[] }[] {
  const inside = (p: V2): boolean => dist(p, hq) < edge(p);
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
  const ok = (p: V2): boolean => onMap(p) && !g.wet(p) && g.slopeDeg(p) <= R.maxSlopeDeg;
  const fwd = forwardDeg * DEG;
  // Three waves round the circle, their phases from the seed: -1 .. 1.
  const rng = new Rng(g.grown?.seed ?? 1);
  const phase = Array.from({ length: 16 }, () => rng.next() * 2 * Math.PI);
  const wave = (k: number, off: number): number => (g.grown ? 0.5 * Math.sin(2 * off * g.grown.turn + phase[k]) + 0.33 * Math.sin(3 * off * g.grown.turn + phase[k + 4]) + 0.17 * Math.sin(5 * off * g.grown.turn + phase[k + 8]) : 0);
  const rings: Ring[] = [];
  R.ringsM.forEach((most, k) => {
    const m = k === 0 && townR < R.bigTownM ? townR + R.smallTownGapM : most;
    if (k > 1 && rings.length < k) return;
    const ring = new Ring(hq, fwd, m, k === 0 ? m : R.leastM[k], k > 1 && g.taken ? (p) => ok(p) && !g.taken!(p) : ok, k > 1 ? (off) => 1 + R.wander * wave(k, off) : undefined);
    if (k > 1 ? ring.at(0) > 0 && ring.roundDeg >= R.minRoundDeg : k === 0 || ring.arcs().length > 0) rings.push(ring);
  });
  if (rings.length < 2) return { roads: roads.map((l) => l), ring: null };
  const last = rings.length - 1;
  /** The outermost ring at `off`, or -1. */
  const outAt = (off: number): number => { for (let k = last; k >= 1; k--) if (rings[k].at(off) > 0) return k; return -1; };
  const point = (off: number, r: number): V2 => rings[0].point(off, r);
  const offOf = (p: V2): number => rings[0].offOf(p);

  // 1. The roads of the map, cut at the outermost ring.
  const pieces = roads.flatMap((l) => outside(l, hq, (p) => { const o = offOf(p); const k = outAt(o); return k < 0 ? 0 : rings[k].at(o); }));
  const crossings: { off: number; ring: number }[] = [];
  for (const p of pieces) for (const e of p.cut) {
    const at = e === 0 ? p.pts[0] : p.pts[p.pts.length - 1];
    const off = offOf(at);
    const k = outAt(off);
    if (k < 0 || Math.abs(dist(at, hq) - rings[k].at(off)) > 3) continue; // (it came in through a gap of the arc: it ends on the avenue there)
    const near = crossings.find((c) => c.ring === k && Math.abs(angleDiff(c.off, off)) < R.snapDeg * DEG)?.off;
    if (near === undefined) crossings.push({ off, ring: k });
    const j = point(near ?? off, rings[k].at(near ?? off));
    if (e === 0) p.pts[0] = j; else p.pts[p.pts.length - 1] = j;
  }

  // 2. The avenues. The main ones first: straight from the HQ to where a road of the map comes in.
  const clear = (off: number, from: number, to: number): boolean => {
    for (let r = from; r <= to; r += R.giveM) if (!ok(point(off, r))) return false;
    return true;
  };
  const spokes: Spoke[] = [];
  const far = (off: number, deg: number, k: number): boolean => spokes.every((s) => s.to < k || Math.abs(angleDiff(s.off, off)) >= deg * DEG - 1e-9);
  for (const c of [...crossings].sort((a, b) => Math.abs(a.off) - Math.abs(b.off) || a.off - b.off)) if (far(c.off, R.mainSepDeg, 0) && clear(c.off, 0, rings[c.ring].at(c.off))) spokes.push({ off: c.off, main: true, from: -1, to: c.ring });
  if (spokes.length === 0) {
    const arcs = rings[1].arcs();
    const arc = arcs.find(([a, b]) => a <= 0 && b >= 0) ?? arcs[0];
    spokes.push({ off: Math.max(arc[0], Math.min(arc[1], 0)), main: true, from: -1, to: 1 });
  }
  const lines: V2[][] = [];
  /** An avenue from ring k (or the nearest ring inside it on that bearing) out to ring k + 1. */
  const add = (off: number, k: number): void => {
    let from = k;
    while (from > 0 && rings[from].at(off) === 0) from--;
    if (rings[k + 1].at(off) > 0 && clear(off, rings[from].at(off), rings[k + 1].at(off))) spokes.push({ off, main: false, from, to: k + 1 });
  };
  const turn = 2 * Math.PI;
  for (let k = 1; k <= last; k++) {
    const ring = rings[k];
    // The avenues of the band inside run on.
    for (const s of spokes) if (s.to === k - 1 && ring.at(s.off) > 0 && clear(s.off, rings[k - 1].at(s.off), ring.at(s.off))) s.to = k;
    const wide = R.webM / ((R.ringsM[k - 1] + R.ringsM[k]) / 2);
    for (const [a, b] of ring.arcs()) {
      const closed = b - a > turn - 1e-6;
      if (!closed) for (const e of [a, b]) if (far(e, R.endSepDeg, k)) add(e, k - 1);
      const on = (os: readonly number[]): number[] => os.flatMap((o) => [o - turn, o, o + turn]).filter((o) => o >= a - 1e-9 && o <= b + 1e-9).sort((p, q) => p - q);
      const mine = (): number[] => on(spokes.filter((s) => s.to >= k).map((s) => s.off));
      // A road of the map that comes in here goes on to the ring inside, where it stands well clear of the avenues there are.
      if (k > 1) for (const c of crossings) if (c.ring === k && far(c.off, (wide / DEG) * 0.45, k)) add(c.off, k - 1);
      const stand = mine();
      if (stand.length === 0) add((a + b) / 2, k - 1);
      const pairs = stand.slice(1).map((o, i) => [stand[i], o]);
      if (closed && stand.length > 0) pairs.push([stand[stand.length - 1], stand[0] + turn]);
      for (const [p, q] of pairs) {
        const n = k > 1 ? Math.round((q - p) / wide + 0.15) : q - p > R.gapDeg * DEG ? Math.ceil((q - p) / (R.fillDeg * DEG) - 1e-9) : 1;
        for (let i = 1; i < n; i++) add(angleDiff(0, p + ((q - p) * i) / n), k - 1);
      }
    }
  }
  // 3. The rings, a vertex at every junction; the loose end of an arc is cut back to its last one. An arc that only one
  //    avenue reaches is no ring: the avenue ends a ring earlier, unless a road of the map comes in there.
  for (let k = last; k > 0; k--) for (const [a, b] of rings[k].arcs()) {
    const on = (o: number): boolean => [o - turn, o, o + turn].some((q) => q >= a - 1e-9 && q <= b + 1e-9);
    const mine = spokes.filter((s) => s.to >= k && on(s.off));
    if (mine.length === 1 && mine[0].to === k && !crossings.some((c) => c.ring === k && on(c.off))) mine[0].to = k - 1;
  }
  for (let i = spokes.length - 1; i >= 0; i--) if (spokes[i].to <= spokes[i].from) spokes.splice(i, 1);
  rings.forEach((ring, k) => {
    for (const [a, b] of ring.arcs()) {
      const at = [...spokes.filter((s) => s.from <= k && s.to >= k), ...crossings.filter((c) => c.ring === k)].map((s) => s.off)
        .flatMap((o) => [o - turn, o, o + turn]).filter((o) => o >= a - 1e-9 && o <= b + 1e-9).sort((p, q) => p - q);
      if (b - a > turn - 1e-6) lines.push(ring.line(a, b, at));
      else if (at.length > 1) lines.push(ring.line(at[0], at[at.length - 1], at));
    }
  });
  /** The two bends of an avenue between ring k - 1 and ring k; none where the ground is not good for them. */
  const bent = (off: number, k: number): V2[] => {
    const r0 = rings[k - 1].at(off);
    const r1 = rings[k].at(off);
    if (!g.grown || r0 === 0) return [];
    const aside = R.bendM * g.grown.turn * Math.sin(7 * off * g.grown.turn + phase[12 + k % 4]);
    const mid = [1 / 3, 2 / 3].map((u) => { const r = r0 + (r1 - r0) * u; return point(off + aside / r, r); });
    return mid.every(ok) ? mid : [];
  };
  for (const s of spokes) lines.push([...(s.from < 0 ? [hq] : []), ...rings.flatMap((ring, k) => (k >= Math.max(0, s.from) && k <= s.to && ring.at(s.off) > 0 ? [...(k > 1 && k > s.from ? bent(s.off, k) : []), point(s.off, ring.at(s.off))] : []))]);

  // (an open arc: where it is missing, the avenue's end at the ring inside it is the way out)
  const gates: RingGate[] = spokes.filter((s) => s.to === outAt(s.off)).sort((p, q) => p.off - q.off).map((s) => {
    const o = point(s.off, 1);
    return { at: point(s.off, rings[s.to].at(s.off)), out: { x: o.x - hq.x, z: o.z - hq.z }, main: s.main };
  });
  const edge = rings[last].rad.some((r, k) => r === 0 && !onMap(point(k * R.probeDeg * DEG, R.leastM[last])));
  const radiiM = rings.map((ring) => [...ring.rad].map((r) => Math.round(r * 10) / 10));
  const ringsM = radiiM.map((r) => Math.max(...r));
  return { roads: [...pieces.map((p) => p.pts), ...lines.filter((l) => l.length > 1)], ring: { ringsM, radiiM, outerM: ringsM[last], gates, open: rings[last].closed ? null : edge ? 'edge' : 'ground' } };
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
