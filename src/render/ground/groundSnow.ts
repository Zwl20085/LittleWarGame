import { vegSeasonFromSearch, type Season } from '../vegetation/manifest';
import type { PlanBytes } from './cover/coverPlace';
import { fieldLayer, layerIndex } from './groundLayers';
import { BASE_ID, decodeDist } from './planLayout';
import { SNOW_TOWN, nearBuilding, townAt, type SnowBuildings, type SnowTown } from './groundSnowTown';

export type { SnowBuildings, SnowTown } from './groundSnowTown';

/**
 * Winter ground (5.0): how much undisturbed snow lies on the ground, as a CPU accessor that the
 * other art owners call once per prop at placement time. The ground shader draws this very
 * function, baked once per 2.5 m texel (groundSnowMap.ts), so a prop placed where `groundSnowAt`
 * says 0.9 stands in what the shader draws as deep snow.
 *
 * What it models (all static, from the map): open meadow deep (~0.9); thinner under forest
 * canopy, trampled in towns, wind-scoured on steep slopes and on windward faces; drifts in
 * hollows, on lee faces and a metre or two off hedgerows; roads packed thin with a ploughed berm
 * at the verge; field parcels by crop (stubble and plough show through); bare at the waterline.
 * Shell holes and vehicle trails (scar map) are NOT in it: they come later, from the war.
 */

export type { Season } from '../vegetation/manifest';

/** The season of this page: the vegetation's own `?season=` query (one source, summer default). */
export function groundSeason(search: string): Season {
  return vegSeasonFromSearch(search);
}

export function isWinter(s: Season): boolean {
  return s === 'winter';
}

/** The tables shared by the CPU accessor and the shader (groundSnowShader.ts generates GLSL from it). */
export const SNOW = {
  /** Cover on flat open meadow. */
  open: 0.92,
  /** Kept share under full canopy, in a town, on mud (3 x 3 shares of the sim ground, as groundBlend.ts). */
  forestKeep: 0.5,
  townKeep: 0.55,
  mudKeep: 0.8,
  /** Slope scour (degrees): from `scourFrom` to `scourFull` the cover falls to `scourKeep` of itself. */
  scourFrom: 12,
  scourFull: 32,
  scourKeep: 0.4,
  /** Wind (toward x, z; the vegetation's gust direction): windward faces lose, lee faces gain up to this. */
  wind: [0.864, 0.503] as const,
  lee: 0.12,
  /** Slope (rise per metre along the wind) at which the lee / windward term is full. */
  leeSlope: 0.25,
  /** Hollows (ground below its 12 m ring) gain, ridges lose, up to this at `hollowDepth` metres. */
  hollow: 0.16,
  hollowDepth: 1.2,
  hollowRing: 3,
  /** Road: share kept on the carriageway (packed), the berm's gain beside it (metres from centre). */
  road: 0.6,
  roadEdge: [3.5, 4.0] as const,
  berm: 0.12,
  bermEnd: [4.5, 8.0] as const,
  /** Field cover per crop layer; per-field variation (+/- half of this) from the plan's field byte. */
  fieldGrass: 0.95,
  fieldStubble: 0.75,
  fieldPlough: 0.62,
  fieldVar: 0.16,
  /** Farm mask ramp (vFarm). */
  farmRamp: [0.35, 0.65] as const,
  /** Hedge (plan distance, m): thin under the bushes, a drift filling the crop's lee 0.4-6 m off. */
  hedgeUnder: 0.55,
  hedgeUnderEdge: [0.0, 0.6] as const,
  hedgeDrift: 0.7,
  hedgeDriftIn: [0.35, 1.2] as const,
  hedgeDriftOut: [2.0, 6.0] as const,
  /** Height above the nearby water (m) from which the bank carries snow. */
  bankDry: [0.2, 0.7] as const,
} as const;

const GROUND_FOREST = 2;
const GROUND_TOWN = 3;
const GROUND_MUD = 4;
const GROUND_WATER = 5;
const GROUND_FORD = 6;

export interface SnowGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Sim ground code per node (0 open, 1 road, 2 forest, 3 town, 4 mud, 5 water, 6 ford). */
  readonly ground: ArrayLike<number>;
  readonly waterSurface: ArrayLike<number>;
  readonly maxHeight: number;
}

export interface SnowInputs {
  readonly season: Season;
  readonly grid: SnowGrid;
  /** Render heights per node. */
  readonly heights: ArrayLike<number>;
  /** Road distance (m) per node (roadField.ts roadDistanceField). */
  readonly roadD: ArrayLike<number>;
  /** Farm mask per node (terrainColor.ts). */
  readonly farm: ArrayLike<number>;
  /** Per node, the water level of nearby water (NaN: none); null: no bank term. */
  readonly shoreLevel: ArrayLike<number> | null;
  /** The baked ground plan read back (field crops and hedges); null until it is baked. */
  readonly plan: PlanBytes | null;
  /** Town street grids (townPlan.ts): trodden streets, snowed yards. Absent: none. */
  readonly towns?: readonly SnowTown[];
  /** The sim's 2 m building raster: trampled ground around buildings. Absent: none. */
  readonly buildings?: SnowBuildings | null;
}

/** Everything `groundSnowAt` reads; build with `buildSnowField`, replace (never edit) to add the plan. */
export interface SnowField {
  readonly winter: boolean;
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Per node: the undisturbed cover before roads and fields. */
  readonly base: Float32Array;
  readonly roadD: ArrayLike<number>;
  readonly farm: ArrayLike<number>;
  readonly plan: PlanBytes | null;
  readonly towns: readonly SnowTown[];
  readonly buildings: SnowBuildings | null;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Summer (or any non-winter season): an empty field, `groundSnowAt` returns 0 without reading it. */
export function buildSnowField(i: SnowInputs): SnowField {
  const g = i.grid;
  const winter = isWinter(i.season);
  return {
    winter, nx: g.nx, nz: g.nz, cell: g.cell,
    base: winter ? snowBase(g, i.heights, i.shoreLevel) : new Float32Array(0),
    roadD: i.roadD, farm: i.farm, plan: i.plan, towns: i.towns ?? [], buildings: i.buildings ?? null,
  };
}

/** The same field with the baked plan (field crops and hedge drifts) added. */
export function withPlan(f: SnowField, plan: PlanBytes | null): SnowField {
  return { ...f, plan };
}

/** 3 x 3 neighbourhood shares (forest, town, mud) of node (i, j), as groundBlend.ts. */
function shares(g: SnowGrid, i: number, j: number): [number, number, number] {
  let f = 0, t = 0, m = 0;
  for (let dj = -1; dj <= 1; dj++) {
    const jj = Math.min(g.nz - 1, Math.max(0, j + dj));
    for (let di = -1; di <= 1; di++) {
      const gg = g.ground[jj * g.nx + Math.min(g.nx - 1, Math.max(0, i + di))];
      if (gg === GROUND_FOREST) f++;
      else if (gg === GROUND_TOWN) t++;
      else if (gg === GROUND_MUD) m++;
    }
  }
  return [f / 9, t / 9, m / 9];
}

/** Relief terms at node (i, j): slope scour, wind lee / windward, hollow / ridge. */
function relief(g: SnowGrid, h: ArrayLike<number>, i: number, j: number): { keep: number; add: number } {
  const at = (a: number, b: number): number => h[Math.min(g.nz - 1, Math.max(0, b)) * g.nx + Math.min(g.nx - 1, Math.max(0, a))];
  const dx = (at(i + 1, j) - at(i - 1, j)) / (2 * g.cell);
  const dz = (at(i, j + 1) - at(i, j - 1)) / (2 * g.cell);
  const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
  const keep = 1 - (1 - SNOW.scourKeep) * smoothstep(SNOW.scourFrom, SNOW.scourFull, slope);
  // Ground rising along the wind faces it (scoured); falling away is the lee (drift).
  const along = dx * SNOW.wind[0] + dz * SNOW.wind[1];
  const lee = -SNOW.lee * Math.max(-1, Math.min(1, along / SNOW.leeSlope));
  const r = SNOW.hollowRing;
  const ring = (at(i + r, j) + at(i - r, j) + at(i, j + r) + at(i, j - r)) / 4;
  const hollow = SNOW.hollow * Math.max(-1, Math.min(1, (ring - at(i, j)) / SNOW.hollowDepth));
  return { keep, add: lee + hollow };
}

/**
 * Undisturbed cover per node (0..1): ground type shares, relief and the bank; `groundSnowAt`
 * interpolates it and applies roads and fields.
 */
export function snowBase(g: SnowGrid, heights: ArrayLike<number>, shoreLevel: ArrayLike<number> | null): Float32Array {
  const out = new Float32Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++) {
    for (let i = 0; i < g.nx; i++) {
      const k = j * g.nx + i;
      const code = g.ground[k];
      if (code === GROUND_WATER || code === GROUND_FORD) continue;
      const [f, t, m] = shares(g, i, j);
      const r = relief(g, heights, i, j);
      let s = (SNOW.open + r.add) * r.keep;
      s *= (1 - (1 - SNOW.forestKeep) * f) * (1 - (1 - SNOW.townKeep) * t) * (1 - (1 - SNOW.mudKeep) * m);
      const lvl = shoreLevel ? shoreLevel[k] : NaN;
      if (!Number.isNaN(lvl)) s *= smoothstep(SNOW.bankDry[0], SNOW.bankDry[1], heights[k] - lvl);
      out[k] = clamp01(s);
    }
  }
  return out;
}

/** Packed carriageway, ploughed-up berm beside it, plain cover beyond (distance from the centreline). */
export function snowRoad(rd: number): number {
  const berm = 1 + SNOW.berm * (1 - smoothstep(SNOW.bermEnd[0], SNOW.bermEnd[1], rd));
  return SNOW.road + (berm - SNOW.road) * smoothstep(SNOW.roadEdge[0], SNOW.roadEdge[1], rd);
}

/** Cover share of a field crop layer, varied per field by the plan's field byte (0..255). */
export function snowFieldK(layer: number, info: number): number {
  const k = layer === layerIndex('plough') ? SNOW.fieldPlough : layer === layerIndex('stubble') ? SNOW.fieldStubble : SNOW.fieldGrass;
  const v = info * 0.618034;
  return k + (v - Math.floor(v) - 0.5) * SNOW.fieldVar;
}

/** Field term from the plan: thin under the hedge bushes, a drift filling in just off them. */
export function snowHedge(fieldK: number, d: number): number {
  const drift = smoothstep(SNOW.hedgeDriftIn[0], SNOW.hedgeDriftIn[1], d) * (1 - smoothstep(SNOW.hedgeDriftOut[0], SNOW.hedgeDriftOut[1], d)) * SNOW.hedgeDrift;
  const under = 1 - (1 - SNOW.hedgeUnder) * (1 - smoothstep(SNOW.hedgeUnderEdge[0], SNOW.hedgeUnderEdge[1], d));
  return (fieldK + (1 - fieldK) * drift) * under;
}

/** Mean field cover over the six field colours (no plan yet). */
const FIELD_MEAN = [0, 1, 2, 3, 4, 5].reduce((a, ci) => a + snowFieldK(fieldLayer(ci), 128) / 6, 0);

function fieldTerm(f: SnowField, x: number, z: number): number {
  const p = f.plan;
  if (!p) return FIELD_MEAN;
  const i = Math.min(p.w - 1, Math.max(0, Math.floor(x / p.texel)));
  const j = Math.min(p.h - 1, Math.max(0, Math.floor(z / p.texel)));
  const o = (j * p.w + i) * 4;
  const pair = p.data[o];
  // Only base ground (the field's crop) is a field; forest, mud and rock keep their own cover.
  if ((pair & 15) !== BASE_ID && pair >> 4 !== BASE_ID) return 1;
  const info = p.data[o + 1];
  return snowHedge(snowFieldK(fieldLayer(info & 7), info), decodeDist(p.data[o + 2]));
}

/** Bilinear read of a per-node array at world (x, z) (clamped to the grid). */
function nodeAt(f: SnowField, a: ArrayLike<number>, x: number, z: number): number {
  const fx = Math.min(Math.max(x / f.cell, 0), f.nx - 1.0001);
  const fz = Math.min(Math.max(z / f.cell, 0), f.nz - 1.0001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const k = j * f.nx + i;
  const top = a[k] + (a[k + 1] - a[k]) * tx;
  const bot = a[k + f.nx] + (a[k + f.nx + 1] - a[k + f.nx]) * tx;
  return top + (bot - top) * tz;
}

/**
 * Snow cover (0 bare .. 1 deep) of the undisturbed ground at world (x, z): 0 in every season but
 * winter. Pure and deterministic; about 30 array reads, meant for placement time, not per frame.
 * Agrees with the shader's mean cover (it draws the same value broken into patches close in).
 */
export function groundSnowAt(f: SnowField, x: number, z: number): number {
  if (!f.winter || !Number.isFinite(x) || !Number.isFinite(z)) return 0;
  let s = nodeAt(f, f.base, x, z) * snowRoad(nodeAt(f, f.roadD, x, z));
  const farmK = smoothstep(SNOW.farmRamp[0], SNOW.farmRamp[1], nodeAt(f, f.farm, x, z));
  if (farmK > 0) s *= 1 + (fieldTerm(f, x, z) - 1) * farmK;
  const t = townAt(f.towns, x, z);
  s *= (1 + (SNOW_TOWN.street - 1) * t.street) * (1 + (SNOW_TOWN.yard - 1) * t.yard);
  s *= 1 - (1 - SNOW_TOWN.trample) * nearBuilding(f.buildings, x, z);
  return clamp01(s);
}

/**
 * Packed / trampled share (0..1) at (x, z): road carriageways, town streets and the ground around
 * buildings, drawn as grey-brown packed snow and slush rather than clean snow. 0 outside winter.
 */
export function groundPackedAt(f: SnowField, x: number, z: number): number {
  if (!f.winter || !Number.isFinite(x) || !Number.isFinite(z)) return 0;
  const road = 1 - smoothstep(SNOW.roadEdge[0], SNOW.roadEdge[1], nodeAt(f, f.roadD, x, z));
  const street = townAt(f.towns, x, z).street;
  return clamp01(Math.max(road, street, 0.6 * nearBuilding(f.buildings, x, z)));
}
