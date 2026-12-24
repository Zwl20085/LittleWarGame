import { CROSSING, truckFlowPerMin } from './crossingTable';
import { crossings, type Crossing } from './terrainai';
import { capitalRoute, capitalRoutes, crossingsOn, fieldFor, lossIfClosed, routeDist, trucksPerMin, type NetRoute } from './supplyNet';
import { traceIn, type Trace } from './supplyField';
import { SUPPLY_AB, SUPPLY_NET } from './supplyTable';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 SUPPLY LINES as the operations layer sees them: ONE small interface (docs/V6_DESIGN.md section 3.5). The
 * planners of attack axes, pincers and the defender's ladder ask these questions and nothing else about supply.
 *
 * Stage D (docs/SUPPLY_DESIGN.md section 5): the inside is the supply network (supplyNet.ts over the denial field and
 * the trace of supplyField.ts). A feed route is the line of communication from the side's capital to the point over
 * the truck grid: roads first, bridges and pontoons the only doors over a river, ground the enemy is KNOWN to deny
 * shut, ground under his fire dear. It carries its trace (open / interdicted / cut), its neck, its alternatives
 * (detours) and what it can pass. An ENEMY's feed route is the same over what the asking side knows of the ground
 * (its own units deny; the enemy's stocks and orders are never read). `feedLossAt` closes the network at a point and
 * traces again. With `SUPPLY_AB.network` (or `.field`) off the inside is stage C's: one wheeled nav path from the
 * capital, cached SUPPLY_LINES.cacheS, no ownership or denial test.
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
  // ---- stage D (absent with the network switched off)
  /** The trace of the fed ground (docs/SUPPLY_DESIGN.md 5.2), the neck of the widest way to it (m) and where that is. */
  readonly trace?: Trace;
  readonly neckM?: number;
  readonly neckAt?: V2 | null;
  /** Metres of the route under known enemy fire; trucks a minute it passes (Infinity: nothing limits it). */
  readonly fireM?: number;
  readonly trucksPerMin?: number;
  /** How many alternative routes (detours) exist beside it, and their lengths (m). */
  readonly detoursM?: readonly number[];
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

function legacyRoute(world: World, from: V2, to: V2): FeedRoute {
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

const networkOn = (): boolean => SUPPLY_AB.field && SUPPLY_AB.network;

/** Road junctions and places on a path, in order from its start (as stage C listed them). */
function junctionsOn(world: World, path: readonly V2[]): { pos: V2; place: string | null }[] {
  const along = (p: V2, within: number): number => {
    let bi = -1;
    let bd = within;
    for (let i = 0; i < path.length; i++) { const d = dist(p, path[i]); if (d <= bd) { bd = d; bi = i; } }
    return bi;
  };
  const js: { pos: V2; place: string | null; i: number }[] = [];
  for (const j of roadJunctions(world)) { const i = along(j, SUPPLY_NET.onRouteM + SUPPLY_NET.stepM / 2); if (i >= 0) js.push({ pos: j, place: null, i }); }
  for (const o of world.objectives) {
    const i = along(o.pos, SUPPLY_NET.placeOnRouteM);
    if (i < 0) continue;
    const near = js.find((j) => dist(j.pos, o.pos) <= SUPPLY_NET.placeOnRouteM);
    if (near) near.place = o.id;
    else js.push({ pos: o.pos, place: o.id, i });
  }
  js.sort((p, q) => p.i - q.i);
  return js.map((j) => ({ pos: j.pos, place: j.place }));
}

/** A network route in the planners' shape. */
function shaped(world: World, subject: number, viewer: number, from: V2, to: V2, r: NetRoute, alts: readonly NetRoute[]): FeedRoute {
  if (!r.ok) return NO_ROUTE(from, to);
  const fd = fieldFor(world, subject, viewer);
  const t = fd ? traceIn(fd, to) : null;
  return {
    ok: true, from, to, path: r.path, lengthM: r.lengthM, crossings: crossingsOn(world, r.path), junctions: junctionsOn(world, r.path),
    trace: t ? t.trace : 'open', neckM: t ? t.neckM : SUPPLY_NET.clearCapM * 2, neckAt: t ? t.neckAt : null, fireM: r.fireM, trucksPerMin: trucksPerMin(world, r),
    detoursM: alts.slice(1).map((a) => a.lengthM),
  };
}

/** The line of communication that feeds `point` from `faction`'s capital. */
export function feedRoute(world: World, faction: number, point: V2): FeedRoute {
  if (!networkOn()) return legacyRoute(world, world.hqPos(faction), point);
  const fd = fieldFor(world, faction, faction);
  return shaped(world, faction, faction, world.hqPos(faction), point, capitalRoute(world, faction, fd, point), []);
}

/** The same with its detours counted (`detoursM`): up to SUPPLY_NET.altMax routes are traced (a few floods, kept with the field). */
export function feedRoutes(world: World, faction: number, point: V2): FeedRoute[] {
  if (!networkOn()) return [legacyRoute(world, world.hqPos(faction), point)];
  const fd = fieldFor(world, faction, faction);
  const rs = capitalRoutes(world, faction, fd, point);
  return rs.length === 0 ? [NO_ROUTE(world.hqPos(faction), point)] : rs.map((r, i) => shaped(world, faction, faction, world.hqPos(faction), point, r, i === 0 ? rs : []));
}

/**
 * The route that feeds the stretch of `enemy`'s line round `point`, as `faction` can work it out: the map (the enemy
 * capital, the roads, the standing bridges) and the ground `faction` knows to be denied to him (its own units and
 * its friends'). It never reads the enemy's stocks or orders.
 */
export function enemyFeedRoute(world: World, faction: number, enemy: number, point: V2): FeedRoute {
  if (!networkOn()) return legacyRoute(world, world.hqPos(enemy), point);
  const fd = fieldFor(world, enemy, faction);
  return shaped(world, enemy, faction, world.hqPos(enemy), point, capitalRoute(world, enemy, fd, point), []);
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
    // A crossing may say how many decks it is (`decks`: a fordable stretch has one every RIVER.fordLaneM, fordDecks.ts;
    // a pontoon is a share of one): each passes the table's squad flow. Without it: one deck. Trucks: no ford, as before.
    const decks = Math.max(0.1, (c as { decks?: number }).decks ?? 1);
    squads = Math.min(squads, (decks * 60) / CROSSING.squad.releaseS);
  }
  return { trucksPerMin: trucks, squadsPerMin: squads, secondsFor: (n) => (squads === Infinity ? 0 : (n / squads) * 60) };
}

/**
 * What closing the network at `at` costs the side fed from `source` (a capital): the summed weight of the `fed`
 * points that lose their line of communication when the truck grid is shut within SUPPLY_NET.closeM of `at` and
 * traced again (none left, or the best detour costs more than detourRatio x the route + detourSlackM). Where no road
 * passes `at` a route simply bends round a point, so there the test is stage C's: the point's route passes within
 * placeOnRouteM x 1.5 of `at`. `viewer`: the side that asks (what it knows of the ground is used); -1: the bare map.
 */
export function feedLossAt(world: World, source: V2, at: V2, fed: readonly { readonly pos: V2; readonly weight: number }[], viewer = -1): number {
  const subject = networkOn() ? world.factions.findIndex((f) => dist(world.hqPos(f.id), source) < 1) : -1;
  if (subject < 0) {
    let lost = 0;
    for (const p of fed) {
      if (p.weight <= 0) continue;
      const r = legacyRoute(world, source, p.pos);
      if (r.ok && distToRoute(r, at) <= SUPPLY_LINES.placeOnRouteM * 1.5) lost += p.weight;
    }
    return lost;
  }
  return lossIfClosed(world, subject, fieldFor(world, subject, viewer), at, fed);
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
  return routeDist(r.path, p);
}
