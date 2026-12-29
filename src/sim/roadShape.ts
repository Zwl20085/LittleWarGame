import { segDist } from './roadnet';
import type { RiverDef } from './mapdef';
import { crossingsS, pointAtS, widthAtS } from './riverProfile';
import { DEG, dist, headingTo, type V2 } from './vec';

/**
 * 6.3 the roads of a generated map as one network. Each road is routed on its own (mapgen.ts: a coarse grid, one path per
 * pair of places), so they came as staircases of 45 degree turns, two of them ran side by side to the same village, and a
 * town's streets lay at an angle of their own that no road met. Here, before the capitals and the railways are laid:
 *
 * 1. the staircases are pulled straight where the ground allows it;
 * 2. a town's grid is turned to meet its roads, and each road enters it along a street;
 * 3. bends are rounded;
 * 4. a road that runs beside an earlier one joins it;
 * 5. where two bridges would lie on each other, both roads cross on the one.
 *
 * Near water nothing is moved: the bridges stay where the routes crossed (of two at one place one is left). Pure geometry, no RNG.
 */
export const ROAD_SHAPE = {
  /** A road's end this near the middle of a place (m) belongs to it. */
  placeM: 14,
  /** A straight stretch may leave the routed way by this much (m). */
  pullM: 30,
  /** A road beside an earlier one, no farther off and heading the same way within so many degrees, joins it, if for this long at least (m). */
  besideM: 36,
  besideDeg: 38,
  leastM: 40,
  /** It bends over to the other one within this (m). */
  joinM: 32,
  /** Closer to water than this (m) a road stays as routed. */
  waterM: 44,
  /** A bend is rounded over this much of the road either side of it (m). */
  bendM: 34,
  /** A road leaves the open country for a street this far outside a town (m). */
  gateM: 34,
  sampleM: 6,
  /** Bridges whose middle lines come closer than this lie on each other (m, two half decks); a bridge reaches this far past the water on either bank (m, terrain.ts). */
  deckM: 8,
  deckPastM: 7,
  /** Crossings closer than this get one bridge anyway (m, terrain.ts). */
  oneBridgeM: 10,
  /** A road that gives up its bridge for another one turns off to it at most this far from the bank (m). */
  toBridgeM: 90,
} as const;

/** From house front to house front across a street of a town or city (m; a column passes and a tank turns in it), and the width of a block. */
export const TOWN_STREET_M = 36;
export const townBlockM = (kind: 'town' | 'city'): number => (kind === 'town' ? 46 : 52);

/**
 * The street lines of a town of radius `r` on its grid: both ways at each of `at` (m from its middle, which is a crossing), out
 * to `reach` from the middle (a street at the very edge has houses on one side only: the paving ends before it).
 */
export function streetLines(r: number, block: number, street: number): { readonly cell: number; readonly reach: number; readonly at: readonly number[] } {
  const cell = block + street;
  const last = Math.floor(r / cell) * cell;
  const reach = last > r * 0.8 ? last - 8 : r * 0.97;
  const at: number[] = [];
  for (let k = -Math.floor(r / cell) - 1; k <= Math.floor(r / cell) + 1; k++) if (Math.abs(k * cell) < reach - 8) at.push(k * cell);
  return { cell, reach, at };
}

export interface RoadPlace { readonly x: number; readonly z: number; readonly r: number; readonly kind: 'village' | 'town' | 'city' }

export interface RoadGround {
  /** A road may be laid here (dry, not too steep, off the shore). */
  ok(p: V2): boolean;
  /** Distance to the nearest river's water (m). */
  water(p: V2): number;
  readonly rivers: readonly RiverDef[];
}

const S = ROAD_SHAPE;

const along = (a: V2, b: V2, t: number): V2 => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });

function lineOk(a: V2, b: V2, g: RoadGround): boolean {
  const n = Math.max(1, Math.ceil(dist(a, b) / S.sampleM));
  for (let k = 0; k <= n; k++) if (!g.ok(along(a, b, k / n))) return false;
  return true;
}

/** Points every sampleM along a line, its vertices among them. */
function sampled(line: readonly V2[]): V2[] {
  const out: V2[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const n = Math.max(1, Math.ceil(dist(line[i - 1], line[i]) / S.sampleM));
    for (let k = 1; k <= n; k++) out.push(k === n ? line[i] : along(line[i - 1], line[i], k / n));
  }
  return out;
}

/** 1. The routed way with its staircases pulled straight. */
function pulled(line: readonly V2[], g: RoadGround): V2[] {
  const rec = (pts: readonly V2[]): V2[] => {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (pts.length < 3) return [a, b];
    let far = 0;
    let at = 1;
    let wet = false;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = segDist(pts[i], a, b);
      if (d > far) { far = d; at = i; }
      wet ||= g.water(pts[i]) < S.waterM;
    }
    if (far < 0.5 || (far <= S.pullM && !wet && lineOk(a, b, g))) return [a, b];
    return [...rec(pts.slice(0, at + 1)).slice(0, -1), ...rec(pts.slice(at))];
  };
  return rec(sampled(line));
}

/** The way from `c` (outside the town or at its edge) to its middle along a street of the grid at `ang`; null: no street can be reached. */
function byStreet(c: V2, from: V2, t: RoadPlace, ang: number, g: RoadGround): { pts: V2[]; cost: number } | null {
  const grid = streetLines(t.r, townBlockM(t.kind as 'town' | 'city'), TOWN_STREET_M);
  const cs = Math.cos(ang);
  const sn = Math.sin(ang);
  const world = (u: number, v: number): V2 => ({ x: t.x + u * cs - v * sn, z: t.z + u * sn + v * cs });
  const cu = (c.x - t.x) * cs + (c.z - t.z) * sn;
  const cv = -(c.x - t.x) * sn + (c.z - t.z) * cs;
  const come = headingTo(from, c);
  let best: { pts: V2[]; cost: number } | null = null;
  for (const turned of [false, true]) for (const u of grid.at) {
    const end = Math.sqrt(grid.reach * grid.reach - u * u);
    const [a, b] = turned ? [cv, cu] : [cu, cv]; // (a: across this street, b: along it)
    const put = (across: number, along: number): V2 => (turned ? world(along, across) : world(across, along));
    // Onto the street's end, or, for a road that comes in over a bridge at the town's edge, onto it where it stands nearest.
    for (const v of [Math.max(-end, Math.min(end, b)), end, -end]) {
      const e = put(u, v);
      const pts = [c, e, ...(u !== 0 && Math.abs(v) > 1 ? [put(u, 0)] : []), { x: t.x, z: t.z }].filter((p, i, l) => i === 0 || dist(p, l[i - 1]) > 1);
      const turnAt = (h: number, p: V2, q: V2): number => (dist(p, q) < 1 ? 0 : 1 - Math.cos(headingTo(p, q) - h));
      const in1 = dist(c, e) < 1 ? come : headingTo(c, e);
      const cost = dist(c, e) + Math.abs(a - u) * 0.3 + 45 * turnAt(come, c, e) + 45 * turnAt(in1, e, pts[Math.min(pts.length - 1, pts.findIndex((p) => dist(p, e) < 0.01) + 1)]) + Math.abs(u) * 0.2;
      if (cost < (best?.cost ?? Infinity) && pts.every((p, i) => i === 0 || lineOk(pts[i - 1], p, g))) best = { pts, cost };
    }
  }
  return best;
}

/** Where `line` lies within gateM of town `t`: runs of its samples, each with the sample nearest the middle. */
function runsIn(line: readonly V2[], t: RoadPlace): { a: number; b: number; mid: number }[] {
  const out: { a: number; b: number; mid: number }[] = [];
  for (let i = 0; i < line.length; i++) {
    if (dist(line[i], t) > t.r + S.gateM) continue;
    const a = i;
    while (i + 1 < line.length && dist(line[i + 1], t) <= t.r + S.gateM) i++;
    let mid = a;
    for (let k = a; k <= i; k++) if (dist(line[k], t) < dist(line[mid], t)) mid = k;
    out.push({ a, b: i, mid });
  }
  return out;
}

/** The place where a road coming in (samples from its last one outside to the one nearest the middle) may leave its routed way: past the last water. */
function gate(way: readonly V2[], g: RoadGround): number {
  let k = 0;
  way.forEach((p, i) => { if (g.water(p) < S.waterM / 2) k = i + 1; });
  return k;
}

/** 2. The grid angle of town `t` that its roads meet best, and the roads led in along its streets. */
function enter(lines: V2[][], t: RoadPlace, g: RoadGround): number {
  const ways: { line: number; way: V2[]; k: number }[] = [];
  const parts = lines.map((l) => sampled(l));
  const runs = parts.map((l) => runsIn(l, t).filter((r) => dist(l[r.mid], t) < t.r * 0.75));
  runs.forEach((rs, line) => {
    for (const r of rs) for (const way of [parts[line].slice(Math.max(0, r.a - 1), r.mid + 1), parts[line].slice(r.mid, r.b + 2).reverse()]) {
      const k = gate(way, g);
      if (way.length > 2 && dist(way[0], t) > t.r && k < way.length - 1) ways.push({ line, way, k });
    }
  });
  let ang = 0;
  let least = Infinity;
  for (let d = 0; d < 90; d += 3) {
    const cost = ways.reduce((s, w) => s + (byStreet(w.way[w.k], w.way[Math.max(0, w.k - 1)], t, d * DEG, g)?.cost ?? 400), 0);
    if (cost < least - 1e-9) { least = cost; ang = d * DEG; }
  }
  runs.forEach((rs, line) => {
    if (rs.length === 0) return;
    const l = parts[line];
    const out: V2[] = [];
    let done = 0;
    const led = (way: V2[]): V2[] => {
      const k = gate(way, g);
      const s = dist(way[0], t) > t.r && k < way.length - 1 ? byStreet(way[k], way[Math.max(0, k - 1)], t, ang, g) : null;
      return s ? [...way.slice(0, k), ...s.pts] : way;
    };
    for (const r of rs) {
      out.push(...l.slice(done, Math.max(done, r.a - 1)));
      const i0 = Math.max(done, r.a - 1);
      const inward = r.mid > i0 ? led(l.slice(i0, r.mid + 1)) : [l[r.mid]];
      const end = Math.min(l.length, r.b + 2);
      const outward = end - 1 > r.mid ? led(l.slice(r.mid, end).reverse()).reverse() : [l[r.mid]];
      out.push(...inward, ...outward);
      done = end;
    }
    out.push(...l.slice(done));
    lines[line] = thinned(out);
  });
  return ang;
}

/** Without points that say nothing: repeated, or on the straight between their neighbours. */
function thinned(line: readonly V2[]): V2[] {
  const out: V2[] = [];
  for (const p of line) {
    if (out.length > 0 && dist(out[out.length - 1], p) < 0.5) continue;
    while (out.length > 1 && segDist(out[out.length - 1], out[out.length - 2], p) < 0.05) out.pop();
    out.push(p);
  }
  if (out.length === 1) out.push(line[line.length - 1]);
  return out;
}

/** 3. Bends rounded, but for those near water and the street corners inside a town. */
function rounded(line: readonly V2[], towns: readonly RoadPlace[], g: RoadGround): V2[] {
  const out: V2[] = [line[0]];
  for (let i = 1; i + 1 < line.length; i++) {
    const [a, p, b] = [line[i - 1], line[i], line[i + 1]];
    const turn = Math.abs(Math.cos(headingTo(a, p)) * Math.sin(headingTo(p, b)) - Math.sin(headingTo(a, p)) * Math.cos(headingTo(p, b)));
    const r = Math.min(S.bendM, dist(a, p) * 0.48, dist(p, b) * 0.48);
    if (turn < 0.05 || r < 4 || g.water(p) < S.waterM || towns.some((t) => dist(t, p) < t.r * 0.9)) { out.push(p); continue; }
    const p0 = along(p, a, r / dist(a, p));
    const p2 = along(p, b, r / dist(p, b));
    const n = Math.max(2, Math.ceil((turn * r) / 8));
    for (let k = 0; k <= n; k++) out.push(along(along(p0, p, k / n), along(p, p2, k / n), k / n));
  }
  out.push(line[line.length - 1]);
  return out;
}

interface Seg { readonly a: V2; readonly b: V2 }

/** The segments of the roads laid so far, by place. */
class Laid {
  private readonly cells = new Map<number, Seg[]>();
  private static readonly CELL = 80;
  private key(i: number, j: number): number { return i * 4096 + j; }

  add(line: readonly V2[]): void {
    for (let i = 1; i < line.length; i++) {
      const s = { a: line[i - 1], b: line[i] };
      const C = Laid.CELL;
      const box = (p: number, q: number): [number, number] => [Math.floor((Math.min(p, q) - S.besideM) / C), Math.floor((Math.max(p, q) + S.besideM) / C)];
      const [x0, x1] = box(s.a.x, s.b.x);
      const [z0, z1] = box(s.a.z, s.b.z);
      for (let j = z0; j <= z1; j++) for (let k = x0; k <= x1; k++) {
        const list = this.cells.get(this.key(k, j));
        if (list) list.push(s); else this.cells.set(this.key(k, j), [s]);
      }
    }
  }

  /** The nearest point of a road that runs beside `p` heading `h`, or null. */
  beside(p: V2, h: number): V2 | null {
    let best: V2 | null = null;
    let least: number = S.besideM;
    for (const { a, b } of this.cells.get(this.key(Math.floor(p.x / Laid.CELL), Math.floor(p.z / Laid.CELL))) ?? []) {
      if (Math.abs(Math.sin(headingTo(a, b) - h)) > Math.sin(S.besideDeg * DEG)) continue;
      const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2 || 1;
      const q = along(a, b, Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2)));
      if (dist(p, q) < least) { least = dist(p, q); best = q; }
    }
    return best;
  }
}

/** 4. What is left of `line` where it does not run beside a road laid before it; each cut end bends over to that road. */
function joined(line: readonly V2[], laid: Laid, g: RoadGround): V2[][] {
  const pts = sampled(line);
  const n = pts.length;
  const near = pts.map((p, i) => {
    const q = laid.beside(p, headingTo(pts[Math.max(0, i - 1)], pts[Math.min(n - 1, i + 1)]));
    return q;
  });
  const runs: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!near[i]) continue;
    const a = i;
    while (i + 1 < n && near[i + 1]) i++;
    const prev = runs[runs.length - 1];
    if (prev && (a - prev[1]) * S.sampleM < 24) prev[1] = i; else runs.push([a, i]);
  }
  // (over a river side by side: one bridge does; but a road that is beside the other on one bank only crosses by itself)
  const dry = (i: number): boolean => g.water(pts[i]) >= S.waterM / 2 && near[i] !== null;
  for (const run of runs) {
    while (run[0] < run[1] && run[0] > 0 && !dry(run[0])) run[0]++;
    while (run[1] > run[0] && run[1] < n - 1 && !dry(run[1])) run[1]--;
  }
  const keep = runs.filter(([a, b]) => (b - a) * S.sampleM >= S.leastM || (a === 0 && b === n - 1));
  if (keep.length === 0) return [[...line]];
  const out: V2[][] = [];
  const over = Math.round(S.joinM / S.sampleM);
  /** The way over from sample i to the road beside it, some way on in direction `d`. */
  const across = (i: number, d: 1 | -1, last: number): V2[] => {
    if (dist(pts[i], near[i] ?? pts[i]) < 1 && near[i]) return [];
    for (let k = over; k >= 0; k--) {
      const j = i + d * k;
      const q = d > 0 ? (j <= last ? near[j] : null) : (j >= last ? near[j] : null);
      if (q && lineOk(pts[i], q, g)) return [q];
    }
    return near[i] ? [near[i]!] : [];
  };
  let from = 0;
  let lead: V2[] = [];
  keep.forEach(([a, b], k) => {
    const piece = [...lead, ...pts.slice(from, a + 1), ...across(a, 1, b)];
    if (piece.length > 1) out.push(piece);
    from = b;
    lead = across(b, -1, a).reverse();
    if (k === keep.length - 1) out.push([...lead, ...pts.slice(b)]);
  });
  return out.map(thinned).filter((l) => l.length > 1 && dist(l[0], l[l.length - 1]) > 1);
}

/**
 * The samples of a road either side of its crossing nearest `at`, each from its first one with room for a road.
 * Empty: the road ends in the water or beside it. null: it goes on for long, with no room anywhere.
 */
function banks(line: readonly V2[], at: V2, g: RoadGround): [V2[], V2[]] | null {
  const pts = sampled(line);
  let mid = 0;
  pts.forEach((p, i) => { if (dist(p, at) < dist(pts[mid], at)) mid = i; });
  let a = mid;
  let b = mid;
  while (a >= 0 && !g.ok(pts[a])) a--;
  while (b < pts.length && !g.ok(pts[b])) b++;
  const far = S.toBridgeM / S.sampleM;
  if ((a < 0 && mid > far) || (b === pts.length && b - mid > far)) return null;
  return [pts.slice(0, a + 1).reverse(), pts.slice(b)];
}

/** Whether a road that ends at `p` ends in the middle of a place. */
const atPlace = (p: V2, places: readonly RoadPlace[]): boolean => places.some((t) => dist(p, t) < S.placeM);

/** The way from one road (its samples from the bank on) to another one on the same bank: the shortest detour with room for a road, that leaves out no place; null: none. */
function ontoOther(own: readonly V2[], its: readonly V2[], places: readonly RoadPlace[], g: RoadGround): V2[] | null {
  const place = own.findIndex((p) => atPlace(p, places));
  const last = place < 0 ? own.length - 1 : place;
  const far = Math.round(S.toBridgeM / S.sampleM);
  for (let n = 0; n <= far; n++) for (let k = 0; k <= n; k++) {
    if (n - k <= last && k < its.length && lineOk(own[n - k], its[k], g)) return thinned([its[k], ...own.slice(n - k)]);
  }
  return null;
}

/** The ends of the bridge that `line` gets where it crosses `river` at `s` (as terrain.ts builds it). */
function deck(line: readonly V2[], river: RiverDef, s: number): [V2, V2] {
  const at = pointAtS(river, s) as V2;
  let k = 1;
  for (let i = 1; i < line.length; i++) if (segDist(at, line[i - 1], line[i]) < segDist(at, line[k - 1], line[k])) k = i;
  const h = headingTo(line[k - 1], line[k]);
  const half = widthAtS(river, s) / 2 + S.deckPastM;
  return [{ x: at.x - Math.cos(h) * half, z: at.z - Math.sin(h) * half }, { x: at.x + Math.cos(h) * half, z: at.z + Math.sin(h) * half }];
}

/** Whether two decks lie on each other (the bridges of one and the same crossing are one already: terrain.ts). */
function onEachOther([a, b]: readonly [V2, V2], [c, d]: readonly [V2, V2]): boolean {
  const side = (p: V2, q: V2, r: V2): number => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  return Math.min(segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b)) < S.deckM;
}

/** Whether a part cut off at a bridge still leads somewhere: far enough, or to a place or a third road. */
function leads(part: readonly V2[], before: readonly V2[][], places: readonly RoadPlace[]): boolean {
  const end = part[part.length - 1];
  let m = 0;
  for (let i = 1; i < part.length; i++) m += dist(part[i - 1], part[i]);
  return m >= S.leastM || atPlace(end, places) || (m > 1 && before.some((l) => l.some((p, i) => i > 0 && segDist(end, l[i - 1], p) < S.deckM)));
}

/** 5. `line` without its own bridge where an earlier road has one that it would lie on: the two parts end on that road, either side of the water. */
function overOneBridge(line: V2[], before: readonly V2[][], places: readonly RoadPlace[], g: RoadGround): V2[][] {
  for (const river of g.rivers) for (const s of crossingsS(river, [line])) {
    const here = pointAtS(river, s) as V2;
    for (const other of before) for (const q of crossingsS(river, [other])) {
      const there = pointAtS(river, q) as V2;
      if (dist(here, there) < S.oneBridgeM || !onEachOther(deck(line, river, s), deck(other, river, q))) continue;
      const own = banks(line, here, g);
      const its = banks(other, there, g);
      if (own === null || its === null || its[0].length === 0 || its[1].length === 0) continue;
      const mine = own.find((o) => o.length > 0);
      if (!mine) continue;
      if ((dist(mine[0], its[0][0]) > dist(mine[0], its[1][0])) === (mine === own[0])) its.reverse();
      // (a road that ends at the water's edge beside the other one: that one goes on from there)
      const parts = own.map((o, k) => (o.length > 0 ? ontoOther(o, its[k], places, g) : []));
      if (parts.some((part) => part === null)) continue;
      return parts.filter((part): part is V2[] => part !== null && part.length > 1 && leads(part, before.filter((l) => l !== other), places)).flatMap((part) => overOneBridge(part, before, places, g));
    }
  }
  return [line];
}

export function shapeRoads(roads: readonly (readonly V2[])[], places: readonly RoadPlace[], g: RoadGround): { readonly roads: V2[][]; readonly streetAng: readonly (number | undefined)[] } {
  // (the routing grid ends a road up to half a cell from the middle of its place)
  const middle = (p: V2): V2 => { const t = places.find((q) => dist(p, q) < S.placeM); return t ? { x: t.x, z: t.z } : p; };
  const lines = roads.map((l) => pulled(l.map((p, i) => (i === 0 || i === l.length - 1 ? middle(p) : p)), g));
  const towns = places.filter((t) => t.kind !== 'village');
  const streetAng = places.map((t) => (t.kind === 'village' ? undefined : enter(lines, t, g)));
  const laid = new Laid();
  const out: V2[][] = [];
  const same = (a: readonly V2[], b: readonly V2[]): boolean => a.length === b.length && a.every((p, i) => p.x === b[i].x && p.z === b[i].z);
  // (a road asked for twice is laid once: mapgen.ts can ask for the same way out of a pocket again)
  for (const l of lines.filter((l, i) => lines.findIndex((o) => same(o, l)) === i)) for (const p of joined(rounded(thinned(l), towns, g), laid, g)) {
    for (const piece of overOneBridge(rounded(p, towns, g), out, places, g)) {
      out.push(piece);
      laid.add(piece);
    }
  }
  return { roads: out, streetAng };
}
