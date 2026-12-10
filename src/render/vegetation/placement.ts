import { hashFinal, hashMix } from '../fx/rng';

/**
 * Where plants grow and which species (5.0 vegetation, stage 1). Pure and deterministic: the same
 * map gives the same forest every load. Visual only: line of sight and movement still use the sim's
 * ground grid and tree list, so nothing here may move or remove a sim tree.
 *
 * - Forests: every sim tree plus the 4.x visual infill (8 m lattice inside forest cells, thinner at
 *   the edge). Species grow in stands (low-frequency noise), conifers more on high ground, birch
 *   at the edges, a minority mixed in.
 * - Forest edges: bushes on both sides of the forest line (they replace the 4.x edge shrubs).
 * - Forest floor: ferns inside the woods (drawn only close in).
 * - Orchards: fruit trees in rows on open ground beside villages and towns.
 * - Hedgerows: the ground cover's hedge points (ground/cover/coverPlace.ts), bushes and trees.
 */

export const SPECIES = ['oak', 'beech', 'birch', 'spruce', 'fir', 'pine', 'fruit', 'poplar', 'hedge_a', 'hedge_b', 'fern', 'log', 'stump', 'rock_a', 'rock_b', 'rock_c'] as const;
export type SpeciesId = (typeof SPECIES)[number];
export type PlantFamily = 'broadleaf' | 'conifer' | 'fruit' | 'bush' | 'fern' | 'debris' | 'rock';

const FAMILY: Readonly<Record<SpeciesId, PlantFamily>> = {
  oak: 'broadleaf', beech: 'broadleaf', birch: 'broadleaf', spruce: 'conifer', fir: 'conifer', pine: 'conifer',
  fruit: 'fruit', poplar: 'broadleaf', hedge_a: 'bush', hedge_b: 'bush', fern: 'fern', log: 'debris', stump: 'debris', rock_a: 'rock', rock_b: 'rock', rock_c: 'rock',
};

export function speciesFamily(s: SpeciesId): PlantFamily {
  return FAMILY[s];
}

export interface Plant {
  readonly x: number;
  readonly z: number;
  /** Size multiplier of the species' nominal size. */
  readonly scale: number;
  /** Rotation about the vertical (rad). */
  readonly rot: number;
  /** Colour variation -1..1. */
  readonly tint: number;
  readonly sp: SpeciesId;
  /** Deep inside a stand (no open ground within 20 m): drawn coarser at the same distance. */
  readonly interior?: boolean;
}

/** What placement reads from the terrain (narrow, so tests can fake it). */
export interface VegTerrain {
  readonly width: number;
  readonly depth: number;
  readonly maxHeight: number;
  /** Sim ground code (0 open, 1 road, 2 forest, 3 town, 4 mud, 5 water, 6 ford). */
  groundAt(x: number, z: number): number;
  heightAt(x: number, z: number): number;
  readonly trees: readonly { readonly x: number; readonly z: number; readonly s: number }[];
  readonly towns: readonly { readonly x: number; readonly z: number; readonly r: number }[];
  /** A building stands within r m of (x, z) (orchards keep clear of farmsteads). Optional. */
  buildingNear?(x: number, z: number, r: number): boolean;
}

const OPEN = 0;
const FOREST = 2;

export const PLACE = {
  /** Forest infill lattice (m) and thinning (as 4.x vegetation.ts). */
  infillStep: 8,
  infillSkip: 0.3,
  infillSkipPerEdge: 0.15,
  /** Stand noise scales (m): family, broadleaf kind, conifer kind. */
  standScale: 90,
  kindScale: 55,
  /** Conifer share: base + per unit of relative height. */
  coniferBase: 0.25,
  coniferHigh: 0.55,
  /** Share of trees of the other family mixed into a stand. */
  mix: 0.12,
  /** Edge shrubs: lattice (m), reach to the forest line (m), chance. */
  shrubStep: 6,
  shrubReach: 7,
  shrubChance: 0.34,
  /** Ferns: lattice (m), chance, keep this far (m) from the forest edge. */
  fernStep: 4,
  fernChance: 0.42,
  fernEdge: 6,
  /** Understory bushes inside the woods: lattice (m), chance. */
  underStep: 9,
  underChance: 0.22,
  /** Fallen wood: lattice (m), chance. */
  debrisStep: 14,
  debrisChance: 0.22,
  /** Orchards: tree spacing along / across rows (m), columns, rows, tries per town. */
  orchardDx: 6.5,
  orchardDz: 6,
  orchardTries: 8,
} as const;

/** Deterministic hash of a position and a salt → [0, 1). */
function h01(x: number, z: number, salt: number): number {
  return hashFinal(hashMix(hashMix(hashMix(0x7a3c9e1d, Math.round(x * 16)), Math.round(z * 16)), salt)) / 4294967296;
}

/** Smooth value noise (0..1) on a lattice of `scale` m. */
function noise(x: number, z: number, scale: number, salt: number): number {
  const fx = x / scale, fz = z / scale;
  const i = Math.floor(fx), j = Math.floor(fz);
  const tx = fx - i, tz = fz - j;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const v = (a: number, b: number): number => h01(a * 101.3, b * 101.3, salt);
  const top = v(i, j) + (v(i + 1, j) - v(i, j)) * sx;
  const bot = v(i, j + 1) + (v(i + 1, j + 1) - v(i, j + 1)) * sx;
  return top + (bot - top) * sz;
}

/**
 * Species of a forest tree at (x, z): `highland` 0..1 (relative height), `edge` 0..1 (on the forest
 * edge), `roll` a per-tree random number (its fraction is used).
 */
export function treeSpecies(x: number, z: number, highland: number, edge: number, roll: number): SpeciesId {
  const r = roll - Math.floor(roll);
  let conifer = noise(x, z, PLACE.standScale, 1) < PLACE.coniferBase + PLACE.coniferHigh * highland;
  if (r < PLACE.mix) conifer = !conifer;
  const r2 = h01(x, z, 7);
  if (!conifer) {
    if ((edge > 0 && r2 < 0.45) || r2 < 0.08) return 'birch';
    return noise(x, z, PLACE.kindScale, 2) < 0.5 ? 'oak' : 'beech';
  }
  const k = noise(x, z, PLACE.kindScale, 3);
  if (k < 0.42 - highland * 0.3 || r2 < 0.06) return 'pine';
  return k < 0.74 ? 'spruce' : 'fir';
}

function edgeCount(t: VegTerrain, x: number, z: number, d: number): number {
  let n = 0;
  for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) if (t.groundAt(x + dx, z + dz) !== FOREST) n++;
  return n;
}

function forestTree(t: VegTerrain, x: number, z: number, s: number, salt: number): Plant {
  const edge = edgeCount(t, x, z, 10);
  const highland = Math.min(1, Math.max(0, t.heightAt(x, z) / Math.max(45, t.maxHeight)));
  const sp = treeSpecies(x, z, highland, edge > 0 ? 1 : 0, h01(x, z, salt));
  const interior = edge === 0 && edgeCount(t, x, z, 20) === 0;
  return { x, z, scale: s * (edge > 0 ? 0.92 : 1), rot: h01(x, z, salt + 1) * Math.PI * 2, tint: h01(x, z, salt + 2) * 2 - 1, sp, interior };
}

/** Every sim tree plus the visual infill, each with its species. */
export function forestPlants(t: VegTerrain): Plant[] {
  const out: Plant[] = t.trees.map((tr) => forestTree(t, tr.x, tr.z, tr.s, 11));
  const step = PLACE.infillStep;
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 21) - 0.5) * step * 0.9;
      const jz = z + (h01(x, z, 22) - 0.5) * step * 0.9;
      if (t.groundAt(jx, jz) !== FOREST) continue;
      const edge = edgeCount(t, jx, jz, 10);
      if (h01(x, z, 23) < PLACE.infillSkip + edge * PLACE.infillSkipPerEdge) continue;
      out.push(forestTree(t, jx, jz, 0.8 + h01(x, z, 24) * 0.55, 31));
    }
  }
  return out;
}

/** Bushes along both sides of the forest line. */
export function edgeShrubs(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  const step = PLACE.shrubStep;
  const d = PLACE.shrubReach;
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 41) - 0.5) * step;
      const jz = z + (h01(x, z, 42) - 0.5) * step;
      const g = t.groundAt(jx, jz);
      if (g !== OPEN && g !== FOREST) continue;
      const others = edgeCount(t, jx, jz, d);
      const fringe = g === FOREST ? others > 0 : others < 4;
      if (!fringe || h01(x, z, 43) >= PLACE.shrubChance) continue;
      // Every neighbour must be forest or open (no bushes on roads, in towns or water).
      let clean = true;
      for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
        const n = t.groundAt(jx + dx, jz + dz);
        if (n !== OPEN && n !== FOREST) clean = false;
      }
      if (!clean) continue;
      out.push({ x: jx, z: jz, scale: 0.7 + h01(x, z, 44) * 0.6, rot: h01(x, z, 45) * Math.PI * 2, tint: h01(x, z, 46) * 2 - 1, sp: h01(x, z, 47) < 0.6 ? 'hedge_a' : 'hedge_b' });
    }
  }
  return out;
}

/** Ferns on the forest floor (clumped by noise), away from the edge. */
export function floorFerns(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  const step = PLACE.fernStep;
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 51) - 0.5) * step;
      const jz = z + (h01(x, z, 52) - 0.5) * step;
      if (t.groundAt(jx, jz) !== FOREST || edgeCount(t, jx, jz, PLACE.fernEdge) > 0) continue;
      const clump = 0.4 + 1.2 * noise(jx, jz, 30, 53);
      if (h01(x, z, 54) >= PLACE.fernChance * clump) continue;
      out.push({ x: jx, z: jz, scale: 1.0 + h01(x, z, 55) * 0.7, rot: h01(x, z, 56) * Math.PI * 2, tint: h01(x, z, 57) * 2 - 1, sp: 'fern' });
    }
  }
  return out;
}

/** Young growth and bushes under the canopy (sparse, clumped). */
export function understory(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  const step = PLACE.underStep;
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 61) - 0.5) * step;
      const jz = z + (h01(x, z, 62) - 0.5) * step;
      if (t.groundAt(jx, jz) !== FOREST) continue;
      if (h01(x, z, 63) >= PLACE.underChance * (0.3 + 1.4 * noise(jx, jz, 40, 64))) continue;
      out.push({ x: jx, z: jz, scale: 0.8 + h01(x, z, 65) * 0.6, rot: h01(x, z, 66) * Math.PI * 2, tint: h01(x, z, 67) * 2 - 1, sp: h01(x, z, 68) < 0.7 ? 'hedge_b' : 'hedge_a' });
    }
  }
  return out;
}

/** Fallen logs and old stumps on the forest floor (clumped, sparse). */
export function floorDebris(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  const step = PLACE.debrisStep;
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 71) - 0.5) * step;
      const jz = z + (h01(x, z, 72) - 0.5) * step;
      if (t.groundAt(jx, jz) !== FOREST) continue;
      if (h01(x, z, 73) >= PLACE.debrisChance * (0.4 + 1.2 * noise(jx, jz, 50, 74))) continue;
      out.push({ x: jx, z: jz, scale: 0.7 + h01(x, z, 75) * 0.6, rot: h01(x, z, 76) * Math.PI * 2, tint: h01(x, z, 77) * 2 - 1, sp: h01(x, z, 78) < 0.4 ? 'log' : 'stump' });
    }
  }
  return out;
}

/**
 * Boulders on steep slopes and high crests (the 4.x scatter rule: share by slope and relative height,
 * clustered in 40 m patches), never in or within 6 m of water, on roads, in towns or woods.
 */
export function rockPlants(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  const step = 6;
  const wet = (x: number, z: number): boolean => { const g = t.groundAt(x, z); return g === 5 || g === 6; };
  for (let z = step / 2; z < t.depth; z += step) {
    for (let x = step / 2; x < t.width; x += step) {
      const jx = x + (h01(x, z, 81) - 0.5) * step;
      const jz = z + (h01(x, z, 82) - 0.5) * step;
      const g = t.groundAt(jx, jz);
      if (g !== OPEN && g !== 4) continue;
      if (wet(jx, jz) || wet(jx + 6, jz) || wet(jx - 6, jz) || wet(jx, jz + 6) || wet(jx, jz - 6)) continue;
      const e = 2;
      const dx = (t.heightAt(jx + e, jz) - t.heightAt(jx - e, jz)) / (2 * e);
      const dz = (t.heightAt(jx, jz + e) - t.heightAt(jx, jz - e)) / (2 * e);
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
      const y = t.heightAt(jx, jz) / Math.max(45, t.maxHeight);
      const p = Math.min(0.35, Math.max(0, (slope - 12) / 16) * 0.35 + Math.max(0, y - 0.8) * 0.6);
      const cluster = h01(Math.floor(jx / 40), Math.floor(jz / 40), 83);
      if (h01(x, z, 84) >= 0.75 * p * (0.25 + 1.3 * cluster * cluster)) continue;
      const scale = 0.5 + h01(x, z, 86) ** 2 * 1.8;
      out.push({ x: jx, z: jz, scale, rot: h01(x, z, 87) * Math.PI * 2, tint: h01(x, z, 88) * 2 - 1, sp: rockSpecies(h01(x, z, 85)) });
      // Some leaders carry 1-3 smaller stones broken off beside them (a group of 2-4).
      if (h01(x, z, 89) >= 0.45) continue;
      const n = 1 + Math.floor(h01(x, z, 90) * 3);
      for (let i = 0; i < n; i++) {
        const a = h01(x + i, z, 91) * Math.PI * 2;
        const r = (0.9 + h01(x, z + i, 92) * 1.1) * Math.min(1.4, scale);
        const sx = jx + Math.cos(a) * r, sz = jz + Math.sin(a) * r;
        const sg = t.groundAt(sx, sz);
        if ((sg !== OPEN && sg !== 4) || wet(sx, sz) || wet(sx + 6, sz) || wet(sx - 6, sz) || wet(sx, sz + 6) || wet(sx, sz - 6)) continue;
        out.push({ x: sx, z: sz, scale: scale * (0.3 + h01(x + i, z + i, 93) * 0.35), rot: h01(x + i, z, 94) * Math.PI * 2, tint: h01(x, z + i, 95) * 2 - 1, sp: rockSpecies(h01(x + i, z + i, 96)) });
      }
    }
  }
  return out;
}

function rockSpecies(k: number): SpeciesId {
  return k < 0.34 ? 'rock_a' : k < 0.67 ? 'rock_b' : 'rock_c';
}

/** One orchard block (row-major tree positions) or null if the ground does not take it. */
function orchardAt(t: VegTerrain, cx: number, cz: number, ang: number, cols: number, rows: number, salt: number): Plant[] | null {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const out: Plant[] = [];
  let lo = Infinity, hi = -Infinity;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c - (cols - 1) / 2) * PLACE.orchardDx;
      const v = (r - (rows - 1) / 2) * PLACE.orchardDz;
      const x = cx + u * ca - v * sa;
      const z = cz + u * sa + v * ca;
      if (x < 5 || z < 5 || x > t.width - 5 || z > t.depth - 5) return null;
      if (t.groundAt(x, z) !== OPEN || !allOpen(t, x, z, 4)) return null;
      if (t.buildingNear?.(x, z, 6)) return null;
      const y = t.heightAt(x, z);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
      if (h01(x, z, salt) < 0.08) continue;
      const j = (h01(x, z, salt + 1) - 0.5) * 0.6;
      out.push({ x: x + j, z: z - j, scale: 0.85 + h01(x, z, salt + 2) * 0.3, rot: h01(x, z, salt + 3) * Math.PI * 2, tint: h01(x, z, salt + 4) * 2 - 1, sp: 'fruit' });
    }
  }
  return hi - lo < 4 ? out : null;
}

function allOpen(t: VegTerrain, x: number, z: number, d: number): boolean {
  for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) if (t.groundAt(x + dx, z + dz) !== OPEN) return false;
  return true;
}

/** Orchards beside settlements: one per village, two per larger town, where the ground allows. */
export function orchardPlants(t: VegTerrain): Plant[] {
  const out: Plant[] = [];
  t.towns.forEach((town, ti) => {
    const want = town.r > 60 ? 2 : 1;
    let placed = 0;
    for (let k = 0; k < PLACE.orchardTries && placed < want; k++) {
      const salt = 100 + ti * 31 + k * 7;
      const a = h01(town.x, town.z, salt) * Math.PI * 2;
      const d = town.r + 25 + h01(town.x, town.z, salt + 1) * 40;
      const cols = 5 + Math.floor(h01(town.x, town.z, salt + 2) * 4);
      const rows = 4 + Math.floor(h01(town.x, town.z, salt + 3) * 3);
      const block = orchardAt(t, town.x + Math.cos(a) * d, town.z + Math.sin(a) * d, h01(town.x, town.z, salt + 4) * Math.PI, cols, rows, salt + 5);
      if (!block) continue;
      out.push(...block);
      placed++;
    }
  });
  return out;
}

/** Hedge points (ground cover): kind 3 → a hedgerow tree, the others → hedge bushes. */
export function hedgePlants(points: readonly { x: number; z: number; scale: number; rot: number; v: number; kind: number }[]): Plant[] {
  return points.map((p) => {
    if (p.kind === 3) return { x: p.x, z: p.z, scale: 0.55 + 0.25 * p.v, rot: p.rot, tint: p.v * 2 - 1, sp: p.v < 0.55 ? 'oak' : p.v < 0.8 ? 'beech' : 'poplar' } as const;
    return { x: p.x, z: p.z, scale: p.scale, rot: p.rot, tint: p.v * 2 - 1, sp: p.kind === 2 ? 'hedge_b' : 'hedge_a' } as const;
  });
}
