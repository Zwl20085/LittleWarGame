import { countrysideLanes, countrysideWorn } from '../../sim/countryside';
/**
 * Per-vertex material weights for the ground shader (4 m grid). The weights are shares of the
 * 3 x 3 neighbourhood, so they ramp over one cell; the shader turns each ramp into a crisp,
 * irregular border with per-pixel noise and the layers' height maps.
 *
 * a = (forest, town, mud, ford gravel); b = (rock, bank, river bed, 0).
 */

const OPEN = 0;
const FOREST = 2;
const TOWN = 3;
const MUD = 4;
const WATER = 5;
const FORD = 6;

/** The parts of the sim terrain the weights read (kept small so tests can build one). */
export interface GroundGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  readonly ground: ArrayLike<number>;
  readonly waterSurface: ArrayLike<number>;
  readonly maxHeight: number;
}

export interface GroundWeights {
  readonly a: Float32Array;
  readonly b: Float32Array;
}

/**
 * Rock share from slope (degrees), relative altitude (0..1) and the forest share (0..1): the
 * terrainColor.ts rule on open ground. Inside woods the forest floor (roots, litter) holds moderate
 * slopes: the onset moves from 14 to 38 degrees and the ramp widens, so only real cliffs show rock
 * (5.0 fix: 25-44 degree slopes in woods read as hard-edged grey scree decals).
 */
export function rockWeight(slopeDeg: number, rel: number, forest = 0): number {
  const f = Math.min(1, Math.max(0, forest));
  return Math.min(0.88, Math.max(0, (slopeDeg - 14 - 24 * f) / (16 + 8 * f)) + Math.max(0, rel - 0.78) * 1.2 * (1 - f));
}

export function groundWeights(g: GroundGrid, surface: ArrayLike<number>): GroundWeights {
  const { nx, nz, cell } = g;
  const a = new Float32Array(nx * nz * 4);
  const b = new Float32Array(nx * nz * 4);
  const cl = (v: number, n: number): number => Math.min(n - 1, Math.max(0, v));
  const sAt = (i: number, j: number): number => surface[cl(j, nz) * nx + cl(i, nx)];
  const relMax = Math.max(45, g.maxHeight);
  const worn = countrysideWorn(g);
  const lanes = countrysideLanes(g);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let f = 0, t = 0, m = 0, fd = 0, w = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const gg = g.ground[cl(j + dj, nz) * nx + cl(i + di, nx)];
          if (gg === FOREST) f++;
          else if (gg === TOWN) t++;
          else if (gg === MUD) m++;
          else if (gg === FORD) fd++;
          else if (gg === WATER) w++;
        }
      }
      a[k * 4] = f / 9;
      a[k * 4 + 1] = Math.max(t / 9, worn ? worn[k] * 0.8 : 0); // 5.1: farm yards and lanes read as worn ground
      a[k * 4 + 2] = Math.max(m / 9, lanes ? lanes[k] * 0.6 : 0); // 5.1: farm lanes as darker earth tracks
      a[k * 4 + 3] = fd / 9;
      const dx = (sAt(i + 1, j) - sAt(i - 1, j)) / (2 * cell);
      const dz = (sAt(i, j + 1) - sAt(i, j - 1)) / (2 * cell);
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
      b[k * 4] = rockWeight(slope, Math.min(1, surface[k] / relMax), f / 9);
      const gk = g.ground[k];
      const dryShore = gk !== WATER && gk !== FORD && !Number.isNaN(g.waterSurface[k]);
      b[k * 4 + 1] = dryShore || (gk === OPEN && w > 0 && w < 9) ? 1 : 0;
      b[k * 4 + 2] = w / 9;
    }
  }
  return { a, b };
}
