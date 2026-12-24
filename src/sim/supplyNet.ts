import { CROSSING, deckShare, truckFlowPerMin } from './crossingTable';
import { neckOf, shouldersWanted, type Neck } from './neck';
import { logisticsRules } from './settlements';
import { cellOf, cellPos, enemyField, nearCell, staticGrid, supplyField, traceIn, truckFlood, truckPos, type StaticGrid, type SupplyField, type SupplySource, type Trace, type TruckFlood } from './supplyField';
import { SUPPLY_NET } from './supplyTable';
import { crossings, type Crossing } from './terrainai';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage D, step 1c: THE NETWORK the planners ask (through supplyLines.ts, their one door). Its links are the
 * cells of the truck grid of supplyField.ts (roads cheap, open ground dear, bridges and pontoons the only doors over
 * a river, fords for men only, denied ground shut, ground under fire dear); its nodes are the capital and the stocked
 * places. Every route is read off a flood's parent pointers, so a question costs a walk along the answer:
 *
 *   capital route    the line of communication capital -> point (what an operation plans with and what a cut starves);
 *   feed route       nearest stocked source -> point (what the trucks drive; the supply point is walked back along it);
 *   alternatives     the next-best routes when the cells of the ones found cost altPenalty times more (detours);
 *   closing a point  a re-trace with the grid shut within closeM of it: what loses its route, or whose detour costs too much.
 *
 * Floods beyond the field's own are made on demand and kept with the field they were made from (a new field, new answers).
 */

export interface NetRoute {
  readonly ok: boolean;
  /** Cells source -> point, and the same as points (the source's place, the cells' road points, the point itself). */
  readonly cells: readonly number[];
  readonly path: readonly V2[];
  readonly lengthM: number;
  /** Cost in road metres and metres under fire on it. */
  readonly costM: number;
  readonly fireM: number;
  readonly source: SupplySource | null;
}

const NO_NET_ROUTE: NetRoute = { ok: false, cells: [], path: [], lengthM: 0, costM: Infinity, fireM: 0, source: null };

interface Extra { capital?: TruckFlood; map?: TruckFlood; alts: Map<number, NetRoute[]>; closed: Map<number, TruckFlood>; trucks?: TruckFlood }
const extras = new WeakMap<object, Extra>();
const extraOf = (key: object): Extra => {
  let e = extras.get(key);
  if (!e) extras.set(key, (e = { alts: new Map(), closed: new Map() }));
  return e;
};
/** Map-only answers (no field: nothing known of the enemy's dispositions) are kept per static grid and subject. */
const mapKeys = new WeakMap<StaticGrid, Map<number, object>>();
const mapKey = (g: StaticGrid, subject: number): object => {
  let m = mapKeys.get(g);
  if (!m) mapKeys.set(g, (m = new Map()));
  let k = m.get(subject);
  if (!k) m.set(subject, (k = {}));
  return k;
};

const lookCells = (g: StaticGrid): number => Math.max(1, Math.round(SUPPLY_NET.neckLookM / g.cell));

function capitalCell(world: World, g: StaticGrid, subject: number, deny: Uint8Array | null): number {
  const hq = world.hqPos(subject);
  return nearCell(g, cellOf(g, hq), 4, (k) => g.truck[k] === 1 && (!deny || deny[k] !== 2));
}

/** On-demand floods: how many were made (all, and in the busiest tick), and how many were put off by the budget. For the tests and the profile. */
export const NET_FLOODS = { made: 0, worstTick: 0, deferred: 0 };
const floodTick = new WeakMap<World, { tick: number; n: number; alts: number }>();
function countFlood(world: World, mayRefuse: boolean): boolean {
  let c = floodTick.get(world);
  if (!c || c.tick !== world.tick) floodTick.set(world, (c = { tick: world.tick, n: 0, alts: 0 }));
  if (mayRefuse && c.alts >= SUPPLY_NET.floodsPerTick) { NET_FLOODS.deferred++; return false; }
  if (mayRefuse) c.alts++;
  c.n++;
  NET_FLOODS.made++;
  if (c.n > NET_FLOODS.worstTick) NET_FLOODS.worstTick = c.n;
  return true;
}

/** The flood from `subject`'s capital alone over the field `fd` (null: over the bare map). */
function capitalFlood(world: World, subject: number, fd: SupplyField | null): TruckFlood {
  const g = fd ? fd.grid : staticGrid(world);
  const e = extraOf(fd ?? mapKey(g, subject));
  if (!e.capital) {
    // (one per field at most, kept with it: a field is rebuilt every 2 s per faction. Counted, never refused: the
    // field's own flood starts from every source and would answer with another route.)
    countFlood(world, false);
    e.capital = truckFlood(g, fd ? fd.deny : null, [capitalCell(world, g, subject, fd ? fd.deny : null)]);
  }
  return e.capital;
}

/** The field's own truck flood (an enemy's field is built without one: made here on first use). */
function feedFlood(fd: SupplyField): TruckFlood {
  if (fd.truckCost.length > 0) return { cost: fd.truckCost, fire: fd.truckFire, parent: fd.truckParent, src: fd.truckSrc };
  const e = extraOf(fd);
  if (!e.trucks) e.trucks = truckFlood(fd.grid, fd.deny, fd.sources.map((s) => s.cell));
  return e.trucks;
}

/** The cell a route to `p` ends in: the nearest cell within the look window the flood reached. */
const endCell = (g: StaticGrid, fl: TruckFlood, p: V2): number => nearCell(g, cellOf(g, p), lookCells(g), (k) => fl.cost[k] < Infinity);

function readRoute(g: StaticGrid, fl: TruckFlood, end: number, to: V2, sources: readonly SupplySource[] | null, from: V2 | null): NetRoute {
  if (end < 0) return NO_NET_ROUTE;
  const cells: number[] = [];
  for (let k = end; k >= 0 && cells.length < 100000; k = fl.parent[k]) cells.push(k);
  cells.reverse();
  const source = sources && fl.src[end] >= 0 ? sources[fl.src[end]] ?? null : null;
  const path: V2[] = [];
  const start = source ? source.pos : from;
  if (start) path.push({ x: start.x, z: start.z });
  for (const k of cells) {
    const p = truckPos(g, k);
    if (path.length === 0 || dist(path[path.length - 1], p) > 1) path.push(p);
  }
  if (dist(path[path.length - 1], to) > 1) path.push({ x: to.x, z: to.z });
  let len = 0;
  for (let i = 1; i < path.length; i++) len += dist(path[i - 1], path[i]);
  return { ok: true, cells, path, lengthM: len, costM: fl.cost[end], fireM: fl.fire[end], source };
}

/** The line of communication from `subject`'s capital to `p`, over field `fd` (null: over the bare map). */
export function capitalRoute(world: World, subject: number, fd: SupplyField | null, p: V2): NetRoute {
  const g = fd ? fd.grid : staticGrid(world);
  const fl = capitalFlood(world, subject, fd);
  return readRoute(g, fl, endCell(g, fl, p), p, null, world.hqPos(subject));
}

/** The route the trucks take to `p`: from the nearest stocked source of the field. */
export function feedRouteIn(fd: SupplyField, p: V2): NetRoute {
  const fl = feedFlood(fd);
  return readRoute(fd.grid, fl, endCell(fd.grid, fl, p), p, fd.sources, null);
}

/** `f`'s own feed route to `p` (trucks: nearest stocked source). */
export function feedOf(world: World, f: number, p: V2): NetRoute {
  const fd = supplyField(world, f);
  return fd ? feedRouteIn(fd, p) : NO_NET_ROUTE;
}

/**
 * The capital route to `p` and its alternatives (detours), best first: each further one is the best route when the
 * cells of those found so far (but for the first and last 2) cost SUPPLY_NET.altPenalty times more; kept when it
 * shares less than altShare of its cells with them and costs (unpenalised) at most altMaxRatio x the best.
 */
export function capitalRoutes(world: World, subject: number, fd: SupplyField | null, p: V2, k: number = SUPPLY_NET.altMax): NetRoute[] {
  const g = fd ? fd.grid : staticGrid(world);
  const first = capitalRoute(world, subject, fd, p);
  if (!first.ok) return [];
  const e = extraOf(fd ?? mapKey(g, subject));
  const end = first.cells[first.cells.length - 1];
  const hit = e.alts.get(end);
  if (hit && hit.length >= Math.min(k, 1)) return hit.slice(0, k).map((r, i) => (i === 0 ? first : r));
  const out = [first];
  const penalty = new Float32Array(g.nx * g.nz).fill(1);
  const usedCells = new Set<number>();
  const src = capitalCell(world, g, subject, fd ? fd.deny : null);
  for (let tries = 1; tries < SUPPLY_NET.altMax; tries++) {
    const last = out[out.length - 1];
    // (the route and the cells beside it: the other side of the same road is not a detour)
    last.cells.forEach((c, i) => {
      if (i < 2 || i >= last.cells.length - 2) return;
      const ci = c % g.nx;
      const cj = (c / g.nx) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (ci + di < 0 || cj + dj < 0 || ci + di >= g.nx || cj + dj >= g.nz) continue;
        const q = (cj + dj) * g.nx + ci + di;
        penalty[q] = SUPPLY_NET.altPenalty;
        usedCells.add(q);
      }
    });
    if (!countFlood(world, true)) return out; // (over the tick's budget: what is found so far, not kept)
    const fl = truckFlood(g, fd ? fd.deny : null, [src], null, penalty);
    if (!(fl.cost[end] < Infinity)) break;
    const r = readRoute(g, fl, end, p, null, world.hqPos(subject));
    const shared = r.cells.filter((c) => usedCells.has(c)).length / Math.max(1, r.cells.length);
    if (shared >= SUPPLY_NET.altShare) break;
    // its real cost: without the penalty
    let cost = 0;
    let fire = 0;
    for (let i = 1; i < r.cells.length; i++) {
      const a = r.cells[i - 1];
      const b = r.cells[i];
      const len = dist(cellPos(g, a), cellPos(g, b));
      const under = fd ? fd.deny[b] === 1 : false;
      cost += len * (g.road[a] && g.road[b] ? 1 : SUPPLY_NET.offRoadCost) * (under ? SUPPLY_NET.fireCost : 1);
      if (under) fire += len;
    }
    if (cost > first.costM * SUPPLY_NET.altMaxRatio + SUPPLY_NET.detourSlackM) break;
    out.push({ ...r, costM: cost, fireM: fire });
  }
  e.alts.set(end, out);
  return out.slice(0, k);
}

/** The flood from the capital with the grid shut within SUPPLY_NET.closeM of `at`. */
function closedFlood(world: World, subject: number, fd: SupplyField | null, at: V2): TruckFlood {
  const g = fd ? fd.grid : staticGrid(world);
  const e = extraOf(fd ?? mapKey(g, subject));
  const key = cellOf(g, at);
  let fl = e.closed.get(key);
  if (!fl) {
    const closed = new Uint8Array(g.nx * g.nz);
    const r = SUPPLY_NET.closeM;
    const i0 = Math.max(0, Math.floor((at.x - r) / g.cell));
    const i1 = Math.min(g.nx - 1, Math.floor((at.x + r) / g.cell));
    const j0 = Math.max(0, Math.floor((at.z - r) / g.cell));
    const j1 = Math.min(g.nz - 1, Math.floor((at.z + r) / g.cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot((i + 0.5) * g.cell - at.x, (j + 0.5) * g.cell - at.z) <= r) closed[j * g.nx + i] = 1;
    countFlood(world, false);
    fl = truckFlood(g, fd ? fd.deny : null, [capitalCell(world, g, subject, fd ? fd.deny : null)], closed);
    if (e.closed.size > 64) e.closed.clear();
    e.closed.set(key, fl);
  }
  return fl;
}

/** Is there a road within SUPPLY_NET.closeM of `at`? (Open ground cannot be closed at a point: a route bends round it.) */
function roadNear(g: StaticGrid, at: V2): boolean {
  const r = SUPPLY_NET.closeM;
  const i0 = Math.max(0, Math.floor((at.x - r) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.floor((at.x + r) / g.cell));
  const j0 = Math.max(0, Math.floor((at.z - r) / g.cell));
  const j1 = Math.min(g.nz - 1, Math.floor((at.z + r) / g.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (g.road[j * g.nx + i]) return true;
  return false;
}

export const routeDist = (path: readonly V2[], p: V2): number => {
  let bd = Infinity;
  for (const q of path) bd = Math.min(bd, dist(p, q));
  return bd;
};

/**
 * What closing the network at `at` costs `subject`: the summed weight of the `fed` points that lose their capital
 * route (none left, or the best detour costs more than detourRatio x the route + detourSlackM). REAL: the grid is shut
 * within closeM of `at` and traced again. Where no road passes `at` (open country: any route bends round a point) the
 * test is whether the point's route passes within placeOnRouteM x 1.5 of `at` (stage C's rule): there a point is
 * closed by a force that stands astride the way, not by the point.
 */
export function lossIfClosed(world: World, subject: number, fd: SupplyField | null, at: V2, fed: readonly { readonly pos: V2; readonly weight: number }[]): number {
  const g = fd ? fd.grid : staticGrid(world);
  const base = capitalFlood(world, subject, fd);
  const retrace = roadNear(g, at);
  const after = retrace ? closedFlood(world, subject, fd, at) : null;
  let lost = 0;
  for (const p of fed) {
    if (p.weight <= 0) continue;
    const end = endCell(g, base, p.pos);
    if (end < 0) continue;
    if (after) {
      const e2 = endCell(g, after, p.pos);
      const c2 = e2 < 0 ? Infinity : after.cost[e2];
      if (c2 > base.cost[end] * SUPPLY_NET.detourRatio + SUPPLY_NET.detourSlackM) lost += p.weight;
    } else {
      const r = readRoute(g, base, end, p.pos, null, world.hqPos(subject));
      if (routeDist(r.path, at) <= SUPPLY_NET.placeOnRouteM * 1.5) lost += p.weight;
    }
  }
  return lost;
}

/** The crossings (bridges, pontoons, fords beside it) within SUPPLY_NET.onRouteM of a route, in order from the source. */
export function crossingsOn(world: World, path: readonly V2[]): Crossing[] {
  const within = SUPPLY_NET.onRouteM + SUPPLY_NET.stepM / 2;
  const hit: { c: Crossing; i: number }[] = [];
  for (const c of crossings(world)) {
    if (c.kind === 'pass') continue;
    let bi = -1;
    let bd = within;
    for (let i = 0; i < path.length; i++) { const d = dist(c.pos, path[i]); if (d <= bd) { bd = d; bi = i; } }
    if (bi >= 0) hit.push({ c, i: bi });
  }
  return hit.sort((a, b) => a.i - b.i).map((h) => h.c);
}

/** Trucks a minute a route passes: its narrowest deck (crossingTable; a pontoon passes its share, a ford none), halved under interdiction. */
export function trucksPerMin(world: World, r: NetRoute): number {
  let t = Infinity;
  for (const c of crossingsOn(world, r.path)) {
    if (c.kind === 'ford') continue; // a ford beside the road: the trucks' route does not use it
    t = Math.min(t, truckFlowPerMin() * deckShare(c.feature?.kind));
  }
  if (r.fireM > SUPPLY_NET.fireOkM) t = (t === Infinity ? 60 / CROSSING.truck.passS * 4 : t) * SUPPLY_NET.interdictedCapacity;
  return t;
}

// ------------------------------------------------------------------------------------------------ reach and corridor

/** A supply truck's speed on a road (m/s): its table speed x the tempo multiplier (movement.speedOf). */
export const truckSpeed = (world: World): number =>
  Math.max(0.5, (world.data.units.get('supply_truck')?.speed ?? 3) * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1));

/** Cargo a minute `u` uses while it fires (its weapon's cost per shot over its interval, in cargo units). */
export const fireSpPerMin = (u: Unit): number => (u.primary && u.primary.interval > 0 ? (u.primary.ammoCost / u.primary.interval) * 60 * u.def.supplyDemand : 0);

export interface Reach {
  /** The line of communication to the objective over the map as it will be when taken (its own ground no longer denied), and today's trace of the start. */
  readonly route: NetRoute;
  readonly trace: Trace;
  /** The nearest stocked, linked depot to the objective and its distance (m; Infinity: none). */
  readonly nextDepot: string | null;
  readonly depotM: number;
  /** Cargo a minute the force uses in contact, what the route and the trucks can bring, their ratio. */
  readonly demandSpMin: number;
  readonly capacitySpMin: number;
  readonly liftSpMin: number;
  readonly deliveredSpMin: number;
  readonly ratio: number;
  /** Minutes of fire in the force's own pouches, and when it culminates at this ratio (s; null: it does not). */
  readonly minutesOfFire: number;
  readonly culminatesInS: number | null;
}

/**
 * docs/SUPPLY_DESIGN.md 5.3 `reach`: can `force` be fed at `to`, starting from `from`? The planners' culmination
 * estimate. `trucks`: trucks the side can spare for it (default: its fleet x the force's share of its field units).
 */
export function reach(world: World, f: number, from: V2, to: V2, force: readonly Unit[], trucks?: number): Reach {
  const fd = supplyField(world, f);
  const route = capitalRoute(world, f, null, to);
  const trace: Trace = fd ? traceIn(fd, from).trace : 'open';
  let nextDepot: string | null = null;
  let depotM = Infinity;
  for (const s of fd?.sources ?? []) {
    if (!s.linked) continue;
    const d = dist(s.pos, to);
    if (d < depotM) { depotM = d; nextDepot = s.placeId; }
  }
  if (!fd) { depotM = dist(world.hqPos(f), to); nextDepot = `cap:${f}`; }
  let demand = 0;
  let pouches = 0;
  for (const u of force) { demand += fireSpPerMin(u) * SUPPLY_NET.dutyInContact; pouches += u.ammo * u.def.supplyDemand; }
  const load = logisticsRules(world).truck_capacity ?? 40;
  let fleet = trucks ?? -1;
  if (fleet < 0) {
    let all = 0;
    let field = 0;
    for (const u of world.unitsOf(f)) {
      if (u.hp <= 0) continue;
      if (isSupplyTruck(u.def)) all++;
      else if (!u.fixed && u.primary) field++;
    }
    fleet = field > 0 ? (all * force.length) / field : all;
  }
  const speed = truckSpeed(world);
  const tripM = route.ok ? Math.min(route.lengthM, depotM === Infinity ? route.lengthM : depotM * 1.2) : depotM;
  const roundS = (2 * tripM) / speed + SUPPLY_NET.turnaroundS;
  const lift = roundS > 0 ? (fleet * load * 60) / roundS : 0;
  const tpm = route.ok ? trucksPerMin(world, route) : 0;
  const capacity = tpm === Infinity ? Infinity : tpm * load;
  const delivered = route.ok ? Math.min(capacity, lift) : 0;
  const ratio = demand > 0 ? delivered / demand : Infinity;
  const minutes = demand > 0 ? pouches / demand : Infinity;
  return {
    route, trace, nextDepot, depotM, demandSpMin: demand, capacitySpMin: capacity, liftSpMin: lift, deliveredSpMin: delivered, ratio, minutesOfFire: minutes,
    culminatesInS: ratio < 1 && demand > 0 ? (pouches / (demand - delivered)) * 60 : null,
  };
}

export interface Corridor {
  /** neck.ts's corridor (stations, shoulders) against the SAME walls the denial field was stamped from. */
  readonly geometry: Neck;
  /** The narrower of the corridor's geometric neck and the trace's neck at the head (m), where it is, and the head's trace. */
  readonly neckM: number;
  readonly neckAt: V2 | null;
  readonly trace: Trace;
  readonly shouldersNeeded: number;
}

/**
 * docs/SUPPLY_DESIGN.md 5.3 `corridorOf`: the corridor base -> head of an arm of `f`. ONE corridor model: the
 * geometry is neck.ts's `neckOf` (what sectorAxis.shoulders and defence.counterNeck read), fed with the walls of the
 * denial field (the known hostile units that deny ground: `SupplyField.walls`), and the trace's neck at the head is
 * read beside it. The table width is one number (NECK.minWidthM = SUPPLY_NET.openNeckM).
 */
export function corridorOf(world: World, f: number, base: V2, head: V2): Corridor {
  const fd = supplyField(world, f);
  const geometry = neckOf(base, head, fd ? fd.walls : []);
  const t = fd ? traceIn(fd, head) : null;
  const traceNeck = t ? t.neckM : Infinity;
  const geo = geometry.neck ? geometry.widthM : Infinity;
  return {
    geometry, neckM: Math.min(geo, traceNeck), neckAt: geo <= traceNeck ? (geometry.neck?.at ?? null) : (t?.neckAt ?? null), trace: t ? t.trace : 'open',
    shouldersNeeded: shouldersWanted(geometry).length,
  };
}

/** The field of `subject` for a question of `viewer` (-1: the bare map, nothing known). */
export const fieldFor = (world: World, subject: number, viewer: number): SupplyField | null =>
  viewer < 0 ? null : viewer === subject ? supplyField(world, subject) : enemyField(world, viewer, subject);
