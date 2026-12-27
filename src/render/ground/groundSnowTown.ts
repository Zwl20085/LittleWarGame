import { STREET_SCALE } from '../townPlan';

/**
 * Winter ground in settlements (groundSnow.ts): trodden streets and packed ground around buildings,
 * snowed-in yards behind the houses. Pure functions of the town street grids (townPlan.ts, the same
 * street distance the terrain shader draws) and the sim's 2 m building occupancy raster.
 */

/** The parts of a town street grid read here (townPlan.ts TownGrid fits). */
export interface SnowTown {
  readonly x: number;
  readonly z: number;
  readonly ang: number;
  readonly half: number;
  readonly cell: number;
  readonly reach: number;
}

/** The sim's building occupancy raster (terrain.ts bldH: roof height per 2 m cell, 0 = open). */
export interface SnowBuildings {
  readonly data: ArrayLike<number>;
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
}

export const SNOW_TOWN = {
  /** Street half width (m x STREET_SCALE, from the centre line): fully trodden inside, fading out by `streetOut`. */
  streetIn: 5,
  streetOut: 6.5,
  /** Cover kept on a trodden street, and the yard gain from `yardIn` to `yardOut` m off the street. */
  street: 0.45,
  yard: 1.35,
  yardIn: 9,
  yardOut: 13,
  /** Ground within `trampleR` m of a building is trampled to this share (shovelled paths, doorways). */
  trampleR: 4,
  trample: 0.7,
  /** Trampling fades out in rings (m, weight) beyond `trampleR`: no hard outline on the open snow. */
  trampleRings: [[10, 0.5], [16, 0.25]] as readonly (readonly [number, number])[],
  /** The town's streets fade out from `edgeIn` m inside the reach to `edgeOut` m beyond it. */
  edgeIn: 5,
  edgeOut: -20,
} as const;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface TownSample {
  /** Trodden street share (0..1). */
  readonly street: number;
  /** Yard share (0..1): deep inside a block, away from the streets. */
  readonly yard: number;
}

const NONE: TownSample = { street: 0, yard: 0 };

/** Street and yard shares at (x, z): the nearest town grid whose reach covers the point. */
export function townAt(towns: readonly SnowTown[], x: number, z: number): TownSample {
  for (const g of towns) {
    const dx = x - g.x;
    const dz = z - g.z;
    const inside = g.reach - Math.hypot(dx, dz);
    if (inside < SNOW_TOWN.edgeOut) continue;
    const off = g.half + g.cell / 2;
    const ca = Math.cos(g.ang);
    const sa = Math.sin(g.ang);
    const qu = (dx * ca + dz * sa + off) / g.cell;
    const qv = (-dx * sa + dz * ca + off) / g.cell;
    const fu = Math.abs(qu + 0.5 - Math.floor(qu + 0.5) - 0.5) * g.cell;
    const fv = Math.abs(qv + 0.5 - Math.floor(qv + 0.5) - 0.5) * g.cell;
    const d = Math.min(fu, fv) * STREET_SCALE;
    const inT = smooth(SNOW_TOWN.edgeOut, SNOW_TOWN.edgeIn, inside);
    return { street: (1 - smooth(SNOW_TOWN.streetIn, SNOW_TOWN.streetOut, d)) * inT, yard: smooth(SNOW_TOWN.yardIn, SNOW_TOWN.yardOut, d) * inT };
  }
  return NONE;
}

const RING = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]] as const;

function occupied(b: SnowBuildings, x: number, z: number): boolean {
  const i = Math.floor(x / b.cell);
  const j = Math.floor(z / b.cell);
  return i >= 0 && j >= 0 && i < b.nx && j < b.nz && b.data[j * b.nx + i] > 0;
}

/**
 * Trampling around buildings at (x, z), 0..1: 1 if a building stands within `trampleR` m (centre
 * and 8 probes), else the weight of the nearest ring (8 probes each) that touches one, else 0.
 */
export function nearBuilding(b: SnowBuildings | null, x: number, z: number): number {
  if (!b || b.nx === 0) return 0;
  if (occupied(b, x, z)) return 1;
  const rings: readonly (readonly [number, number])[] = [[SNOW_TOWN.trampleR, 1], ...SNOW_TOWN.trampleRings];
  for (const [r, w] of rings) {
    for (const [dx, dz] of RING) if (occupied(b, x + dx * r, z + dz * r)) return w;
  }
  return 0;
}
