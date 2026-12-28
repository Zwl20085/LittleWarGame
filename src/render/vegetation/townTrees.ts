import type { Plant, SpeciesId } from './placement';

/**
 * Town trees (5.0 vegetation stage 5): the buildings' town-prop points (townProps.ts) drawn with the
 * authored trees, replacing the 4.x flat-shaded icosahedron town trees. Species per kind: `fruit`
 * the orchard tree; `street` one tidy medium deciduous per street (points chained within
 * STREET_LINK m share a species); `yard` a mix of smaller trees; `hedge` a clump of a garden hedge.
 */

export type TownTreeKind = 'fruit' | 'street' | 'yard' | 'hedge';

export interface TownTreePoint {
  readonly x: number;
  readonly z: number;
  /** Size multiplier of the species' nominal size (1 = an average tree of that species). */
  readonly scale: number;
  readonly kind: TownTreeKind;
}

/** What the buildings side talks to: the vegetation, or a no-op when it is absent (`?veg=old`). */
export interface TownTreeSink {
  /** Replace the town trees (any time; before the assets load they are kept until then). */
  setTownTrees(points: readonly TownTreePoint[]): void;
  /** Remove town trees within r m of (x, z), e.g. beside a ruin. */
  clearTownTreesNear(x: number, z: number, r: number): void;
  /** True while the authored town trees draw (or will once loaded): hide the 4.x ones then. */
  readonly townTreesActive: boolean;
}

/** The sink when the authored vegetation is off: accepts nothing, reports false. */
export const NO_TOWN_TREES: TownTreeSink = {
  setTownTrees: () => undefined,
  clearTownTreesNear: () => undefined,
  townTreesActive: false,
};

export function townTreeSink(veg: TownTreeSink | null): TownTreeSink {
  return veg ?? NO_TOWN_TREES;
}

export const STREET_SPECIES: readonly SpeciesId[] = ['oak', 'beech', 'birch', 'poplar'];
export const YARD_SPECIES: readonly SpeciesId[] = ['fruit', 'birch', 'beech', 'oak'];
export const HEDGE_SPECIES: readonly SpeciesId[] = ['hedge_a', 'hedge_b'];
/** Street points closer than this (m) belong to one street (one species). */
export const STREET_LINK = 14;
const KIND_SCALE: Record<TownTreeKind, number> = { fruit: 1, street: 0.85, yard: 0.7, hedge: 1 };
const SCALE_RANGE: readonly [number, number] = [0.3, 1.8];

function hash(x: number, z: number, salt: number): number {
  let h = Math.imul(Math.round(x * 8) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(Math.round(z * 8), 0xc2b2ae35) ^ salt;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Street id per point (union of street points within STREET_LINK m); -1 for other kinds. */
function streetIds(points: readonly TownTreePoint[]): Int32Array {
  const parent = new Int32Array(points.length).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const cells = new Map<string, number[]>();
  const key = (cx: number, cz: number): string => `${cx},${cz}`;
  points.forEach((p, i) => {
    if (p.kind !== 'street') return;
    const cx = Math.floor(p.x / STREET_LINK), cz = Math.floor(p.z / STREET_LINK);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (const j of cells.get(key(cx + dx, cz + dz)) ?? []) {
        if (Math.hypot(points[j].x - p.x, points[j].z - p.z) <= STREET_LINK) parent[find(i)] = find(j);
      }
    }
    const k = key(cx, cz);
    const list = cells.get(k);
    if (list) list.push(i); else cells.set(k, [i]);
  });
  return parent.map((_, i) => (points[i].kind === 'street' ? find(i) : -1));
}

/** Plants for the town-prop points (deterministic; invalid points are dropped). */
export function townTreePlants(points: readonly TownTreePoint[]): Plant[] {
  const ok = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.scale) && p.scale > 0 && p.kind in KIND_SCALE);
  const street = streetIds(ok);
  return ok.map((p, i) => {
    let sp: SpeciesId;
    if (p.kind === 'fruit') sp = 'fruit';
    else if (p.kind === 'street') { const r = ok[street[i]]; sp = STREET_SPECIES[Math.floor(hash(r.x, r.z, 11) * STREET_SPECIES.length)]; }
    else if (p.kind === 'hedge') sp = HEDGE_SPECIES[hash(p.x, p.z, 13) < 0.7 ? 0 : 1];
    else sp = YARD_SPECIES[Math.floor(hash(p.x, p.z, 13) * YARD_SPECIES.length)];
    const scale = Math.min(SCALE_RANGE[1], Math.max(SCALE_RANGE[0], p.scale * KIND_SCALE[p.kind] * (0.9 + 0.2 * hash(p.x, p.z, 17))));
    return { x: p.x, z: p.z, scale, rot: hash(p.x, p.z, 19) * Math.PI * 2, tint: hash(p.x, p.z, 23) * 2 - 1, sp };
  });
}

/** The plants left after clearing everything within r m of (x, z). */
export function clearNear(plants: readonly Plant[], x: number, z: number, r: number): Plant[] {
  return plants.filter((p) => Math.hypot(p.x - x, p.z - z) > r);
}
