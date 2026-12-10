/**
 * Bridge approaches (water stage 2; pure): the drawn ground along the road at each end of a
 * bridge is brought to the deck's road height, flat over the abutment and easing back to the
 * terrain over APPROACH.length m, with shoulders either side, so the road meets the deck with no
 * bump or gap. Render heights only: the sim's ground is untouched (units on land stand on the
 * render heights via TerrainView.surfaceAt, so they follow the ramp too).
 */
export const APPROACH = { length: 14, shoulder: 5 } as const;

export interface ApproachRamp {
  readonly x: number;
  readonly z: number;
  /** Bridge direction (radians, atan2(dz, dx)). */
  readonly angle: number;
  readonly length: number;
  /** Half the road width the ramp keeps flat across (m). */
  readonly halfWidth: number;
  /** Road height on the deck (m). */
  readonly deck: number;
  /** Abutment length inside the bridge ends (m): flat at the deck height. */
  readonly endLen: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function applyApproachRamps(src: ArrayLike<number>, g: { nx: number; nz: number; cell: number }, ramps: readonly ApproachRamp[]): Float32Array {
  const out = Float32Array.from(src);
  const weight = new Float32Array(out.length);
  const target = new Float32Array(out.length);
  for (const r of ramps) {
    const dx = Math.cos(r.angle);
    const dz = Math.sin(r.angle);
    const reach = r.length / 2 + APPROACH.length + r.halfWidth + APPROACH.shoulder;
    const i0 = Math.max(0, Math.floor((r.x - reach) / g.cell));
    const i1 = Math.min(g.nx - 1, Math.ceil((r.x + reach) / g.cell));
    const j0 = Math.max(0, Math.floor((r.z - reach) / g.cell));
    const j1 = Math.min(g.nz - 1, Math.ceil((r.z + reach) / g.cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const px = i * g.cell - r.x;
        const pz = j * g.cell - r.z;
        const along = px * dx + pz * dz;
        const across = Math.abs(-px * dz + pz * dx);
        // Distance beyond the nearer bridge end (negative: on the bridge).
        const t = Math.abs(along) - r.length / 2;
        if (t < -r.endLen || t > APPROACH.length) continue;
        const wa = t <= 0 ? 1 : 1 - smooth(0, APPROACH.length, t);
        const wc = 1 - smooth(r.halfWidth, r.halfWidth + APPROACH.shoulder, across);
        const w = wa * wc;
        const k = j * g.nx + i;
        if (w > weight[k]) {
          weight[k] = w;
          target[k] = r.deck;
        }
      }
    }
  }
  for (let k = 0; k < out.length; k++) if (weight[k] > 0) out[k] += (target[k] - out[k]) * weight[k];
  return out;
}
