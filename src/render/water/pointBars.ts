import type { RiverLine } from './waterField';

/**
 * Point bars (water stage 3; pure, render heights only): on the inside of a river bend the bed
 * shoals into a sand and pebble bar, its crest just under or just above the water. Built from
 * the centreline's turn over a river width and a half either side of each vertex: inside a bend (the side the river turns toward), the bed
 * is raised toward the surface, most at the inner bank and near the bend's apex, fading along the
 * river over about two river widths. Straight reaches and the outer bank are untouched.
 */
export const BARS = {
  /** Turn (radians) at a centreline vertex from which a bar forms, and where it is full. */
  turnFrom: 0.25,
  turnFull: 0.9,
  /** Reach along the river either side of the apex, in river widths. */
  reachWidths: 2,
  /** Bar crest relative to the water surface (m): from slightly under to slightly above. */
  maxAbove: 0.25,
  crestBelow: 0.35,
} as const;

export interface BarGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  readonly waterSurface: ArrayLike<number>;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function pointBars(g: BarGrid, src: ArrayLike<number>, rivers: readonly RiverLine[]): Float32Array {
  const out = Float32Array.from(src);
  for (const r of rivers) {
    const p = r.points;
    const half = r.width / 2;
    const reach = r.width * BARS.reachWidths;
    // Arc length along the centreline: the turn is measured between chords one river width
    // either side (a smoothed centreline spreads a bend over many small vertex turns).
    const arc = [0];
    for (let v = 1; v < p.length; v++) arc.push(arc[v - 1] + Math.hypot(p[v].x - p[v - 1].x, p[v].z - p[v - 1].z));
    const at = (s: number): { x: number; z: number } => {
      const t = Math.max(0, Math.min(arc[arc.length - 1], s));
      let v = 1;
      while (v < arc.length - 1 && arc[v] < t) v++;
      const u = (t - arc[v - 1]) / Math.max(1e-6, arc[v] - arc[v - 1]);
      return { x: p[v - 1].x + (p[v].x - p[v - 1].x) * u, z: p[v - 1].z + (p[v].z - p[v - 1].z) * u };
    };
    const win = r.width * 1.5;
    for (let v = 1; v < p.length - 1; v++) {
      const pa = at(arc[v] - win);
      const pb = at(arc[v] + win);
      const ax = p[v].x - pa.x;
      const az = p[v].z - pa.z;
      const bx = pb.x - p[v].x;
      const bz = pb.z - p[v].z;
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la < 1e-6 || lb < 1e-6) continue;
      const cross = (ax * bz - az * bx) / (la * lb);
      const dot = (ax * bx + az * bz) / (la * lb);
      const turn = Math.atan2(cross, dot);
      const k = smooth(BARS.turnFrom, BARS.turnFull, Math.abs(turn));
      if (k <= 0) continue;
      // Inner side: the bisector of the turn, pointing to the side the river turns toward.
      let ix = -ax / la + bx / lb;
      let iz = -az / la + bz / lb;
      const il = Math.hypot(ix, iz) || 1;
      ix /= il;
      iz /= il;
      const cx = p[v].x;
      const cz = p[v].z;
      const R = reach + half;
      const i0 = Math.max(0, Math.floor((cx - R) / g.cell));
      const i1 = Math.min(g.nx - 1, Math.ceil((cx + R) / g.cell));
      const j0 = Math.max(0, Math.floor((cz - R) / g.cell));
      const j1 = Math.min(g.nz - 1, Math.ceil((cz + R) / g.cell));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const kk = j * g.nx + i;
          const surf = g.waterSurface[kk];
          if (Number.isNaN(surf) || out[kk] >= surf) continue;
          const rx = i * g.cell - cx;
          const rz = j * g.cell - cz;
          const side = rx * ix + rz * iz;
          if (side <= 0) continue;
          const far = Math.hypot(rx, rz);
          const along = 1 - smooth(half, R, far);
          const inner = smooth(0, half * 1.4, side);
          const w = k * along * inner;
          if (w <= 0) continue;
          const crest = surf - BARS.crestBelow + (BARS.crestBelow + BARS.maxAbove) * w;
          if (crest > out[kk]) out[kk] = out[kk] + (crest - out[kk]) * Math.min(1, w * 1.4);
        }
      }
    }
  }
  return out;
}
