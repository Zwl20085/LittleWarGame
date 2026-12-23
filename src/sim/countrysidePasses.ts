import { at, farmstead, frame, halt, lodge, mill, shape, works, type Frame } from './countrysideSites';
import type { Placer } from './countrysidePlacer';
import { fieldBlockAngle, toRowLine } from './countrysideFieldGrid';
import { ValueNoise } from './noise';
import type { Building } from './terrain';
import type { V2 } from './vec';
import type { RiverDef } from './mapdef';
import { projectOnRiver, widthAtS } from './riverProfile';

/** Half the river's width at `p` on its centre line (6.0: a river varies along its length, riverProfile.ts). */
const halfAt = (rv: RiverDef, p: V2): number => (rv.profile ? widthAtS(rv, projectOnRiver(rv, p).s) : rv.width) / 2;

/**
 * 5.1 countryside passes (countryside.ts runs them in this order): special sites first (rail
 * halts, rail-side works, mills, forest lodges, hamlets), then ribbons along the roads, the suburb
 * fringe and the farmsteads across the open country. Each walks a fixed order and draws from the
 * placer's RNG only, so the result is a pure function of the map.
 */

/** Painted road half-width (terrain.paintGround). */
const ROAD_HALF = 8;
/** Road spots count as open country (hamlet candidates) below this ribbon reach. */
const R_OPEN = 0.85;

/** Walk a polyline at steps drawn by `step`, calling fn(point, unit tangent, arc length). */
function walk(pts: ReadonlyArray<V2>, step: () => number, fn: (p: V2, ux: number, uz: number, arc: number) => void): void {
  let next = step() * 0.5; // first site half a step in, so short lines get one too
  let acc = 0;
  for (let s = 0; s < pts.length - 1; s++) {
    const a = pts[s];
    const b = pts[s + 1];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 1) continue;
    const ux = (b.x - a.x) / L;
    const uz = (b.z - a.z) / L;
    for (; next <= acc + L; next += step()) fn({ x: a.x + ux * (next - acc), z: a.z + uz * (next - acc) }, ux, uz, next);
    acc += L;
  }
}

const rangeStep = (P: Placer, r: readonly [number, number]) => (): number => P.rng.range(r[0], r[1]);
const randInt = (P: Placer, r: readonly [number, number]): number => r[0] + Math.floor(P.rng.next() * (r[1] - r[0] + 1));

/** Try a site on the first, then the other side of a line. */
function bothSides(P: Placer, p: V2, ux: number, uz: number, make: (f: Frame) => Building[], site: Parameters<Placer['tryPlace']>[1], opts = {}): boolean {
  const first = P.rng.chance(0.5) ? 1 : -1;
  for (const side of [first, -first]) if (P.tryPlace(make(frame(p, ux, uz, side)), site, opts)) return true;
  return false;
}

/** Nearest settlement (any kind) to p: its centre, radius and distance from the centre. */
function nearestTown(P: Placer, p: V2): { r: number; d: number; kind: string } {
  let best = { r: 0, d: Infinity, kind: 'village' };
  for (const tw of P.t.def.towns) {
    const d = Math.hypot(tw.x - p.x, tw.z - p.z);
    if (d - tw.r < best.d - best.r) best = { r: tw.r, d, kind: tw.kind ?? 'village' };
  }
  return best;
}

export function haltsPass(P: Placer): void {
  const R = P.field.rules;
  for (const line of P.t.def.rails ?? []) {
    walk(line.pts, rangeStep(P, R.haltEveryM), (p, ux, uz) => {
      const n = nearestTown(P, p);
      if (n.d - n.r < 30) return;
      // The full halt, else a bare station with its goods shed.
      const houses = randInt(P, R.haltHouses);
      if (!bothSides(P, p, ux, uz, (f) => halt(f, P.rng, R.clear.railM, houses), 'halt')) bothSides(P, p, ux, uz, (f) => halt(f, P.rng, R.clear.railM, 0), 'halt');
    });
  }
}

export function worksPass(P: Placer): void {
  const R = P.field.rules;
  for (const line of P.t.def.rails ?? []) {
    for (const pts of [line.pts, [...line.pts].reverse()]) {
      const n = nearestTown(P, pts[0]);
      if ((n.kind !== 'city' && n.kind !== 'capital') || n.d > n.r || !P.rng.chance(R.worksP)) continue;
      let done = false;
      walk(pts, () => 30, (p, ux, uz) => {
        const m = nearestTown(P, p);
        if (done || m.d - m.r < 70 || m.d - m.r > 400) return;
        done = bothSides(P, p, ux, uz, (f) => works(f, P.rng, R.clear.railM), 'works');
      });
    }
  }
}

export function millsPass(P: Placer): void {
  const R = P.field.rules;
  for (const rv of P.t.def.rivers) {
    walk(rv.points, rangeStep(P, R.millEveryM), (p, ux, uz) => {
      if (P.field.roads.nearest(p.x, p.z).d > 220 && P.rng.chance(0.5)) return;
      bothSides(P, p, ux, uz, (f) => mill(f, P.rng, halfAt(rv, p) + 12), 'mill', { bank: true });
    });
  }
}

export function lodgesPass(P: Placer): void {
  const R = P.field.rules;
  for (const road of P.t.def.roads) {
    walk(road, rangeStep(P, R.lodgeEveryM), (p, ux, uz) => {
      // Roads keep ~25 m off the woods: look for forest beside the road, not on it.
      if (Math.max(P.field.forestShare(p.x - uz * 30, p.z + ux * 30), P.field.forestShare(p.x + uz * 30, p.z - ux * 30)) < 0.45) return;
      bothSides(P, p, ux, uz, (f) => lodge(f, P.rng, ROAD_HALF + P.rng.range(5, 14)), 'lodge', { forest: true });
    });
  }
}

/** Road forks / crossings outside settlements (two roads meet or part within a few metres). */
function junctions(P: Placer): V2[] {
  const out: V2[] = [];
  P.t.def.roads.forEach((road, li) => {
    let was = false;
    walk(road, () => 16, (p) => {
      const near = P.field.roads.nearest(p.x, p.z, li).d < 6;
      if (near !== was && !out.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 90)) out.push(p);
      was = near;
    });
  });
  return out;
}

/** One house fronting the nearest road at q (or turned to the regional grain away from roads). */
export function frontingHouse(P: Placer, q: V2, id: Parameters<typeof shape>[0]): Building {
  const s = shape(id, P.rng);
  const r = P.field.roads.nearest(q.x, q.z);
  if (r.d < 45 && r.d > ROAD_HALF + 2) {
    const side = (q.x - r.px) * -r.uz + (q.z - r.pz) * r.ux > 0 ? 1 : -1;
    const f = frame({ x: r.px, z: r.pz }, r.ux, r.uz, side);
    return at(f, 0, Math.max(P.field.rules.clear.roadClearM + 0.5 + s.d / 2, r.d), s);
  }
  const g = P.field.grain(q.x, q.z) + (P.rng.chance(0.5) ? 0 : Math.PI / 2);
  return at(frame(q, Math.cos(g), Math.sin(g), 1), 0, 0, s);
}

/** Hamlet spots on roads in open country (far from the settlements' ribbons). */
function openRoadSpots(P: Placer): V2[] {
  const out: V2[] = [];
  for (const road of P.t.def.roads) {
    walk(road, rangeStep(P, P.field.rules.roadHamletEveryM), (p) => {
      if (P.field.reach(p.x, p.z) < R_OPEN) out.push(p);
    });
  }
  return out;
}

/** Hamlet spots on stream sides, above the flood plain. */
function streamSpots(P: Placer): V2[] {
  const out: V2[] = [];
  for (const rv of P.t.def.rivers) {
    walk(rv.points, rangeStep(P, P.field.rules.streamHamletEveryM), (p, ux, uz) => {
      const side = P.rng.chance(0.5) ? 1 : -1;
      const off = halfAt(rv, p) + P.field.rules.floodM + 30;
      out.push({ x: p.x - uz * side * off, z: p.z + ux * side * off });
    });
  }
  return out;
}

/** A house (or a farmstead) fronting the road `along` m from the road point nearest J. */
function hamletPlot(P: Placer, J: V2, along: number): Building[] {
  const r0 = P.field.roads.nearest(J.x, J.z);
  const r = P.field.roads.nearest(r0.px + r0.ux * along, r0.pz + r0.uz * along);
  const f = frame({ x: r.px, z: r.pz }, r.ux, r.uz, P.rng.chance(0.5) ? 1 : -1);
  const front = P.field.rules.clear.roadClearM + P.rng.range(0.5, 5);
  if (P.rng.chance(0.3)) return farmstead(f, P.rng, front);
  const id = P.rng.chance(0.08) ? 'inn' : P.rng.chance(0.06) ? 'chapel' : P.rng.chance(0.4) ? 'farmhouse' : 'house';
  const s = shape(id, P.rng);
  return [at(f, 0, front + s.d / 2, s)];
}

/** Farm hamlet away from roads (stream sides): a few farmsteads on the regional grain. */
function farmHamlet(P: Placer, J: V2, want: number): void {
  for (let k = 0, tries = 0; k < want && tries < want * 4; tries++) {
    const g = P.field.grain(J.x, J.z) + (P.rng.chance(0.5) ? 0 : Math.PI / 2);
    const q = { x: J.x + P.rng.range(-70, 70), z: J.z + P.rng.range(-70, 70) };
    if (P.tryPlace(farmstead(frame(q, Math.cos(g), Math.sin(g), 1), P.rng, -12), 'hamlet')) k++;
  }
}

export function hamletsPass(P: Placer): void {
  const R = P.field.rules;
  const heads = P.t.bridges.map((b) => {
    const r = P.field.roads.nearest(b.x, b.z);
    return { x: b.x + r.ux * 110, z: b.z + r.uz * 110 };
  });
  const sites = [...junctions(P), ...heads, ...openRoadSpots(P), ...streamSpots(P)];
  for (const J of sites) {
    if (P.field.keep.hits(J.x, J.z, 10) || !P.rng.chance(R.hamletP * Math.min(1, P.field.dispersal(J.x, J.z)))) continue;
    const want = randInt(P, R.hamletHouses);
    if (P.field.roads.nearest(J.x, J.z).d > 60) {
      farmHamlet(P, J, Math.ceil(want / 3));
      continue;
    }
    for (let tries = 0, got = 0; tries < want * 4 && got < want; tries++) {
      if (P.tryPlace(hamletPlot(P, J, P.rng.range(-75, 75)), 'hamlet')) got++;
    }
  }
}

/** One ribbon plot on side `side` of the road at p: a house, or out in the country a small farmstead. */
/**
 * One ribbon plot on side `side` of the road at p: a house whose front wall stands on the run's
 * building line `front`, or out in the country a small farmstead.
 */
function ribbonPlot(P: Placer, f: Frame, front: number, farmish: boolean, reach: number, site: 'ribbon' | 'street'): void {
  const R = P.field.rules;
  if (farmish && P.rng.chance(0.55)) {
    P.tryPlace(farmstead(f, P.rng, front), site);
    return;
  }
  const s = shape(farmish ? 'farmhouse' : 'house', P.rng);
  P.tryPlace([at(f, P.rng.range(-0.5, 0.5), front + s.d / 2, s)], site);
  if (P.rng.chance(R.ribbonBackP * reach)) {
    const b = shape(farmish ? 'barn' : 'house', P.rng);
    P.tryPlace([at(f, P.rng.range(-2, 2), front + s.d + P.rng.range(10, 14) + b.d / 2, b)], site);
  }
}

/**
 * Ribbons: houses in runs along the roads (open stretches between), each run on one building
 * line (an even setback that changes only slowly along the road) at an even plot width per road,
 * in places on both sides at once.
 */
export function ribbonsPass(P: Placer): void {
  const R = P.field.rules;
  const noise = new ValueNoise((P.t.def.seed * 131 + 0x5717) >>> 0);
  P.t.def.roads.forEach((road, li) => {
    const plot = R.ribbonStepM[0] + (R.ribbonStepM[1] - R.ribbonStepM[0]) * noise.sample(li * 1.73 + 0.5, 3.1);
    walk(road, () => plot, (p, ux, uz, arc) => {
      const suit = P.field.suit(p.x, p.z);
      if (suit <= 0) return;
      const reach = P.field.reach(p.x, p.z);
      const run = noise.sample(arc / R.ribbonRunM, li * 3.71 + 50) > R.ribbonRunAbove ? R.ribbonRunGain[0] : R.ribbonRunGain[1];
      const street = noise.sample(arc / 260, li * 7.31) > R.streetVillageAbove ? R.streetVillageP : 0;
      const ribbon = R.ribbonP * reach * run;
      const prob = Math.min(1, Math.max(ribbon, street) * suit);
      const front = R.clear.roadClearM + 0.5 + 4 * noise.sample(arc / 420 + 11, li * 5.3 + 9);
      // Both sides of the road together where this noise is high, else each side on its own.
      const paired = noise.sample(arc / 300 - 7, li * 2.9 + 21) > 0.55;
      const first = P.rng.chance(prob);
      for (const side of [1, -1]) {
        const take = side === 1 || paired ? first : P.rng.chance(prob);
        if (!take) continue;
        const farmish = street > ribbon || reach < R.ribbonFarmBelow;
        ribbonPlot(P, frame(p, ux, uz, side), front, farmish, Math.max(reach, street), street > ribbon ? 'street' : 'ribbon');
      }
    });
  });
}

export function suburbsPass(P: Placer): void {
  const R = P.field.rules;
  const c = R.suburbCellM;
  for (let z = c / 2; z < P.t.depth; z += c) for (let x = c / 2; x < P.t.width; x += c) {
    const pr = P.field.pressure(x, z);
    if (pr < 0.04) continue;
    const q = { x: x + P.rng.range(-0.35, 0.35) * c, z: z + P.rng.range(-0.35, 0.35) * c };
    if (!P.rng.chance(R.suburbP * pr * P.field.suit(q.x, q.z))) continue;
    const id = P.rng.chance(0.4) ? 'villa' : 'house';
    const r = P.field.roads.nearest(q.x, q.z);
    // Away from a road only right at the settlement edge (no lone villas out in the fields).
    if (r.d >= 45 && pr < R.suburbLooseAbove) continue;
    const own = P.field.owner(q.x, q.z);
    let b = frontingHouse(P, q, id);
    if (r.d >= 45 && own) b = { ...b, rot: -Math.atan2(own.z - q.z, own.x - q.x) + P.rng.range(-0.15, 0.15) };
    P.tryPlace([b], 'suburb');
  }
}

/** A lane runs this far beside a field row line (the hedge stays, the track goes along it). */
const LANE_BESIDE_M = 6;
/** Longest field-edge run, and the farthest jog from the yard to a row line (m). */
const LANE_RUN_M = 260;
const LANE_JOG_M = 30;

/**
 * Farm lane from the yard front `from` to the road: out to the nearest painted field row line
 * and along it to the road when that line reaches the road within LANE_RUN_M inside the same farm
 * block (countrysideFieldGrid.ts mirrors the ground's patchwork), else straight to `roadAt`.
 * Returned road end first.
 */
function laneTo(P: Placer, from: V2, roadAt: V2): V2[] {
  const a = fieldBlockAngle(from.x, from.z);
  const ex = { x: Math.cos(a), z: Math.sin(a) };
  const off = toRowLine(from, a);
  const jog = off - Math.sign(off || 1) * LANE_BESIDE_M;
  if (Math.abs(jog) <= LANE_JOG_M) {
    const A = { x: from.x - Math.sin(a) * jog, z: from.z + Math.cos(a) * jog };
    const dir = (roadAt.x - from.x) * ex.x + (roadAt.z - from.z) * ex.z >= 0 ? 1 : -1;
    for (let s = 4; s <= LANE_RUN_M; s += 4) {
      const q = { x: A.x + ex.x * dir * s, z: A.z + ex.z * dir * s };
      if (fieldBlockAngle(q.x, q.z) !== a) break;
      if (P.field.roads.nearest(q.x, q.z).d >= ROAD_HALF + 1) continue;
      const lane = [q, A, from];
      if (P.laneOk(lane)) return lane;
      break;
    }
  }
  // Straight in: from the road point nearest the yard (on a curve the frame's point drifts off it).
  const r = P.field.roads.nearest(from.x, from.z);
  if (r.d === Infinity) return [roadAt, from];
  const k = (ROAD_HALF * 0.75) / Math.max(1, r.d);
  return [{ x: r.px + (from.x - r.px) * k, z: r.pz + (from.z - r.pz) * k }, from];
}

/**
 * Farmsteads in groups (clustering noise) across the open country, each set back from its nearest
 * road and aligned with it, reached by a lane from the road when it stands back in the fields.
 */
export function farmsPass(P: Placer): void {
  const R = P.field.rules;
  const c = R.farmCellM;
  for (let z = c / 2; z < P.t.depth; z += c) for (let x = c / 2; x < P.t.width; x += c) {
    const q = { x: x + P.rng.range(-0.38, 0.38) * c, z: z + P.rng.range(-0.38, 0.38) * c };
    const f0 = P.field;
    const prob = R.farmP * f0.dispersal(q.x, q.z) * f0.cluster(q.x, q.z) * f0.suit(q.x, q.z) * (1 - 0.8 * f0.pressure(q.x, q.z));
    if (!P.rng.chance(prob)) continue;
    const r = f0.roads.nearest(q.x, q.z);
    if (r.d > R.farmLaneMaxM) continue;
    const side = (q.x - r.px) * -r.uz + (q.z - r.pz) * r.ux > 0 ? 1 : -1;
    for (let k = 0; k < 3; k++) {
      // Tries: where the slot fell, then a little deeper and slid along the road.
      const along = k === 0 ? 0 : P.rng.range(-18, 18);
      const f = frame({ x: r.px + r.ux * along, z: r.pz + r.uz * along }, r.ux, r.uz, side);
      const front = Math.max(R.clear.roadClearM + 0.5, r.d - 12) + k * 8;
      const lane = front > R.clear.roadClearM + 8
        ? laneTo(P, { x: f.p.x + f.n.x * (front - 1), z: f.p.z + f.n.z * (front - 1) }, { x: f.p.x + f.n.x * ROAD_HALF, z: f.p.z + f.n.z * ROAD_HALF })
        : undefined;
      if (P.tryPlace(farmstead(f, P.rng, front), 'farm', { lane })) break;
    }
  }
}
