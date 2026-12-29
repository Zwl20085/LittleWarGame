import { offStrip, STRIP } from './airstrip';
import { CAPITAL_CITY_R, CAPITAL_HOUSES, CAPITAL_ROADS, offRoadBearing, ringRadiusM } from './capitalRoads';
import { footprintPoints, rectsClear } from './countrysideField';
import type { CityDef, MapDef, TownDef } from './mapdef';
import { Rng } from './rng';
import { segDist } from './roadnet';
import { Ground, type Building, type BuildingKind } from './terrain';
import { angleDiff, DEG, type V2 } from './vec';

/**
 * 6.0 the houses of a capital with ring roads (capitalRoads.ts), and the farmsteads outside its outer ring.
 *
 * The town is built round its roads, not on a grid of narrow streets: short terraces front the avenues and the rings, one
 * or two more rows stand between them, and between any two terraces lies a yard a column can pass (`yardM`). The skyline
 * is the old one: a church on the square, seven towers, tall blocks in the core. About two thirds of the houses there were.
 *
 * Outside the outer ring farmsteads stand where the avenues meet it: cover for infantry between the bunkers of the
 * perimeter, and never in front of one.
 */
export const CAPITAL_TOWN = {
  /** No wall nearer to the middle of a road (16 m wide) than this. */
  roadClearM: 10.5,
  /** The rows between the rings and in the core: how far from the HQ their fronts stand. */
  rowsM: [48, 62, 124, 141] as readonly number[],
  /** Between two terraces, or a terrace and a landmark. */
  yardM: 8.5,
  /** Houses of one terrace, and the gap after it along the road. */
  runN: [3, 5] as const,
  runGapM: [9, 18] as const,
  houseW: [8, 10.5] as const,
  houseD: [8, 11] as const,
  /** Tall blocks within this share of the radius. */
  coreShare: 0.5,
  /** A terrace is built with this chance at the middle and at the edge. */
  runP: [1, 0.8] as const,
  towers: 7,
  squareM: 13,
} as const;

/**
 * The suburbs, between the 2nd ring and the 3rd and between the 3rd and the 4th: along the avenues and rings, and in a row or
 * two between them (`rowsAt`, share of the band's width). Looser from band to band: short terraces with yards, then single houses in garden plots with
 * a barn or a small works among them. Nothing stands in front of a bunker of the perimeter (masksPerimeter), and here and
 * there a green is left open, a church at some of them.
 */
export const SUBURBS = [
  { ring: 2, rowsAt: [0.2, 0.5], runN: [2, 4], runGapM: [12, 24], runP: 0.85, blockP: 0.12, worksP: 0.05, barnP: 0, houseW: [8, 10.5], houseD: [8, 10.5], houseH: [5.5, 8.5], setBackM: 0.2, greens: 2, share: 0.55 },
  { ring: 3, rowsAt: [0.39, 0.62], runN: [1, 2], runGapM: [20, 42], runP: 0.62, blockP: 0, worksP: 0.06, barnP: 0.2, houseW: [8.5, 12], houseD: [7, 9.5], houseH: [4.5, 7], setBackM: 3, greens: 4, share: 1 },
] as const;
/** A green: its radius, and the room kept to the road (m). */
const GREEN = { r: [17, 24], roadM: 9, churchP: 0.45 } as const;

/** The settlement in the middle of a city's ring roads, if it has them. */
export const ringedCity = (def: MapDef, t: { readonly x: number; readonly z: number }): CityDef | null =>
  def.cities.find((c) => c.ring && Math.hypot(c.hq.x - t.x, c.hq.z - t.z) < CAPITAL_ROADS.ringsM[0] / 2) ?? null;

/** What the layout reads of the terrain (Terrain has it all). */
export interface CapitalSite {
  readonly def: MapDef;
  inBounds(x: number, z: number): boolean;
  groundAt(x: number, z: number): Ground;
  slopeAt(x: number, z: number): number;
}

type Seg = readonly [V2, V2];

/** The road segments within `r` of `c`. */
export const roadsRound = (def: MapDef, c: V2, r: number): Seg[] => {
  const out: Seg[] = [];
  for (const l of def.roads) for (let i = 1; i < l.length; i++) if (segDist(c, l[i - 1], l[i]) < r) out.push([l[i - 1], l[i]]);
  return out;
};
const roadDist = (roads: readonly Seg[], p: V2): number => roads.reduce((m, [a, b]) => Math.min(m, segDist(p, a, b)), Infinity);
/** `roads` by squares of NEAR_M: all that come within NEAR_M / 2 of a point of the square. */
const NEAR_M = 64;
function roadsByPlace(roads: readonly Seg[]): (p: V2) => readonly Seg[] {
  const by = new Map<number, Seg[]>();
  return (p) => {
    const i = Math.floor(p.x / NEAR_M);
    const j = Math.floor(p.z / NEAR_M);
    const key = i * 4096 + j;
    let l = by.get(key);
    if (!l) by.set(key, (l = roads.filter(([a, b]) => segDist({ x: (i + 0.5) * NEAR_M, z: (j + 0.5) * NEAR_M }, a, b) < NEAR_M * 1.21)));
    return l;
  };
}

/** Is every part of `b` this far off the middle of every road, on dry level ground of the map? */
function siteOk(t: CapitalSite, roads: readonly Seg[], b: Building, roadClearM: number, pts: V2[]): boolean {
  for (const p of footprintPoints(b, 0, pts)) {
    if (!t.inBounds(p.x - 4, p.z - 4) || !t.inBounds(p.x + 4, p.z + 4)) return false;
    const g = t.groundAt(p.x, p.z);
    if (g === Ground.Water || g === Ground.Ford || g === Ground.Road || roadDist(roads, p) < roadClearM) return false;
  }
  return t.slopeAt(b.x, b.z) <= 14;
}

/** Every wall of `b` stands `clearM` off the middle of every one of `roads`. */
export const clearOfRoads = (roads: readonly Seg[], b: Building, clearM: number): boolean => footprintPoints(b, 0).every((p) => roadDist(roads, p) >= clearM);

/** The square: in the core, on the free ground farthest from every road. Null when there is no room for one. */
export function capitalSquare(def: MapDef, t: TownDef): { x: number; z: number; r: number } | null {
  const roads = roadsRound(def, t, t.r);
  const r = CAPITAL_TOWN.squareM;
  let best: { x: number; z: number; r: number } | null = null;
  let bd = r + CAPITAL_TOWN.roadClearM - 3;
  for (let k = 0; k < 72; k++) {
    const p = { x: t.x + Math.cos(k * 5 * DEG) * 44, z: t.z + Math.sin(k * 5 * DEG) * 44 };
    const d = roadDist(roads, p);
    if (d > bd + 0.5) { bd = d; best = { ...p, r }; }
  }
  return best;
}

/** The houses of capital `t`: the city inside the 2nd ring, then the suburbs. */
export function layoutCapital(t: TownDef, site: CapitalSite): Building[] {
  const city = ringedCity(site.def, t);
  const roads = roadsRound(site.def, t, t.r + 30);
  const out = layoutCity({ ...t, r: Math.min(t.r, CAPITAL_CITY_R), buildings: Math.min(t.buildings, CAPITAL_HOUSES.city) }, site, roads);
  return t.r > CAPITAL_CITY_R && city ? layoutSuburbs(t, site, city, roads, out) : out;
}

function layoutCity(t: TownDef, site: CapitalSite, all: readonly Seg[]): Building[] {
  const C = CAPITAL_TOWN;
  const rng = new Rng((site.def.seed * 131 + Math.round(t.x) * 7 + Math.round(t.z)) >>> 0);
  const roads = all.filter(([a, b]) => segDist(t, a, b) < t.r + 30);
  const near = roadsByPlace(roads);
  const out: Building[] = [];
  const pts: V2[] = [];
  const square = capitalSquare(site.def, t);
  const room = (more = 0): boolean => out.length + more < t.buildings;

  const offSquare = (b: Building, more: number): boolean => !square || Math.hypot(b.x - square.x, b.z - square.z) > square.r + more + Math.min(b.w, b.d) / 2;
  const fits = (b: Building, but: readonly Building[] = []): boolean =>
    Math.hypot(b.x - t.x, b.z - t.z) < t.r - 4 && siteOk(site, near(b), b, C.roadClearM, pts) && out.every((o) => but.includes(o) || rectsClear(o, b, C.yardM));

  // 1. The landmarks: the church on a side of the square, and the towers in and round the core.
  if (square) {
    const a = Math.atan2(square.z - t.z, square.x - t.x);
    for (const turn of [Math.PI / 2, -Math.PI / 2, Math.PI, 0]) {
      const o = { x: Math.cos(a + turn), z: Math.sin(a + turn) };
      const b: Building = { x: square.x + o.x * (square.r + 9), z: square.z + o.z * (square.r + 9), w: 26, d: 13, h: 14, rot: -(a + turn + Math.PI / 2), kind: 'church' };
      if (fits(b)) { out.push(b); break; }
    }
  }
  for (let k = 0, tries = 0; k < C.towers && tries < 400; tries++) {
    const a = rng.next() * Math.PI * 2;
    const r = rng.range(20, t.r * 0.68);
    const w = rng.range(12, 18);
    const b: Building = { x: t.x + Math.cos(a) * r, z: t.z + Math.sin(a) * r, w, d: w * rng.range(0.8, 1.2), h: rng.range(22, 38), rot: -a, kind: 'tower' };
    if (!fits(b) || !offSquare(b, 3)) continue;
    out.push(b);
    k++;
  }

  const share = (p: V2): number => Math.hypot(p.x - t.x, p.z - t.z) / t.r;
  const runP = (p: V2): number => C.runP[0] + (C.runP[1] - C.runP[0]) * Math.min(1, share(p));
  /** One terrace from `p0` along `dir`, its fronts on the line and its depth toward `n`: the houses that fit, none when fewer than two do. Returns its length. */
  const terrace = (p0: V2, dir: V2, n: V2): number => {
    const want = C.runN[0] + Math.floor(rng.next() * (C.runN[1] - C.runN[0] + 1));
    const deep = rng.range(C.houseD[0], C.houseD[1]);
    const rot = -Math.atan2(dir.z, dir.x);
    // (outside the core one terrace in twelve is a works: one long hall)
    const works = share(p0) > C.coreShare && rng.chance(1 / 12);
    const run: Building[] = [];
    let s = 0;
    for (let i = 0; i < (works ? 1 : want) && room(run.length); i++) {
      const w = works ? rng.range(18, 22) : rng.range(C.houseW[0], C.houseW[1]);
      const d = works ? 15 : deep;
      const q = { x: p0.x + dir.x * (s + w / 2) + n.x * (d / 2), z: p0.z + dir.z * (s + w / 2) + n.z * (d / 2) };
      const core = share(q) < C.coreShare;
      const kind: BuildingKind = works ? 'factory' : core ? 'block' : 'house';
      const b: Building = { ...q, w, d, h: works ? rng.range(9, 13) : core ? rng.range(11, 18) : rng.range(5.5, 9), rot, kind };
      s += w + 0.7;
      if (fits(b, run) && offSquare(b, 2)) run.push(b);
      else if (run.length > 0) break;
    }
    if (run.length < (works ? 1 : 2)) return 0;
    out.push(...run);
    return s;
  };

  // 2. Along the roads, from the inside outward, both sides (outside the outer ring lies the glacis: no house fits in the town's edge there).
  const fronts = roads.map(([a, b]) => ({ a, b, m: Math.hypot((a.x + b.x) / 2 - t.x, (a.z + b.z) / 2 - t.z) })).sort((p, q) => p.m - q.m || p.a.x - q.a.x || p.a.z - q.a.z);
  for (const { a, b } of fronts) {
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 12) continue;
    const u = { x: (b.x - a.x) / L, z: (b.z - a.z) / L };
    for (const side of rng.chance(0.5) ? [1, -1] : [-1, 1]) {
      const n = { x: -u.z * side, z: u.x * side };
      for (let s = rng.range(0, 6); s < L - 8;) {
        const p = { x: a.x + u.x * s + n.x * (C.roadClearM + 0.2), z: a.z + u.z * s + n.z * (C.roadClearM + 0.2) };
        const got = rng.chance(runP(p)) ? terrace(p, u, n) : 0;
        s += got > 0 ? got + rng.range(C.runGapM[0], C.runGapM[1]) : 3;
      }
    }
  }
  // 3. The rows behind them, on what the roads and their fronts left free.
  for (const r of C.rowsM) {
    if (r > t.r - 12) continue;
    for (let a = rng.range(0, 0.2), end = a + 2 * Math.PI; a < end;) {
      const o = { x: Math.cos(a), z: Math.sin(a) };
      const p = { x: t.x + o.x * r, z: t.z + o.z * r };
      // (the row's line leans in by half a terrace's turn, so that its middle and not its first house stands square to the HQ)
      const lean = 16 / r;
      const dir = { x: -Math.sin(a + lean), z: Math.cos(a + lean) };
      const got = room() && rng.chance(runP(p)) ? terrace(p, dir, { x: dir.z, z: -dir.x }) : 0;
      a += (got > 0 ? got + rng.range(C.runGapM[0], C.runGapM[1]) : 4) / r;
    }
  }
  return out;
}

/** The suburbs of `t` round its city `core`; returns both. */
function layoutSuburbs(t: TownDef, site: CapitalSite, c: CityDef, roads: readonly Seg[], core: readonly Building[]): Building[] {
  const C = CAPITAL_TOWN;
  const rng = new Rng((site.def.seed * 613 + Math.round(t.x) * 11 + Math.round(t.z) * 3) >>> 0);
  const near = roadsByPlace(roads);
  const works = perimeterBearings(site.def, c, RING_FARMS.works, RING_FARMS.worksM);
  const out = [...core];
  const pts: V2[] = [];
  const greens: { x: number; z: number; r: number }[] = [];
  const polar = (a: number, r: number): V2 => ({ x: t.x + Math.cos(a) * r, z: t.z + Math.sin(a) * r });
  let left: number = Math.max(0, t.buildings - core.length);
  for (const S of SUBURBS) {
    if (!c.ring?.radiiM[S.ring]) break;
    /** The band at a bearing: from the ring inside to its own (m). */
    const band = (a: number): [number, number] => { const r = ringRadiusM(c, S.ring, a); return [ringRadiusM(c, S.ring - 1, a) || r, r]; };
    let room = Math.round(left * S.share);
    const inBand = (p: V2): boolean => { const d = Math.hypot(p.x - t.x, p.z - t.z); const [from, to] = band(Math.atan2(p.z - t.z, p.x - t.x)); return d > from + 4 && d < to - 4; };
    const fits = (b: Building, but: readonly Building[], yard: number): boolean =>
      inBand(b) && siteOk(site, near(b), b, C.roadClearM, pts) && footprintPoints(b, 0, pts).every((p) => !masksPerimeter(c, works, p))
      && greens.every((g) => Math.hypot(b.x - g.x, b.z - g.z) > g.r + Math.max(b.w, b.d) / 2) && out.every((o) => but.includes(o) || rectsClear(o, b, yard));
    // Greens, a church beside some.
    for (let k = 0, tries = 0; k < S.greens && tries < 60; tries++) {
      const at = rng.next() * Math.PI * 2;
      const [from, to] = band(at);
      const g = { ...polar(at, from + 26 + rng.next() * Math.max(0, to - from - 52)), r: rng.range(GREEN.r[0], GREEN.r[1]) };
      if (!site.inBounds(g.x, g.z) || roadDist(near(g), g) < g.r + GREEN.roadM || greens.some((o) => Math.hypot(o.x - g.x, o.z - g.z) < 150) || masksPerimeter(c, works, g)) continue;
      greens.push(g);
      k++;
      if (!rng.chance(GREEN.churchP)) continue;
      const a = rng.next() * Math.PI * 2;
      const b: Building = { x: g.x + Math.cos(a) * (g.r + 16), z: g.z + Math.sin(a) * (g.r + 16), w: 22, d: 11, h: 12, rot: -a, kind: 'church' };
      if (fits(b, [], C.yardM)) { out.push(b); room--; }
    }
    /** As the city's terrace: a short run of houses from `p0` along `dir`, their depth toward `n`. */
    const run = (p0: V2, dir: V2, n: V2): number => {
      const want = S.runN[0] + Math.floor(rng.next() * (S.runN[1] - S.runN[0] + 1));
      const roll = rng.next();
      const kind: BuildingKind = roll < S.worksP ? 'factory' : roll < S.worksP + S.blockP ? 'block' : 'house';
      const barn = rng.chance(S.barnP);
      const rot = -Math.atan2(dir.z, dir.x);
      const h = kind === 'block' ? rng.range(9, 13) : rng.range(S.houseH[0], S.houseH[1]);
      const row: Building[] = [];
      let s = 0;
      for (let i = 0; i < (kind === 'factory' ? 1 : want) && row.length < room; i++) {
        const w = kind === 'factory' ? rng.range(15, 20) : rng.range(S.houseW[0], S.houseW[1]);
        const d = kind === 'factory' ? 13 : rng.range(S.houseD[0], S.houseD[1]);
        const b: Building = { x: p0.x + dir.x * (s + w / 2) + n.x * (d / 2), z: p0.z + dir.z * (s + w / 2) + n.z * (d / 2), w, d, h: kind === 'factory' ? rng.range(7, 10) : h * rng.range(0.95, 1.05), rot, kind };
        if (!fits(b, row, C.yardM)) { if (row.length > 0) break; return 0; }
        row.push(b);
        // (a terrace in the inner suburb, a garden between two houses farther out)
        s += w + (S.barnP > 0 ? rng.range(C.yardM + 1, 14) : 0.7);
      }
      if (row.length === 0) return 0;
      out.push(...row);
      room -= row.length;
      if (barn && kind === 'house' && room > 0) {
        const w = rng.range(12, 16);
        const d = rng.range(8, 10);
        const back = C.yardM + 1.5 + S.houseD[1] + w / 2;
        const b: Building = { x: p0.x + dir.x * (d / 2) + n.x * back, z: p0.z + dir.z * (d / 2) + n.z * back, w, d, h: rng.range(6, 8), rot: rot + Math.PI / 2, kind: 'barn' };
        if (fits(b, [], C.yardM)) { out.push(b); room--; }
      }
      return s;
    };
    const fronts = roads.map(([a, b]) => ({ a, b, L: Math.hypot(b.x - a.x, b.z - a.z) })).filter(({ a, b, L }) => L >= 12 && (inBand(a) || inBand(b) || inBand({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 })));
    // (every road in turn, not one full before the next: a town short of houses is thin everywhere, not empty on one side)
    for (let k = fronts.length - 1; k > 0; k--) { const i = Math.floor(rng.next() * (k + 1)); [fronts[k], fronts[i]] = [fronts[i], fronts[k]]; }
    const along = ({ a, b, L }: (typeof fronts)[number]): void => {
      const u = { x: (b.x - a.x) / L, z: (b.z - a.z) / L };
      for (const side of [1, -1]) {
        const n = { x: -u.z * side, z: u.x * side };
        for (let s = rng.range(0, 14); s < L - 8 && room > 0;) {
          const back = C.roadClearM + S.setBackM + (S.setBackM > 1 ? rng.range(0, 4) : 0);
          const got = rng.chance(S.runP) ? run({ x: a.x + u.x * s + n.x * back, z: a.z + u.z * s + n.z * back }, u, n) : 0;
          s += got > 0 ? got + rng.range(S.runGapM[0], S.runGapM[1]) : 7;
        }
      }
    };
    const row = (share: number): void => {
      for (let a = rng.range(0, 0.1), end = a + 2 * Math.PI; a < end;) {
        const [from, to] = band(a);
        const r = from + (to - from) * share;
        if (r < CAPITAL_CITY_R - 20) { a += 0.05; continue; }
        const lean = 10 / r;
        const dir = { x: -Math.sin(a + lean), z: Math.cos(a + lean) };
        const got = room > 0 && rng.chance(S.runP * 0.8) ? run(polar(a, r), dir, { x: dir.z, z: -dir.x }) : 0;
        a += (got > 0 ? got + rng.range(S.runGapM[0], S.runGapM[1]) : 7) / r;
      }
    };
    fronts.forEach((f, k) => { if (k % 5 !== 4) along(f); });
    S.rowsAt.forEach(row);
    left = Math.max(0, t.buildings - out.length);
  }
  return out;
}

/** Farmsteads outside the outer ring. */
export const RING_FARMS = {
  /** Front wall this far off the middle of the ring road. */
  frontM: [15, 24] as const,
  /** Nearest wall this far off the middle of the avenue or road it flanks. */
  flankM: [16, 26] as const,
  flankP: 0.85,
  /** A lone house half way between two gates. */
  betweenP: 0.6,
  /** A bunker's field of fire: its half angle, and how far it reaches (its guns' range; no farther than the next ring road); and the room round the bunker. */
  fireHalfDeg: 30,
  fireReachM: 260,
  workClearM: 16,
  /** The perimeter's bunkers (rules.json capital_defence: strongpoints, radius_m; tests/capitalRoads60.test.ts holds the two together). */
  works: 4,
  worksM: 210,
} as const;

/** Where the perimeter's bunkers stand (bearing, rad), clear of the roads (capitalDefence.ts lays them by this). */
export function perimeterBearings(def: MapDef, c: CityDef, n: number, radiusM: number): number[] {
  const bearing = Math.atan2(c.exit.z - c.hq.z, c.exit.x - c.hq.x);
  return Array.from({ length: n }, (_, i) => bearing + (i * 2 * Math.PI) / n).map((a) => (c.ring ? offRoadBearing(def.roads, c.hq, a, radiusM) : a));
}

/** Is `p` in front of a bunker of `c`'s perimeter (its field of fire), or on top of it? */
export function masksPerimeter(c: CityDef, bearings: readonly number[], p: V2): boolean {
  const F = RING_FARMS;
  // 6.0 four rings: the ground before the bunkers is open to the 3rd ring road; there the suburb begins again.
  const next = c.ring?.ringsM.find((r) => r > F.worksM);
  const reach = Math.min(F.fireReachM, next === undefined ? Infinity : next - F.worksM);
  return bearings.some((a) => {
    const dx = p.x - (c.hq.x + Math.cos(a) * F.worksM);
    const dz = p.z - (c.hq.z + Math.sin(a) * F.worksM);
    const along = dx * Math.cos(a) + dz * Math.sin(a);
    const aside = Math.abs(-dx * Math.sin(a) + dz * Math.cos(a));
    return Math.hypot(dx, dz) < F.workClearM || (along > 0 && along < reach && aside < 4 + along * Math.tan(F.fireHalfDeg * DEG));
  });
}

export function layoutRingFarms(site: CapitalSite, standing: readonly Building[]): Building[] {
  const F = RING_FARMS;
  const all: Building[] = [];
  const pts: V2[] = [];
  for (const c of site.def.cities) {
    const ring = c.ring;
    if (!ring) continue;
    const rng = new Rng((site.def.seed * 977 + Math.round(c.hq.x) * 13 + Math.round(c.hq.z)) >>> 0);
    const roads = roadsRound(site.def, c.hq, ring.outerM + 150);
    const works = perimeterBearings(site.def, c, F.works, F.worksM);
    const near = standing.filter((b) => Math.hypot(b.x - c.hq.x, b.z - c.hq.z) < ring.outerM + 150);
    const roadsAt = roadsByPlace(roads);
    const ok = (b: Building): boolean => siteOk(site, roadsAt(b), b, CAPITAL_TOWN.roadClearM, pts)
      && footprintPoints(b, 0, pts).every((p) => site.groundAt(p.x, p.z) !== Ground.Forest && !masksPerimeter(c, works, p) && !(c.strip && offStrip(c.strip, STRIP.capitalW, p) < 12))
      && [...near, ...all].every((o) => rectsClear(o, b, CAPITAL_TOWN.yardM));
    /** A house at `at` on the ring, its long side along it, and perhaps its barn end on, one yard farther; `side`: which way along the ring. */
    const farm = (at: V2, side: 1 | -1, flank: number, barn: boolean): void => {
      const a = Math.atan2(at.z - c.hq.z, at.x - c.hq.x);
      const o = { x: Math.cos(a), z: Math.sin(a) };
      const l = { x: -o.z * side, z: o.x * side };
      const rot = -Math.atan2(l.z, l.x);
      const front = rng.range(F.frontM[0], F.frontM[1]);
      const put = (along: number, w: number, d: number, h: number, kind: BuildingKind, turn: boolean): boolean => {
        const deep = (turn ? w : d) / 2;
        const wide = (turn ? d : w) / 2;
        const b: Building = { x: at.x + l.x * (along + wide) + o.x * (front + deep), z: at.z + l.z * (along + wide) + o.z * (front + deep), w, d, h, rot: rot + (turn ? Math.PI / 2 : 0), kind };
        if (!ok(b)) return false;
        all.push(b);
        return true;
      };
      const w = rng.range(9, 12);
      const stands = put(flank, w, rng.range(6.5, 8.5), rng.range(5.5, 7.5), 'house', false);
      if (barn) put(stands ? flank + w + CAPITAL_TOWN.yardM + 0.5 : flank, rng.range(12, 16), rng.range(8, 10), rng.range(6.5, 8.5), 'barn', true);
    };
    ring.gates.forEach((g, i) => {
      for (const side of [1, -1] as const) if (rng.chance(F.flankP)) farm(g.at, side, rng.range(F.flankM[0], F.flankM[1]), rng.chance(0.7));
      const n = ring.gates[(i + 1) % ring.gates.length];
      const a = Math.atan2(g.out.z, g.out.x);
      const gap = (angleDiff(a, Math.atan2(n.out.z, n.out.x)) + 2 * Math.PI) % (2 * Math.PI);
      if (gap > 80 * DEG || !rng.chance(F.betweenP)) return;
      const m = a + gap * rng.range(0.4, 0.6);
      const r = ringRadiusM(c, ring.ringsM.length - 1, m) || ring.outerM;
      farm({ x: c.hq.x + Math.cos(m) * r, z: c.hq.z + Math.sin(m) * r }, rng.chance(0.5) ? 1 : -1, 0, rng.chance(0.35));
    });
  }
  return all;
}
