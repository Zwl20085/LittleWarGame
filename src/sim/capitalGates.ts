import type { MusterRules } from '../data/types';
import type { CityDef } from './mapdef';
import { Ground, type Terrain } from './terrain';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 capital gates (owner rule "all units come out from the capital", muster.ts).
 *
 * 6.0: a capital with ring roads (capitalRoads.ts) has its gates where the avenues meet the outer ring: a unit that comes
 * out stands on the road to its front and on the ring to every other. Up to `gates_max` of them, spread round the town.
 *
 * On a map without rings (labs, tests) a gate is where one of the map's roads leaves the capital's built-up area: the
 * road's crossing of the capital town circle, moved `gate_inset_m` back along the road into the town. Crossings closer
 * than `gate_min_sep_deg` round the HQ are one gate; at most `gates_max` are kept (farthest-apart
 * selection from the crossing nearest the forward direction); fewer than `gates_min` are filled with
 * radial gates (forward first). Each gate carries its muster field anchor: beside the road,
 * `field_min_m` beyond the gate, on open, foot-passable, off-road ground.
 *
 * Derived once per terrain and city (cached), from map data and the foot nav grid only:
 * deterministic, no RNG.
 */
export interface CapitalGate {
  /** On the road, gate_inset_m inside the built-up edge (snapped to foot-passable ground). */
  readonly pos: V2;
  /** Unit vector: the way out of the town through this gate. */
  readonly out: V2;
  /** Muster field anchor (off the road, field_min_m beyond the gate). */
  readonly field: V2;
  /** Bearing of the gate from the HQ (rad). */
  readonly angle: number;
  /** True for a gate on a map road (false: a radial fallback gate). */
  readonly onRoad: boolean;
  /** 0 = the gate nearest the forward direction, then the farthest from those before it: the n gates with rank < n are well spread (muster.ts). */
  readonly rank: number;
}

/** Capital built-up radius when the map has no capital town entry (mapgen capitals: 190 m). */
const FALLBACK_TOWN_R = 190;
/** Step when walking along a road polyline (m). */
const WALK_STEP_M = 4;
/** Side offsets tried for the field anchor, as multiples of field_road_offset_m. */
const SIDE_OFFSETS = [1, 1.5, 2, 3] as const;
/** Foot nav used for the derivation (the infantry grid). */
const FOOT_SLOPE_DEG = 35;

interface Crossing {
  readonly angle: number;
  readonly edge: V2;
  readonly road: number;
  readonly seg: number;
  readonly t: number;
  /** Walking toward higher point indices leaves the town. */
  readonly outward: boolean;
}

const cache = new WeakMap<Terrain, Map<string, readonly CapitalGate[]>>();

/** The capital gates of faction `f` (cached per terrain, city and gate rules). */
export function capitalGates(world: World, f: number, m: MusterRules): readonly CapitalGate[] {
  let byKey = cache.get(world.terrain);
  if (!byKey) {
    byKey = new Map();
    cache.set(world.terrain, byKey);
  }
  const cityIdx = world.factions[f]?.cityIdx ?? f;
  const key = `${cityIdx}|${m.gate_inset_m}|${m.gate_min_sep_deg}|${m.gates_min}|${m.gates_max}|${m.field_min_m}|${m.field_road_offset_m}|${m.field_road_clear_m}`;
  let gates = byKey.get(key);
  if (!gates) {
    gates = deriveGates(world, world.map.cities[cityIdx], m);
    byKey.set(key, gates);
  }
  return gates;
}

/** Built-up radius of a capital: the map's capital town entry at its HQ, else FALLBACK_TOWN_R. */
export function capitalTownRadius(world: World, city: CityDef): number {
  let r = townR.get(city);
  if (r === undefined) townR.set(city, r = townRadiusOf(world, city));
  return r;
}
/** (the map does not change, and every unit that walks asks it: storms.ts) */
const townR = new WeakMap<CityDef, number>();

function townRadiusOf(world: World, city: CityDef): number {
  let best = -1;
  let bd = 60;
  for (const t of world.map.towns) {
    const d = Math.hypot(t.x - city.hq.x, t.z - city.hq.z);
    if (d < bd && (t.kind === 'capital' || t.kind === undefined || t.kind === 'city')) {
      bd = d;
      best = t.r;
    }
  }
  return best > 0 ? best : FALLBACK_TOWN_R;
}

function deriveGates(world: World, city: CityDef, m: MusterRules): readonly CapitalGate[] {
  const R = capitalTownRadius(world, city);
  const fwd = city.forwardDeg * DEG;
  const ringed = selectCrossings((city.ring?.gates ?? []).map((g) => ({ ...g, angle: headingTo(city.hq, g.at) })), fwd, m.gates_max)
    .map((g, rank) => ringGate(world, city, R, g, rank, m)).filter((g) => g !== null);
  const picked = ringed.length > 0 ? [] : selectCrossings(clusterCrossings(roadCrossings(world, city.hq, R), m.gate_min_sep_deg * DEG), fwd, m.gates_max);
  const gates = [...ringed, ...picked.map((c, rank) => roadGate(world, city, R, c, rank, m))];
  fillRadial(world, city, R, gates, m);
  // Bearing order (stable gate indices for the per-gate clocks).
  return gates.sort((a, b) => a.angle - b.angle);
}

/** Every crossing of a map road with the circle (c, R). */
function roadCrossings(world: World, c: V2, R: number): Crossing[] {
  const out: Crossing[] = [];
  world.map.roads.forEach((road, ri) => {
    for (let s = 0; s < road.length - 1; s++) {
      const a = road[s];
      const b = road[s + 1];
      const da = dist(a, c) - R;
      const db = dist(b, c) - R;
      if ((da < 0) === (db < 0)) continue;
      const t = circleT(a, b, c, R, da < 0);
      const edge = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      out.push({ angle: headingTo(c, edge), edge, road: ri, seg: s, t, outward: db >= 0 });
    }
  });
  return out.sort((p, q) => p.angle - q.angle || p.road - q.road || p.seg - q.seg);
}

/** Parameter t on a→b where |p − c| = R (the root inside the segment; `aInside` picks the exit root). */
function circleT(a: V2, b: V2, c: V2, R: number, aInside: boolean): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const fx = a.x - c.x;
  const fz = a.z - c.z;
  const A = dx * dx + dz * dz;
  const B = 2 * (fx * dx + fz * dz);
  const C = fx * fx + fz * fz - R * R;
  const disc = Math.max(0, B * B - 4 * A * C);
  const t = A > 0 ? (-B + (aInside ? 1 : -1) * Math.sqrt(disc)) / (2 * A) : 0;
  return Math.min(1, Math.max(0, t));
}

/** Crossings within `sep` (rad) of the cluster's first are one gate (the middle one); wraps at ±π. */
function clusterCrossings(xs: readonly Crossing[], sep: number): Crossing[] {
  if (xs.length === 0) return [];
  const groups: Crossing[][] = [];
  for (const x of xs) {
    const g = groups[groups.length - 1];
    if (g && x.angle - g[0].angle < sep) g.push(x);
    else groups.push([x]);
  }
  if (groups.length > 1) {
    const first = groups[0];
    const last = groups[groups.length - 1];
    if (first[0].angle + 2 * Math.PI - last[0].angle < sep) {
      groups[0] = [...last, ...first];
      groups.pop();
    }
  }
  return groups.map((g) => g[Math.floor(g.length / 2)]);
}

/** At most `max` crossings in order of rank, spread round the town: the one nearest `forward` first, then farthest-apart. */
function selectCrossings<T extends { readonly angle: number }>(xs: readonly T[], forward: number, max: number): T[] {
  if (xs.length === 0) return [];
  const left = [...xs];
  let i0 = 0;
  for (let i = 1; i < left.length; i++) if (Math.abs(angleDiff(left[i].angle, forward)) < Math.abs(angleDiff(left[i0].angle, forward))) i0 = i;
  const out = [left.splice(i0, 1)[0]];
  while (out.length < max && left.length > 0) {
    let bi = 0;
    let bd = -1;
    left.forEach((x, i) => {
      const d = Math.min(...out.map((o) => Math.abs(angleDiff(o.angle, x.angle))));
      if (d > bd) {
        bd = d;
        bi = i;
      }
    });
    out.push(left.splice(bi, 1)[0]);
  }
  return out;
}

/** Walk `metres` along road `ri` from (seg, t), toward higher indices when `up`; clamps at the ends. */
function walkRoad(world: World, ri: number, seg: number, t: number, up: boolean, metres: number): { p: V2; dir: V2 } {
  const road = world.map.roads[ri];
  let s = seg;
  let u = t;
  let left = metres;
  for (;;) {
    const a = road[s];
    const b = road[s + 1];
    const L = dist(a, b);
    const dir = L > 1e-6 ? { x: ((b.x - a.x) / L) * (up ? 1 : -1), z: ((b.z - a.z) / L) * (up ? 1 : -1) } : { x: 1, z: 0 };
    const room = up ? (1 - u) * L : u * L;
    if (left <= room || (up ? s + 1 >= road.length - 1 : s <= 0)) {
      const k = L > 1e-6 ? Math.min(left, room) / L : 0;
      const tt = up ? u + k : u - k;
      const p = { x: a.x + (b.x - a.x) * tt, z: a.z + (b.z - a.z) * tt };
      // Past a road end: carry on straight.
      const over = Math.max(0, left - room);
      return { p: { x: p.x + dir.x * over, z: p.z + dir.z * over }, dir };
    }
    left -= room;
    s += up ? 1 : -1;
    u = up ? 0 : 1;
  }
}

/** The gate at an avenue's junction with the outer ring; null when no foot unit can stand near it. */
function ringGate(world: World, city: CityDef, R: number, g: { readonly at: V2; readonly out: V2; readonly angle: number }, rank: number, m: MusterRules): CapitalGate | null {
  const pos = world.nav(false, FOOT_SLOPE_DEG).nearestPassable(g.at, 30);
  if (!pos) return null;
  const far = { x: g.at.x + g.out.x * m.field_min_m, z: g.at.z + g.out.z * m.field_min_m };
  return { pos, out: g.out, field: fieldAnchor(world, city, R, far, g.out, m), angle: g.angle, onRoad: true, rank };
}

function roadGate(world: World, city: CityDef, R: number, c: Crossing, rank: number, m: MusterRules): CapitalGate {
  const nav = world.nav(false, FOOT_SLOPE_DEG);
  const inside = walkRoad(world, c.road, c.seg, c.t, !c.outward, m.gate_inset_m);
  const pos = nav.nearestPassable(inside.p, 30) ?? inside.p;
  // Out along the road until field_min_m beyond the gate (straight line), in WALK_STEP_M steps.
  let walked = 0;
  let at = walkRoad(world, c.road, c.seg, c.t, c.outward, 0);
  while (dist(at.p, pos) < m.field_min_m && walked < m.field_min_m * 3) {
    walked += WALK_STEP_M;
    at = walkRoad(world, c.road, c.seg, c.t, c.outward, walked);
  }
  const out = unit({ x: at.p.x - city.hq.x, z: at.p.z - city.hq.z });
  return { pos, out, field: fieldAnchor(world, city, R, at.p, at.dir, m), angle: headingTo(city.hq, pos), onRoad: true, rank };
}

/** Open ground beside the road at `p`: left side first, then right, at growing offsets; else p. */
function fieldAnchor(world: World, city: CityDef, R: number, p: V2, dir: V2, m: MusterRules): V2 {
  for (const k of SIDE_OFFSETS) {
    for (const side of [1, -1]) {
      const q = { x: p.x - dir.z * side * m.field_road_offset_m * k, z: p.z + dir.x * side * m.field_road_offset_m * k };
      if (openGround(world, q) && clearOfRoad(world, q, m.field_road_clear_m) && dist(q, city.hq) > R) return q;
    }
  }
  return p;
}

/** Foot-passable, no house, not road / town / water / ford ground. */
export function openGround(world: World, q: V2): boolean {
  const g = world.terrain.groundAt(q.x, q.z);
  if (g === Ground.Road || g === Ground.Town || g === Ground.Water || g === Ground.Ford) return false;
  return world.nav(false, FOOT_SLOPE_DEG).passableXZ(q.x, q.z) && world.terrain.buildingH(q.x, q.z) === 0;
}

/** Directions sampled by clearOfRoad. */
const CLEAR_DIRS = 8;

/** No road ground at `r` (and r/2) round q in CLEAR_DIRS directions: off the marching columns' lanes. */
export function clearOfRoad(world: World, q: V2, r: number): boolean {
  for (let k = 0; k < CLEAR_DIRS; k++) {
    const a = (k / CLEAR_DIRS) * 2 * Math.PI;
    for (const d of [r, r / 2]) {
      if (world.terrain.groundAt(q.x + Math.cos(a) * d, q.z + Math.sin(a) * d) === Ground.Road) return false;
    }
  }
  return true;
}

/** Fewer than gates_min: radial gates, the forward direction first, then the widest gaps. */
function fillRadial(world: World, city: CityDef, R: number, gates: CapitalGate[], m: MusterRules): void {
  const sep = m.gate_min_sep_deg * DEG;
  const fwd = city.forwardDeg * DEG;
  const tries = [0, Math.PI / 2, -Math.PI / 2, Math.PI, Math.PI / 4, -Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4].map((d) => fwd + d);
  const nav = world.nav(false, FOOT_SLOPE_DEG);
  for (const a of tries) {
    if (gates.length >= m.gates_min) return;
    if (gates.some((g) => Math.abs(angleDiff(g.angle, a)) < sep)) continue;
    const out = { x: Math.cos(a), z: Math.sin(a) };
    const raw = { x: city.hq.x + out.x * (R - m.gate_inset_m), z: city.hq.z + out.z * (R - m.gate_inset_m) };
    const pos = nav.nearestPassable(raw, 30);
    if (!pos) continue;
    const far = { x: pos.x + out.x * m.field_min_m, z: pos.z + out.z * m.field_min_m };
    if (!world.terrain.inBounds(far.x, far.z)) continue;
    gates.push({ pos, out, field: fieldAnchor(world, city, R, far, out, m), angle: headingTo(city.hq, pos), onRoad: false, rank: gates.length });
  }
}

function unit(v: V2): V2 {
  const l = Math.hypot(v.x, v.z);
  return l > 1e-9 ? { x: v.x / l, z: v.z / l } : { x: 1, z: 0 };
}
