/**
 * Where the start-screen camera looks: picturesque places found from the map itself (towns on
 * a river, rail and road bridges) plus live picks from the battle (a moving column on a road, a
 * running train, the hottest fight for distant smoke). Pure functions over plain map data.
 */
import type { V2 } from '../../sim/vec';

export type SpotKind = 'riverTown' | 'bridge' | 'column' | 'train' | 'battle';

export interface ScenicSpot {
  readonly kind: SpotKind;
  readonly x: number;
  readonly z: number;
  /** Sim heading (radians) that should point up the screen. */
  readonly heading: number;
  /** Camera zoom (rig units: visible half-height = 160 m / zoom). */
  readonly zoom: number;
  readonly score: number;
}

export interface SpotMap {
  readonly width: number;
  readonly depth: number;
  readonly towns: readonly { readonly x: number; readonly z: number; readonly r: number; readonly kind?: string }[];
  readonly rivers: readonly { readonly points: readonly V2[]; readonly width: number; readonly profile?: readonly { readonly s0: number; readonly s1: number; readonly width: number }[] }[];
  readonly rails?: readonly { readonly pts: readonly V2[] }[];
  readonly roads: readonly (readonly V2[])[];
}

/** Framing per shot kind (tunable). */
export const SPOT_ZOOM: Readonly<Record<SpotKind, number>> = { riverTown: 1.9, bridge: 2.6, column: 2.8, train: 2.4, battle: 1.4 };
const RIVER_TOWN_REACH_M = 90;
const BRIDGE_MIN_SEPARATION_M = 220;
/** A shot this close to the table edge sees the void beyond it: score it down / turn it round. */
const EDGE_M = 450;
/** How far ahead of the target the far part of the frame reaches (perspective, ~23° pitch). */
const LOOK_M = 700;

interface Near { readonly d: number; readonly x: number; readonly z: number; readonly dirX: number; readonly dirZ: number }

/** Closest point on a polyline, with the local segment direction (unit vector). */
export function nearestOnLine(p: V2, pts: readonly V2[]): Near {
  let best: Near = { d: Infinity, x: p.x, z: p.z, dirX: 1, dirZ: 0 };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const vx = b.x - a.x, vz = b.z - a.z;
    const l2 = vx * vx + vz * vz;
    if (l2 <= 0) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2));
    const x = a.x + vx * t, z = a.z + vz * t;
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < best.d) {
      const l = Math.sqrt(l2);
      best = { d, x, z, dirX: vx / l, dirZ: vz / l };
    }
  }
  return best;
}

/** Width of river `r` at the point `n` of its centre line: its profile's stretch there, else its one width. */
function widthHere(r: SpotMap['rivers'][number], n: Near): number {
  if (!r.profile || r.profile.length === 0) return r.width;
  let s = 0;
  for (let i = 0; i + 1 < r.points.length; i++) {
    const a = r.points[i], b = r.points[i + 1];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    const t = l > 0 ? ((n.x - a.x) * (b.x - a.x) + (n.z - a.z) * (b.z - a.z)) / (l * l) : 0;
    if (t >= -1e-6 && t <= 1 + 1e-6 && Math.hypot(a.x + (b.x - a.x) * t - n.x, a.z + (b.z - a.z) * t - n.z) < 0.5) { s += l * t; break; }
    s += l;
  }
  return (r.profile.find((q) => s >= q.s0 && s <= q.s1) ?? r.profile[r.profile.length - 1]).width;
}

/** Heading (sim convention, atan2(z, x)) of a direction vector. */
const headingOf = (dx: number, dz: number): number => Math.atan2(dz, dx);

/** Towns and cities that sit on a river: frame the town across the water. */
export function riverTownSpots(m: SpotMap): ScenicSpot[] {
  const out: ScenicSpot[] = [];
  for (const t of m.towns) {
    if (t.kind !== 'town' && t.kind !== 'city') continue;
    let best: Near | null = null;
    for (const r of m.rivers) {
      const n = nearestOnLine(t, r.points);
      if (!best || n.d < best.d) best = n;
    }
    if (!best || best.d > t.r + RIVER_TOWN_REACH_M) continue;
    // Look from the water toward the town; the target sits between them so both are in frame.
    const dx = t.x - best.x, dz = t.z - best.z;
    const k = 0.45;
    out.push({ kind: 'riverTown', x: best.x + dx * k, z: best.z + dz * k, heading: dx === 0 && dz === 0 ? 0 : headingOf(dx, dz), zoom: SPOT_ZOOM.riverTown, score: t.r + (t.kind === 'city' ? 40 : 0) - best.d * 0.2 });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Where a line (rail or road) crosses a river: look along the river so the bridge spans the frame. */
function crossings(lines: readonly (readonly V2[])[], m: SpotMap, bonus: number): ScenicSpot[] {
  const out: ScenicSpot[] = [];
  for (const pts of lines) {
    for (const p of pts) {
      for (const r of m.rivers) {
        const n = nearestOnLine(p, r.points);
        // 6.0: the river's width where the line meets it (a river varies along its length).
        const width = widthHere(r, n);
        if (n.d > width * 0.5 + 6) continue;
        if (out.some((s) => Math.hypot(s.x - n.x, s.z - n.z) < BRIDGE_MIN_SEPARATION_M)) continue;
        out.push({ kind: 'bridge', x: n.x, z: n.z, heading: headingOf(n.dirX, n.dirZ), zoom: SPOT_ZOOM.bridge, score: bonus + width });
      }
    }
  }
  return out;
}

/** Rail bridges first (a train may cross), then road bridges. */
export function bridgeSpots(m: SpotMap): ScenicSpot[] {
  const rail = crossings((m.rails ?? []).map((l) => l.pts), m, 100);
  const road = crossings(m.roads, m, 0).filter((s) => !rail.some((r) => Math.hypot(r.x - s.x, r.z - s.z) < BRIDGE_MIN_SEPARATION_M));
  return [...rail, ...road].sort((a, b) => b.score - a.score);
}

const onMap = (m: SpotMap, x: number, z: number): boolean => x >= 0 && z >= 0 && x <= m.width && z <= m.depth;

/**
 * Keeps a shot on the table: turns it round when the far part of the frame would fall off the
 * map edge (and the other way would not), and scores spots near the edge down.
 */
export function fitToMap(s: ScenicSpot, m: SpotMap): ScenicSpot {
  const ahead = (h: number): boolean => onMap(m, s.x + Math.cos(h) * LOOK_M, s.z + Math.sin(h) * LOOK_M);
  const heading = !ahead(s.heading) && ahead(s.heading + Math.PI) ? s.heading + Math.PI : s.heading;
  const edge = Math.min(s.x, s.z, m.width - s.x, m.depth - s.z);
  return { ...s, heading, score: s.score - Math.max(0, EDGE_M - edge) * 0.5 };
}

/**
 * The opening cycle of static places, interleaved so neighbouring shots differ in kind:
 * river town, bridge, river town, bridge… (live column/train/battle shots are slotted in by
 * the director when the battle offers them).
 */
export function staticCycle(m: SpotMap, max = 6): ScenicSpot[] {
  const byScore = (a: ScenicSpot, b: ScenicSpot): number => b.score - a.score;
  const towns = riverTownSpots(m).map((x) => fitToMap(x, m)).sort(byScore);
  const bridges = bridgeSpots(m).map((x) => fitToMap(x, m)).sort(byScore);
  const out: ScenicSpot[] = [];
  for (let i = 0; out.length < max && (i < towns.length || i < bridges.length); i++) {
    if (i < towns.length) out.push(towns[i]);
    if (i < bridges.length && out.length < max) out.push(bridges[i]);
  }
  return out;
}

export interface MovingThing {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  /** Weight (a vehicle counts more than a rifleman). */
  readonly w: number;
}

/**
 * Densest group of movers on roads (a column on the march): grid count over `cell` metres,
 * returns the heaviest cell's mean position and mean heading, or null below `minWeight`.
 */
export function columnSpot(movers: readonly MovingThing[], cell = 60, minWeight = 6): ScenicSpot | null {
  const cells = new Map<string, { w: number; x: number; z: number; hx: number; hz: number }>();
  for (const m of movers) {
    const key = `${Math.floor(m.x / cell)},${Math.floor(m.z / cell)}`;
    const c = cells.get(key) ?? { w: 0, x: 0, z: 0, hx: 0, hz: 0 };
    cells.set(key, { w: c.w + m.w, x: c.x + m.x * m.w, z: c.z + m.z * m.w, hx: c.hx + Math.cos(m.heading) * m.w, hz: c.hz + Math.sin(m.heading) * m.w });
  }
  let best: { w: number; x: number; z: number; hx: number; hz: number } | null = null;
  for (const c of cells.values()) if (!best || c.w > best.w) best = c;
  if (!best || best.w < minWeight) return null;
  // Side-on to the march: the column crosses the frame.
  const march = Math.atan2(best.hz, best.hx);
  return { kind: 'column', x: best.x / best.w, z: best.z / best.w, heading: march + Math.PI / 2, zoom: SPOT_ZOOM.column, score: best.w };
}
