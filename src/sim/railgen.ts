import type { RailLineDef, RailStationDef, RiverDef } from './mapdef';
import { alongside, BORDER_STATION_M, roadApproachSamples, roadDeckSamples, straightApproach, type RailApproachNote } from './railApproach';
import { segCross } from './railGeom';
import { segDist } from './roadnet';
import { dist, type V2 } from './vec';

export { RAIL_APPROACH, type RailApproachNote } from './railApproach';

/**
 * 3.0 railway generation (V30_SPEC §10): every capital is linked to each city that lies nearer to
 * it than to any other capital, plus city–city links shorter than `cityLinkMaxM` (two per city at
 * most). One station per linked settlement, at its edge toward its first line. Lines are routed
 * on a 16 m grid with a strong grade penalty (gentle railway grades), avoid other settlements and
 * cross rivers only where they must. Pure geometry: it never draws from the map RNG, so adding
 * rails leaves every other part of a generated map as it was (apart from forests kept off the
 * track bed).
 */

export interface RailGenInput {
  readonly width: number;
  readonly depth: number;
  readonly capitals: readonly V2[];
  /** Map settlements in objective order (index = objective index). */
  readonly towns: readonly { readonly x: number; readonly z: number; readonly r: number; readonly kind: string }[];
  readonly slopeAt: (x: number, z: number) => number;
  readonly nearRiver: (p: V2) => number;
  /** 6.0: the river cell cost times this at `p` (mapgen: dear where a first routing wove across one river twice in a short way). */
  readonly riverCostMul?: (p: V2) => number;
  /**
   * 6.0 cost of a router cell within 16 m of the water (default 20, the pre-6.0 value for a 24 m river: two cells a
   * crossing). With width profiles mapgen passes the distance to the water's edge as `nearRiver` and a smaller cost per
   * cell, so a crossing of a narrow stretch costs what a crossing did and a wide one about twice that.
   */
  readonly riverCellCost?: number;
  readonly gridPath: (nx: number, nz: number, cell: number, cost: (i: number, j: number) => number, a: V2, b: V2) => V2[] | null;
  readonly smooth: (pts: V2[]) => V2[];
  readonly cityLinkMaxM: number;
  /** On the land of peaks: a station stands on ground no steeper than this (deg), and a line that finds no way is not laid. */
  readonly stationGradeDeg?: number;
  /**
   * 5.0: where roads cross rivers (the road bridges, roadRiverCrossings). Lines cross rivers away
   * from them so road and rail decks do not overlap; absent = no avoidance (as before 5.0).
   */
  readonly roadCrossings?: readonly V2[];
  /** 5.0: the map's rivers, for straight approaches to rail bridges (RAIL_APPROACH); absent = none. */
  readonly rivers?: readonly RiverDef[];
  /** 5.0: the map's roads, so a straight approach does not run alongside a road bridge's approach. */
  readonly roads?: readonly (readonly V2[])[];
  /** Straight approaches to rail bridges (RAIL_APPROACH); default on. Off: the routes as before them. */
  readonly approach?: boolean;
  /** Tests and probes: called for every crossing that needed a straight approach. No effect on the map. */
  readonly onApproach?: (n: RailApproachNote) => void;
}

export interface RailGenOutput {
  readonly rails: RailLineDef[];
  readonly stations: RailStationDef[];
}

/** Grid cell of the rail router (m). */
const RAIL_CELL = 16;

/** Grade above this (deg) is not laid; the cost of grade rises with its square below it. */
const MAX_GRADE_DEG = 16;

/** Capital radius used for its station offset (m, the capital town disc is 190 m). */
const CAPITAL_R = 190;

/** A station keeps this far off the water (m): on the bank a line would have to turn on its own bridge. */
const STATION_DRY_M = 40;
/** The station of a capital keeps this far off its avenues (m); it slides round the town by this step to do so (rad). */
const STATION_ROAD_M = 28;
const STATION_SLIDE = (5 * Math.PI) / 180;

/** Router cells of a capital's core (inside its inner ring road and the houses along it) cost this much more: a line leaves outward. */
const CORE_M = 110;
const CORE_COST = 3;

/** A capital without an own city links to its nearest town within this (m). */
const FALLBACK_TOWN_M = 1800;

/** Cities nearer than this to a capital count as its own (m). */
const OWN_CITY_MAX_M = 2600;

/** City–city links per city. */
const CITY_LINKS = 2;

/**
 * Road-bridge avoidance (5.0, user approved): router cells within `radiusM` of a road crossing a
 * river and within `riverBandM` of a river cost `cost` more. A line then crosses at least about
 * 30 m from a road bridge (centre to centre) unless going round costs more than roughly
 * radiusM / RAIL_CELL x cost extra cells, about 6 x 40 = 240 cells (some 4 km on open ground):
 * only then does it still share the road's crossing.
 */
export const RAIL_ROAD_BRIDGE = { radiusM: 48, riverBandM: 40, cost: 40 } as const;

/**
 * Map-border rule (5.0, user approved): router cells closer than `marginM` to the map edge cost
 * `cost` more, so lines do not run along the edge of the world (a station placed there still
 * gets its line, which only leaves the margin by the shortest way).
 */
export const RAIL_BORDER = { marginM: 64, cost: 40 } as const;

/** Settlement key: capital c -> -1 - c; town k -> k (its objective index). */
type Key = number;

type Pair = readonly [Key, Key];

const posOf = (inp: RailGenInput, key: Key): V2 => (key < 0 ? inp.capitals[-1 - key] : { x: inp.towns[key].x, z: inp.towns[key].z });

const radiusOf = (inp: RailGenInput, key: Key): number => (key < 0 ? CAPITAL_R : inp.towns[key].r);

/** Candidate links: each capital to its own cities (or nearest town), then short city-city links. */
function candidateLinks(inp: RailGenInput): Pair[] {
  const caps = inp.capitals;
  const towns = inp.towns;
  const pairs: [number, number][] = [];
  const has = (a: number, b: number): boolean => pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const nearestCap = (p: V2): { c: number; d: number } => {
    let best = { c: -1, d: Infinity };
    caps.forEach((c, i) => { const d = dist(c, p); if (d < best.d) best = { c: i, d }; });
    return best;
  };
  const cities = towns.map((t, k) => ({ t, k })).filter((x) => x.t.kind === 'city');
  for (let c = 0; c < caps.length; c++) {
    const own = cities.filter((x) => { const n = nearestCap(x.t); return n.c === c && n.d < OWN_CITY_MAX_M; });
    for (const x of own) pairs.push([-1 - c, x.k]);
    if (own.length === 0) {
      let best = -1;
      let bd = FALLBACK_TOWN_M;
      towns.forEach((t, k) => {
        if (t.kind !== 'town') return;
        const d = dist(t, caps[c]);
        if (d < bd && nearestCap(t).c === c) { bd = d; best = k; }
      });
      if (best >= 0) pairs.push([-1 - c, best]);
    }
  }
  for (const a of cities) {
    const near = cities.filter((b) => b.k !== a.k).map((b) => ({ k: b.k, d: dist(a.t, b.t) }))
      .filter((x) => x.d < inp.cityLinkMaxM).sort((x, y) => x.d - y.d || x.k - y.k).slice(0, CITY_LINKS);
    for (const b of near) if (!has(a.k, b.k)) pairs.push([Math.min(a.k, b.k), Math.max(a.k, b.k)]);
  }
  return pairs;
}

/** Station placement: one per settlement, at its edge toward the first line's far end (memoised per settlement). */
function stationPlacer(inp: RailGenInput): { stations: RailStationDef[]; station: (key: Key, toward: V2) => number } {
  const stationOf = new Map<Key, number>();
  const stations: RailStationDef[] = [];
  const station = (key: Key, toward: V2): number => {
    const known = stationOf.get(key);
    if (known !== undefined) return known;
    const c = posOf(inp, key);
    const d = dist(c, toward) || 1;
    const off = Math.min(radiusOf(inp, key) * 0.85, d * 0.3);
    const a0 = Math.atan2(toward.z - c.z, toward.x - c.x);
    // 6.0 a capital's station stands between its avenues (capitalRoads.ts), not on one.
    // (the avenues: segments inside the town that change their distance from its middle; a ring's do not)
    const avenues = key >= 0 ? [] : (inp.roads ?? []).flatMap((l) => l.slice(1).map((q, i) => [l[i], q] as const))
      .filter(([p, q]) => dist(p, c) < CAPITAL_R && dist(q, c) < CAPITAL_R && Math.abs(dist(p, c) - dist(q, c)) > 0.5 * dist(p, q));
    const clear = (p: V2): boolean => avenues.every(([a, b]) => segDist(p, a, b) >= STATION_ROAD_M);
    const dry = (p: V2): boolean => inp.nearRiver(p) >= STATION_DRY_M;
    // The nearest such bearing to the one toward its first line.
    const round = (r: number): V2[] => [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((k) => ({ x: c.x + Math.cos(a0 + k * STATION_SLIDE) * r, z: c.z + Math.sin(a0 + k * STATION_SLIDE) * r }));
    const edge = round(off);
    // (a town whose whole side lies on a river has its station farther in, at the driest place there is)
    // (and on ground a line can leave: a town in a narrow valley has steep slopes at its edges)
    const level = (p: V2): boolean => inp.slopeAt(p.x, p.z) <= (inp.stationGradeDeg ?? 90);
    const all = (key < 0 ? edge : [...edge, ...round(off * 0.7), ...round(off * 0.45)]).filter(clear);
    const places = all.some(level) ? all.filter(level) : all;
    const pos = places.find(dry) ?? places.reduce<V2 | null>((a, p) => (a && inp.nearRiver(a) >= inp.nearRiver(p) ? a : p), null) ?? edge[0];
    const id = stations.length;
    stations.push({ pos, placeIdx: key });
    stationOf.set(key, id);
    return id;
  };
  return { stations, station };
}

/** Settlement key marking value for open country on the router grid. */
const NONE = -1e6;

/** Router grid: the settlement key per cell (lines keep out of other settlements). */
function settlementGrid(inp: RailGenInput, nx: number, nz: number): Float64Array {
  const keyAt = new Float64Array(nx * nz).fill(NONE);
  const mark = (key: Key): void => {
    const c = posOf(inp, key);
    const r = radiusOf(inp, key);
    for (let j = Math.max(0, Math.floor((c.z - r) / RAIL_CELL)); j <= Math.min(nz - 1, Math.ceil((c.z + r) / RAIL_CELL)); j++) {
      for (let i = Math.max(0, Math.floor((c.x - r) / RAIL_CELL)); i <= Math.min(nx - 1, Math.ceil((c.x + r) / RAIL_CELL)); i++) {
        if (Math.hypot(i * RAIL_CELL - c.x, j * RAIL_CELL - c.z) < r) keyAt[j * nx + i] = key;
      }
    }
  };
  inp.towns.forEach((_, k) => mark(k));
  inp.capitals.forEach((_, c) => mark(-1 - c));
  return keyAt;
}

/**
 * Where the roads cross the rivers' centre lines, away from fords: the places Terrain lays its
 * road bridges (terrain.ts carveRivers, same rule). Pure geometry, deterministic.
 */
export function roadRiverCrossings(roads: readonly (readonly V2[])[], rivers: readonly RiverDef[]): V2[] {
  const out: V2[] = [];
  for (const river of rivers) {
    const pts = river.points;
    const half = river.width / 2;
    for (const road of roads) {
      for (let r = 0; r < road.length - 1; r++) {
        for (let s = 0; s < pts.length - 1; s++) {
          const hit = segCross(road[r], road[r + 1], pts[s], pts[s + 1]);
          if (!hit) continue;
          // 6.0: a river with a width profile has no road fords (vehicles cannot wade): every crossing is a bridge.
          if ((!river.profile && river.fords.some((f) => dist(f, hit) < half + 8)) || out.some((p) => dist(p, hit) < 10)) continue;
          out.push(hit);
        }
      }
    }
  }
  return out;
}

/** Marks the router cells within RAIL_ROAD_BRIDGE.radiusM of the crossings `at`; `fresh` (a cost kept per cell) is reckoned anew there. */
function markCrossings(zone: Uint8Array, fresh: Float64Array, at: readonly V2[], nx: number, nz: number): void {
  const r = RAIL_ROAD_BRIDGE.radiusM;
  for (const c of at) {
    for (let j = Math.max(0, Math.floor((c.z - r) / RAIL_CELL)); j <= Math.min(nz - 1, Math.ceil((c.z + r) / RAIL_CELL)); j++) {
      for (let i = Math.max(0, Math.floor((c.x - r) / RAIL_CELL)); i <= Math.min(nx - 1, Math.ceil((c.x + r) / RAIL_CELL)); i++) {
        if (Math.hypot(i * RAIL_CELL - c.x, j * RAIL_CELL - c.z) >= r) continue;
        zone[j * nx + i] = 1;
        fresh[j * nx + i] = NaN;
      }
    }
  }
}

export function generateRails(inp: RailGenInput): RailGenOutput {
  const pairs = candidateLinks(inp);
  const { stations, station } = stationPlacer(inp);
  const nx = Math.floor(inp.width / RAIL_CELL) + 1;
  const nz = Math.floor(inp.depth / RAIL_CELL) + 1;
  const keyAt = settlementGrid(inp, nx, nz);
  const roadApproach = roadApproachSamples(inp.roads ?? [], inp.roadCrossings ?? []);
  const roadDecks = roadDeckSamples(roadApproach, inp.rivers ?? []);
  // Grade, river, road-bridge and border cost per router cell, computed once on first use (shared by every line).
  const baseCost = new Float64Array(nx * nz).fill(NaN);
  // The crossings there are: the roads', then those of the lines laid before. The next line keeps off all of them (two lines went over one river at one place, bridge in bridge).
  const crossings = [...inp.roadCrossings ?? []];
  const zone = new Uint8Array(nx * nz);
  markCrossings(zone, baseCost, crossings, nx, nz);
  const rails: RailLineDef[] = [];
  const lay = (ka: Key, kb: Key): void => {
    const a = station(ka, posOf(inp, kb));
    const b = station(kb, posOf(inp, ka));
    if (a === b) return;
    const pa = stations[a].pos;
    const pb = stations[b].pos;
    const cost = (i: number, j: number): number => {
      const k = j * nx + i;
      let base = baseCost[k];
      if (Number.isNaN(base)) {
        const p = { x: i * RAIL_CELL, z: j * RAIL_CELL };
        const sl = inp.slopeAt(p.x, p.z);
        const river = inp.nearRiver(p);
        const nearBridge = zone[k] === 1 && river < RAIL_ROAD_BRIDGE.riverBandM ? RAIL_ROAD_BRIDGE.cost : 0;
        const edge = Math.min(p.x, p.z, inp.width - p.x, inp.depth - p.z) < RAIL_BORDER.marginM ? RAIL_BORDER.cost : 0;
        base = baseCost[k] = sl > MAX_GRADE_DEG ? Infinity : 1 + sl * sl * 0.08 + (river < 16 ? (inp.riverCellCost ?? 20) * (inp.riverCostMul?.(p) ?? 1) : 0) + nearBridge + edge;
      }
      const key = keyAt[k];
      const core = key < 0 && key !== NONE && dist({ x: i * RAIL_CELL, z: j * RAIL_CELL }, posOf(inp, key)) < CORE_M ? CORE_COST : 0;
      return base + core + (key !== NONE && key !== ka && key !== kb ? 12 : 0);
    };
    const route = (from: V2, to: V2): V2[] | null => {
      const path = inp.gridPath(nx, nz, RAIL_CELL, cost, from, to);
      if (!path) return null;
      return inp.smooth(path.length >= 2 ? [from, ...path.slice(1, -1), to] : [from, to]);
    };
    const found = route(pa, pb);
    // (a place among peaks no line can reach has none)
    if (!found && inp.stationGradeDeg !== undefined) return;
    const routed = found ?? inp.smooth([pa, pb]);
    const ground = (p: V2): string | null => {
      if (p.x < 0 || p.z < 0 || p.x > inp.width || p.z > inp.depth) return 'map edge';
      const i = Math.min(nx - 1, Math.round(p.x / RAIL_CELL));
      const j = Math.min(nz - 1, Math.round(p.z / RAIL_CELL));
      const key = keyAt[j * nx + i];
      if (cost(i, j) === Infinity) return 'grade';
      if (key !== NONE && key !== ka && key !== kb) return 'settlement';
      const nearStation = dist(p, pa) < BORDER_STATION_M || dist(p, pb) < BORDER_STATION_M;
      return !nearStation && Math.min(p.x, p.z, inp.width - p.x, inp.depth - p.z) < RAIL_BORDER.marginM ? 'border' : null;
    };
    const blocked = (p: V2, heading: number): string | null =>
      ground(p) ?? (alongside(roadApproach, p, heading) ? 'alongside a road bridge approach' : null);
    const log = inp.onApproach ?? null;
    const pts = inp.approach !== false && inp.rivers
      ? straightApproach(routed, { rivers: inp.rivers, route, blocked, ground, line: rails.length, log, nearRiver: inp.nearRiver, roadCrossings: crossings, roadDecks, roadClearM: RAIL_ROAD_BRIDGE.radiusM })
      : routed;
    rails.push({ a, b, pts });
    const own = roadRiverCrossings([pts], inp.rivers ?? []);
    crossings.push(...own);
    markCrossings(zone, baseCost, own, nx, nz);
  };
  for (const [ka, kb] of pairs) lay(ka, kb);
  // Among peaks the towns a capital would have been joined to may lie behind a ridge: then the nearest one a line does reach.
  if (inp.stationGradeDeg !== undefined) inp.capitals.forEach((c, i) => {
    const served = (): boolean => rails.some((l) => stations[l.a].placeIdx === -1 - i || stations[l.b].placeIdx === -1 - i);
    const others = inp.towns.map((t, k) => ({ k, kind: t.kind, d: dist(c, t) })).filter((t) => t.kind !== 'village' && t.d < inp.cityLinkMaxM).sort((x, y) => x.d - y.d || x.k - y.k);
    for (const t of others) if (!served()) lay(-1 - i, t.k);
  });
  // (a station whose lines all found no way goes with them)
  const used = stations.map((_, k) => inp.stationGradeDeg === undefined || rails.some((l) => l.a === k || l.b === k));
  if (used.every(Boolean)) return { rails, stations };
  const id = used.map((_, k) => used.slice(0, k).filter(Boolean).length);
  return { rails: rails.map((l) => ({ ...l, a: id[l.a], b: id[l.b] })), stations: stations.filter((_, k) => used[k]) };
}
