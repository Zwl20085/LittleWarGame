import type { ShoreData } from './shoreField';
import { NO_SHORE } from './waterField';

/**
 * Placement of reed clumps and bank stones along the rivers (water stage 2; pure). Reeds stand in
 * beds (a low-frequency noise picks where) from the shallow water's edge to just above the
 * waterline; stones lie on the shore band, more on steep banks. Nothing on roads, in towns or
 * around bridges. Deterministic for a seed.
 */
export const SHORE_PROPS = {
  /** Reeds: signed distance from the waterline (m) and the deepest water they stand in. */
  reedDist: [-5, 2.5] as const,
  reedMaxDepth: 0.7,
  /** Reed beds: noise scale (m) and threshold; clumps per accepted vertex (1 to 3). */
  bedScale: 35,
  bedThreshold: 0.45,
  maxReedsPer100m: 220,
  /** Stones: distance band and base chance per vertex (steep banks double it). */
  stoneDist: [-1.5, 3.5] as const,
  stoneChance: 0.22,
  /** Clear of roads (m from the road centreline). */
  roadClear: 7,
} as const;

const ROAD = 1;
const TOWN = 3;

export interface ShoreProp {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Scale and turn (radians); `v` a 0..1 variant / tint seed. */
  readonly s: number;
  readonly rot: number;
  readonly v: number;
}

export interface ShorePropInput {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  readonly heights: ArrayLike<number>;
  readonly ground: ArrayLike<number>;
  readonly shore: ShoreData;
  /** Distance to the nearest road per vertex (m), or null. */
  readonly roadDist: ArrayLike<number> | null;
  /** Circles to keep clear (bridges and their approaches). */
  readonly avoid: readonly { readonly x: number; readonly z: number; readonly r: number }[];
  /** Height of the drawn ground at a point. */
  heightAt(x: number, z: number): number;
  readonly seed: number;
}

/** Integer hash to [0, 1). */
function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise on an integer lattice. */
function noise(x: number, z: number, seed: number): number {
  const i = Math.floor(x);
  const j = Math.floor(z);
  let fx = x - i;
  let fz = z - j;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash(i, j, seed);
  const b = hash(i + 1, j, seed);
  const c = hash(i, j + 1, seed);
  const d = hash(i + 1, j + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

export function placeShoreProps(p: ShorePropInput): { reeds: ShoreProp[]; stones: ShoreProp[] } {
  const reeds: ShoreProp[] = [];
  const stones: ShoreProp[] = [];
  const { nx, nz, cell, shore } = p;
  const clear = (x: number, z: number): boolean => p.avoid.every((a) => Math.hypot(x - a.x, z - a.z) > a.r);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const level = shore.level[k];
      if (level <= NO_SHORE) continue;
      const g = p.ground[k];
      if (g === ROAD || g === TOWN) continue;
      if (p.roadDist && p.roadDist[k] < SHORE_PROPS.roadClear) continue;
      const d = shore.dist[k];
      const cx = i * cell;
      const cz = j * cell;
      const depth = level - p.heights[k];
      if (d >= SHORE_PROPS.reedDist[0] && d <= SHORE_PROPS.reedDist[1] && depth < SHORE_PROPS.reedMaxDepth
        && noise(cx / SHORE_PROPS.bedScale, cz / SHORE_PROPS.bedScale, p.seed) > SHORE_PROPS.bedThreshold) {
        const n = 1 + Math.floor(hash(i, j, p.seed + 11) * 3);
        for (let c = 0; c < n; c++) {
          const x = cx + (hash(i, j, p.seed + 20 + c) - 0.5) * cell * 0.8;
          const z = cz + (hash(i, j, p.seed + 40 + c) - 0.5) * cell * 0.8;
          if (!clear(x, z)) continue;
          const y = Math.max(p.heightAt(x, z), level - SHORE_PROPS.reedMaxDepth);
          reeds.push({ x, y, z, s: 0.8 + 0.5 * hash(i, j, p.seed + 60 + c), rot: hash(i, j, p.seed + 80 + c) * Math.PI * 2, v: hash(i, j, p.seed + 90 + c) });
        }
      }
      if (d >= SHORE_PROPS.stoneDist[0] && d <= SHORE_PROPS.stoneDist[1]) {
        const steep = shore.width[k] < 3 ? 2 : 1;
        for (let c = 0; c < 2; c++) {
          if (hash(i, j, p.seed + 100 + c) > SHORE_PROPS.stoneChance * steep) continue;
          const x = cx + (hash(i, j, p.seed + 120 + c) - 0.5) * cell;
          const z = cz + (hash(i, j, p.seed + 140 + c) - 0.5) * cell;
          if (!clear(x, z)) continue;
          const r = hash(i, j, p.seed + 160 + c);
          const s = r > 0.92 ? 0.6 + 0.5 * r : 0.18 + 0.35 * r;
          stones.push({ x, y: p.heightAt(x, z) - 0.3 * s, z, s, rot: hash(i, j, p.seed + 180 + c) * Math.PI * 2, v: hash(i, j, p.seed + 190 + c) });
        }
      }
    }
  }
  return { reeds, stones };
}
