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
 * slopes: the onset moves from 24 to 38 degrees and the ramp widens, so only real cliffs show rock
 * (5.0 fix: 25-44 degree slopes in woods read as hard-edged grey scree decals).
 */
export function rockWeight(slopeDeg: number, rel: number, forest = 0): number {
  const f = Math.min(1, Math.max(0, forest));
  return Math.min(0.88, Math.max(0, (slopeDeg - 24 - 14 * f) / (19 + 5 * f)) + Math.max(0, rel - 0.82) * 0.9 * (1 - f));
}

/**
 * Share of town ground (0..1) at every node: full among the houses, thinning over the last ~25 m to nothing at the edge of the
 * settlement's disc, so the worn ground gives way to the meadow raggedly instead of along a circle.
 */
export function townShare(g: Pick<GroundGrid, 'nx' | 'nz' | 'ground'>): Float32Array {
  const { nx, nz } = g;
  const R = 5;
  let soft = new Float32Array(nx * nz);
  for (let k = 0; k < soft.length; k++) soft[k] = g.ground[k] === TOWN ? 1 : 0;
  const sharp = soft;
  for (const [dx, count, step] of [[1, nx, nx], [nx, nz, 1]] as const) {
    const out = new Float32Array(soft.length);
    for (let line = 0; line < (dx === 1 ? nz : nx); line++) {
      const at = (i: number): number => soft[line * step + Math.min(count - 1, Math.max(0, i)) * dx];
      let sum = 0;
      for (let i = -R; i <= R; i++) sum += at(i);
      for (let i = 0; i < count; i++) {
        out[line * step + i * dx] = sum / (2 * R + 1);
        sum += at(i + R + 1) - at(i - R);
      }
    }
    soft = out;
  }
  for (let k = 0; k < soft.length; k++) {
    const t = Math.min(1, Math.max(0, (soft[k] - 0.4) / 0.45));
    soft[k] = sharp[k] * t * t * (3 - 2 * t);
  }
  return soft;
}

export function groundWeights(g: GroundGrid, surface: ArrayLike<number>): GroundWeights {
  const { nx, nz, cell } = g;
  const a = new Float32Array(nx * nz * 4);
  const b = new Float32Array(nx * nz * 4);
  const cl = (v: number, n: number): number => Math.min(n - 1, Math.max(0, v));
  const sAt = (i: number, j: number): number => surface[cl(j, nz) * nx + cl(i, nx)];
  const relMax = Math.max(45, g.maxHeight);
  const town = townShare(g);
  const worn = countrysideWorn(g);
  const lanes = countrysideLanes(g);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let f = 0, m = 0, fd = 0, w = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const gg = g.ground[cl(j + dj, nz) * nx + cl(i + di, nx)];
          if (gg === FOREST) f++;
          else if (gg === MUD) m++;
          else if (gg === FORD) fd++;
          else if (gg === WATER) w++;
        }
      }
      a[k * 4] = f / 9;
      a[k * 4 + 1] = Math.max(town[k], worn ? worn[k] * 0.8 : 0); // 5.1: farm yards and lanes read as worn ground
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
