import { CROSSING, truckFlowPerMin } from './crossingTable';
import { crossings, type Crossing } from './terrainai';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 SUPPLY LINES as the operations layer sees them: ONE small interface (docs/V6_DESIGN.md section 3.5). The
 * planners of attack axes, pincers and the defender's ladder ask these four questions and nothing else about supply,
 * so that the supply network of stage D (links, depots, throughput) can replace the inside of this file without
 * touching a planner.
 *
 * Today's inside: a feed route is the wheeled road route (the trucks' own nav grid) from the side's capital (its
 * stock) to the point; its crossings are the standing bridges it passes; its junctions are the road crossings and the
 * places on it; its capacity is the lowest crossing flow on it (crossingTable.ts). An ENEMY's feed route uses only
 * what any side knows from the map: where the enemy capital is, the roads, and which bridges stand.
 */
export const SUPPLY_LINES = {
  /** A crossing, a road junction or a place within this of the route is on it (m). */
  onRouteM: 45,
  placeOnRouteM: 90,
  /** Route points are thinned to about this spacing (m). */
  stepM: 40,
  /** A route is asked again at the earliest after this (s) for the same ends (the answer is cached per world). */
  cacheS: 20,
  /** Slope class of the supply truck's grid (deg). */
  truckSlopeDeg: 22,
} as const;

export interface FeedRoute {
  readonly ok: boolean;
  readonly from: V2;
  readonly to: V2;
  /** Thinned polyline source -> point (empty when there is no way). */
  readonly path: readonly V2[];
  readonly lengthM: number;
  /** The bridges and fords it passes, in order from the source. */
  readonly crossings: readonly Crossing[];
  /** Road junctions and places on it, in order from the source. */
  readonly junctions: readonly { readonly pos: V2; readonly place: string | null }[];
}

export interface RouteCapacity {
  /** Trucks a minute the route passes (Infinity: no crossing limits it) and squads a minute over its narrowest crossing. */
  readonly trucksPerMin: number;
  readonly squadsPerMin: number;
  /** Seconds for `n` squads to pass its narrowest crossing. */
  readonly secondsFor: (n: number) => number;
}

export interface VulnerablePoint {
  readonly pos: V2;
  readonly kind: 'bridge' | 'ford' | 'junction' | 'place';
  readonly place: string | null;
  /** Metres along the route from the fed point back toward the source (smaller: nearer the troops it feeds). */
  readonly fromEndM: number;
}

const NO_ROUTE = (from: V2, to: V2): FeedRoute => ({ ok: false, from, to, path: [], lengthM: 0, crossings: [], junctions: [] });

const junctionCache = new WeakMap<World, V2[]>();

/** Where two roads of the map meet or cross (once per world). */
function roadJunctions(world: World): V2[] {
  const hit = junctionCache.get(world);
  if (hit) return hit;
  const out: V2[] = [];
  const roads = world.map.roads;
  const add = (p: V2): void => { if (!out.some((q) => dist(p, q) < 30)) out.push(p); };
  for (let i = 0; i < roads.length; i++) for (let j = i + 1; j < roads.length; j++) {
    const A = roads[i];
    const B = roads[j];
    for (let a = 1; a < A.length; a++) for (let b = 1; b < B.length; b++) {
      const p = A[a - 1];
      const r = { x: A[a].x - p.x, z: A[a].z - p.z };
      const q = B[b - 1];
      const s = { x: B[b].x - q.x, z: B[b].z - q.z };
      const den = r.x * s.z - r.z * s.x;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((q.x - p.x) * s.z - (q.z - p.z) * s.x) / den;
      const u = ((q.x - p.x) * r.z - (q.z - p.z) * r.x) / den;
      if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) add({ x: p.x + r.x * t, z: p.z + r.z * t });
    }
  }
  junctionCache.set(world, out);
  return out;
}

const routeCache = new WeakMap<World, Map<string, { at: number; route: FeedRoute }>>();

function route(world: World, from: V2, to: V2): FeedRoute {
  let m = routeCache.get(world);
  if (!m) routeCache.set(world, (m = new Map()));
  const key = `${Math.round(from.x / 40)},${Math.round(from.z / 40)}>${Math.round(to.x / 40)},${Math.round(to.z / 40)}`;
  const hit = m.get(key);
  if (hit && world.time - hit.at < SUPPLY_LINES.cacheS) return hit.route;
  const nav = world.nav(true, SUPPLY_LINES.truckSlopeDeg, true);
  const a = nav.nearestPassable(from, 120);
  const b = nav.nearestPassable(to, 160);
  const r = a && b ? nav.findPath(a, b, 60000) : null;
  let out = NO_ROUTE(from, to);
  if (r && r.ok && !r.partial && r.points.length > 0) {
    const path: V2[] = [];
    let len = 0;
    let last: V2 | null = null;
    for (const p of [a!, ...r.points]) {
      if (last) len += dist(last, p);
      if (path.length === 0 || dist(path[path.length - 1], p) >= SUPPLY_LINES.stepM) path.push({ x: p.x, z: p.z });
      last = p;
    }
    if (last && dist(path[path.length - 1], last) > 1) path.push({ x: last.x, z: last.z });
    const along = (p: V2, within: number): number => {
      let bi = -1;
      let bd = within;
      path.forEach((q, i) => { const d = dist(p, q); if (d <= bd) { bd = d; bi = i; } });
      return bi;
    };
    const cs = crossings(world).filter((c) => c.kind !== 'pass').map((c) => ({ c, i: along(c.pos, SUPPLY_LINES.onRouteM + SUPPLY_LINES.stepM / 2) })).filter((x) => x.i >= 0).sort((p, q) => p.i - q.i);
    const js: { pos: V2; place: string | null; i: number }[] = [];
    for (const j of roadJunctions(world)) { const i = along(j, SUPPLY_LINES.onRouteM + SUPPLY_LINES.stepM / 2); if (i >= 0) js.push({ pos: j, place: null, i }); }
    for (const o of world.objectives) {
      const i = along(o.pos, SUPPLY_LINES.placeOnRouteM);
      if (i < 0) continue;
      const near = js.find((j) => dist(j.pos, o.pos) <= SUPPLY_LINES.placeOnRouteM);
      if (near) near.place = o.id;
      else js.push({ pos: o.pos, place: o.id, i });
    }
    js.sort((p, q) => p.i - q.i);
    out = { ok: true, from, to, path, lengthM: len, crossings: cs.map((x) => x.c), junctions: js.map((j) => ({ pos: j.pos, place: j.place })) };
  }
  m.set(key, { at: world.time, route: out });
  return out;
}

/** The road route that feeds `point` from `faction`'s capital (its stock). */
export function feedRoute(world: World, faction: number, point: V2): FeedRoute {
  return route(world, world.hqPos(faction), point);
}

/**
 * The route that feeds the stretch of `enemy`'s line round `point`, as `faction` can work it out from the map (the
 * enemy capital, the roads, the standing bridges). `faction` is taken so that a later inside can use what that side
 * has seen (depots, convoys).
 */
export function enemyFeedRoute(world: World, _faction: number, enemy: number, point: V2): FeedRoute {
  return route(world, world.hqPos(enemy), point);
}

/** What the route can pass: its narrowest crossing sets it (crossingTable.ts); a ford passes no trucks. */
export function routeCapacity(r: FeedRoute): RouteCapacity {
  return capacityOf(r.crossings);
}

/** The same for any list of crossings (the one on an arm's way: sectorAxis.routeContract). */
export function capacityOf(crossings: readonly Pick<Crossing, 'kind'>[]): RouteCapacity {
  let trucks = Infinity;
  let squads = Infinity;
  for (const c of crossings) {
    trucks = Math.min(trucks, c.kind === 'ford' ? 0 : truckFlowPerMin());
    squads = Math.min(squads, 60 / CROSSING.squad.releaseS);
  }
  return { trucksPerMin: trucks, squadsPerMin: squads, secondsFor: (n) => (squads === Infinity ? 0 : (n / squads) * 60) };
}

/**
 * What closing the road at `at` costs the side fed along it: the summed weight of the `fed` points whose feed route
 * from `source` passes within SUPPLY_LINES.placeOnRouteM x 1.5 of `at` (a junction is worth what loses its feed
 * route if it is closed there). 0 on a map without roads.
 */
export function feedLossAt(world: World, source: V2, at: V2, fed: readonly { readonly pos: V2; readonly weight: number }[]): number {
  let lost = 0;
  for (const p of fed) {
    if (p.weight <= 0) continue;
    const r = route(world, source, p.pos);
    if (r.ok && distToRoute(r, at) <= SUPPLY_LINES.placeOnRouteM * 1.5) lost += p.weight;
  }
  return lost;
}

/** Where the route can be cut: its crossings, junctions and places, nearest the fed point first. */
export function vulnerablePoints(r: FeedRoute): VulnerablePoint[] {
  if (!r.ok) return [];
  const cum: number[] = [0];
  for (let i = 1; i < r.path.length; i++) cum.push(cum[i - 1] + dist(r.path[i - 1], r.path[i]));
  const fromEnd = (p: V2): number => {
    let bi = 0;
    let bd = Infinity;
    r.path.forEach((q, i) => { const d = dist(p, q); if (d < bd) { bd = d; bi = i; } });
    return cum[cum.length - 1] - cum[bi];
  };
  const out: VulnerablePoint[] = [
    ...r.crossings.map((c): VulnerablePoint => ({ pos: c.pos, kind: c.kind === 'ford' ? 'ford' : 'bridge', place: null, fromEndM: fromEnd(c.pos) })),
    ...r.junctions.map((j): VulnerablePoint => ({ pos: j.pos, kind: j.place ? 'place' : 'junction', place: j.place, fromEndM: fromEnd(j.pos) })),
  ];
  return out.sort((p, q) => p.fromEndM - q.fromEndM);
}

/** Distance from `p` to the route (Infinity when there is none). */
export function distToRoute(r: FeedRoute, p: V2): number {
  let bd = Infinity;
  for (const q of r.path) bd = Math.min(bd, dist(p, q));
  return bd;
}
