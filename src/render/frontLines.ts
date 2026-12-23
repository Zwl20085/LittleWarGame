import * as THREE from 'three';
import { CONTESTED, NEUTRAL, type FrontlineField } from '../sim/frontline';
import { InkBuffer, inkMesh, inkUniforms, setInkTowns, type InkView } from './overlay/inkStroke';
import { inkHex, rimHex } from './overlay/inkPalette';
import { FieldDiff } from './overlay/fieldDiff';

/**
 * Core half-width (px at 1440p) of each side's stroke; the two sides meet on the contour. 6.0: 1.6
 * (was 0.85: a hairline close in); the ink shader feathers the outer 40 % of the half-width.
 */
const HALF_PX = 1.6;
/** Depth pull toward the camera (NDC units, depthBias.ts) so trees and low rises do not chop the line. */
const BIAS = 0.004;
const LIFT = 1.2;

// Marching-squares edge pairs per case (corner bits: 1=bl, 2=br, 4=tr, 8=tl; edges 0=b,1=r,2=t,3=l).
const CASES: number[][] = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2],
  [2, 3], [2, 0], [0, 1, 2, 3], [2, 1], [1, 3], [1, 0], [0, 3], [],
];

/**
 * Crisp front-line ink: for every faction, the 0.5 contour of its (lightly blurred) territory is
 * traced with marching squares and kept only where it borders another faction's ground. Each
 * side draws its own ink, offset into its own territory, so a contact line reads as a
 * two-colour ink stroke. 5.0: screen-pixel strokes with anti-aliased edges and a faint dark rim
 * (render/overlay/inkStroke.ts); rebuilt on field changes only.
 */
export class FrontLines {
  readonly mesh: THREE.Mesh;
  private readonly uniforms = inkUniforms(0.95, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 0.55 };
  private townsSet = false;
  /** Reused across rebuilds (render/overlay/inkBuffer.ts). */
  private buf: InkBuffer | null = null;
  private readonly changes = new FieldDiff();
  /** Geometry rebuilds so far. */
  get rebuilds(): number {
    return this.buf?.commits ?? 0;
  }
  private vals = new Float32Array(0);
  private active = new Uint8Array(0);

  constructor() {
    this.mesh = inkMesh(this.uniforms, this.view, 2);
  }

  /** Per-frame: zoom (pixel scale). `realDt` is unused since 5.0. */
  update(_realDt: number, ppm: number): void {
    this.view.ppm = ppm;
    // Same strength at every zoom (no line gets weaker as the camera comes closer).
    this.uniforms.uAlpha.value = 0.9;
  }

  /**
   * Re-trace the contact lines. `towns` (x, z, r; static, taken on the first call that has them)
   * fade the ink over built-up ground like the operation washes.
   */
  rebuild(field: FrontlineField, colors: readonly THREE.Color[], heightAt: (x: number, z: number) => number, towns?: readonly { x: number; z: number; r: number }[]): void {
    if (towns && !this.townsSet) {
      this.townsSet = true;
      setInkTowns(this.uniforms, towns);
    }
    const { nx, nz, cell, owner } = field;
    // A new field version often changes no cell: nothing to re-trace then.
    if (!this.changes.diff(owner, nx, nz)) return;
    if (this.vals.length !== nx * nz) this.vals = new Float32Array(nx * nz);
    this.buf ??= new InkBuffer(heightAt, LIFT);
    const buf = this.buf;
    buf.reset();
    const v = this.vals;
    if (this.active.length !== nx * nz) this.active = new Uint8Array(nx * nz);
    const act = this.active;
    let cur = 0;
    // Blurred indicator inside the contact band, exact 0/1 elsewhere.
    const val = (k: number): number => (act[k] ? v[k] : owner[k] === cur ? 1 : 0);
    const vAt = (i: number, j: number): number => val(Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i)));
    // Bilinear sample of the indicator field at world (x, z); samples sit at cell centres.
    const sample = (x: number, z: number): number => {
      const fx = x / cell - 0.5;
      const fz = z / cell - 0.5;
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      const tx = fx - i;
      const tz = fz - j;
      return (vAt(i, j) * (1 - tx) + vAt(i + 1, j) * tx) * (1 - tz) + (vAt(i, j + 1) * (1 - tx) + vAt(i + 1, j + 1) * tx) * tz;
    };
    const ownerAt = (x: number, z: number): number => {
      const i = Math.min(nx - 1, Math.max(0, Math.floor(x / cell)));
      const j = Math.min(nz - 1, Math.max(0, Math.floor(z / cell)));
      return owner[j * nx + i];
    };
    const ex = [0, 0];
    const ez = [0, 0];
    // Only cells within 2 of a contact between two owners need the blur (borders with neutral
    // ground are never drawn); elsewhere the indicator is exactly 0/1.
    act.fill(0);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const o = owner[k];
        if (o === NEUTRAL) continue;
        const or = i + 1 < nx ? owner[k + 1] : o;
        const od = j + 1 < nz ? owner[k + nx] : o;
        if ((or !== o && or !== NEUTRAL) || (od !== o && od !== NEUTRAL)) {
          for (let jj = Math.max(0, j - 2); jj <= Math.min(nz - 1, j + 3); jj++) {
            for (let ii = Math.max(0, i - 2); ii <= Math.min(nx - 1, i + 3); ii++) act[jj * nx + ii] = 1;
          }
        }
      }
    }
    const list: number[] = [];
    for (let k = 0; k < nx * nz; k++) if (act[k]) list.push(k);
    for (let f = 0; f < colors.length; f++) {
      cur = f;
      let any = false;
      for (let k = 0; k < nx * nz; k++) if (owner[k] === f) { any = true; break; }
      if (!any) continue;
      // Indicator blurred 3×3 so the traced contour is diagonal-smooth, not 10 m stairs.
      for (const k of list) {
        {
          const i = k % nx;
          const j = (k - i) / nx;
          let s = 0;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = Math.min(nx - 1, Math.max(0, i + di));
              const jj = Math.min(nz - 1, Math.max(0, j + dj));
              s += owner[jj * nx + ii] === f ? (di === 0 && dj === 0 ? 4 : di === 0 || dj === 0 ? 2 : 1) : 0;
            }
          }
          v[j * nx + i] = s / 16;
        }
      }
      const hex = `#${colors[f].getHexString()}`;
      buf.style({ ink: inkHex(hex), rim: rimHex(hex), alpha: 1 });
      for (const k of list) {
        const i = k % nx;
        const j = (k - i) / nx;
        if (i >= nx - 1 || j >= nz - 1) continue;
        {
          const a = val(k);
          const b = val(k + 1);
          const cc = val(k + nx + 1);
          const d = val(k + nx);
          const code = (a > 0.5 ? 1 : 0) | (b > 0.5 ? 2 : 0) | (cc > 0.5 ? 4 : 0) | (d > 0.5 ? 8 : 0);
          const segs = CASES[code];
          if (segs.length === 0) continue;
          const x0 = (i + 0.5) * cell;
          const z0 = (j + 0.5) * cell;
          for (let s = 0; s < segs.length; s += 2) {
            for (let e = 0; e < 2; e++) {
              const edge = segs[s + e];
              // Interpolated crossing on the edge.
              if (edge === 0) { ex[e] = x0 + cell * lerpT(a, b); ez[e] = z0; }
              else if (edge === 1) { ex[e] = x0 + cell; ez[e] = z0 + cell * lerpT(b, cc); }
              else if (edge === 2) { ex[e] = x0 + cell * lerpT(d, cc); ez[e] = z0 + cell; }
              else { ex[e] = x0; ez[e] = z0 + cell * lerpT(a, d); }
            }
            const dx = ex[1] - ex[0];
            const dz = ez[1] - ez[0];
            const len = Math.hypot(dx, dz);
            if (len < 1e-3) continue;
            let px = -dz / len;
            let pz = dx / len;
            const mx = (ex[0] + ex[1]) / 2;
            const mz = (ez[0] + ez[1]) / 2;
            if (sample(mx + px * 3, mz + pz * 3) < sample(mx - px * 3, mz - pz * 3)) { px = -px; pz = -pz; }
            // Only where the far side belongs to another faction (or is being fought over).
            const o = ownerAt(mx - px * cell, mz - pz * cell);
            if (o === f || o === NEUTRAL) continue;
            if (o !== CONTESTED && o < 0) continue;
            contactStroke(buf, ex, ez, px, pz);
          }
        }
      }
    }
    buf.commit(this.mesh);
  }

  clear(): void {
    this.changes.reset();
    if (!this.buf) return;
    this.buf.reset();
    this.buf.commit(this.mesh);
  }
}

function lerpT(a: number, b: number): number {
  const d = b - a;
  return Math.abs(d) < 1e-6 ? 0.5 : Math.min(1, Math.max(0, (0.5 - a) / d));
}

/** One contour segment (ex/ez ends) drawn on the side of its own territory (normal px, pz). */
function contactStroke(b: InkBuffer, ex: readonly number[], ez: readonly number[], px: number, pz: number): void {
  const len = Math.hypot(ex[1] - ex[0], ez[1] - ez[0]);
  const dx = (ex[1] - ex[0]) / len;
  const dz = (ez[1] - ez[0]) / len;
  // Shift is to the world-left of the direction, (-dz, dx): flip it toward the own side.
  const shift = (-dz * px + dx * pz >= 0 ? 1 : -1) * HALF_PX;
  b.begin();
  b.section(ex[0], ez[0], dx, dz, -0.4, shift, HALF_PX, 0, len);
  b.section(ex[1], ez[1], dx, dz, 0.4, shift, HALF_PX, len, len);
}
