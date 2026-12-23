import * as THREE from 'three';
import { InstanceLayer } from './units/instanceLayer';
import type { Slot } from './units/slotRegion';

/**
 * Soft contact shadows: one dark, blurred, ground-aligned quad under every soldier, gun and
 * vehicle (a single instanced draw, no shadow-map cost). They make units visibly sit on the
 * ground where the sun shadow is weak, off (low tier) or falls away from the feet on a slope.
 */

/** Lift along the ground normal (m) on top of the polygon offset, against z-fighting. */
const LIFT = 0.06;

function blobTexture(): THREE.Texture | null {
  // No canvas outside a browser (node tests): the blob draws untextured there.
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,1)');
  // 6.0: a tighter core and a shorter tail (was 0.85 at 0.45, 0.35 at 0.75): the blob grounds the
  // feet instead of merging a squad's blobs into one grey smear.
  grd.addColorStop(0.32, 'rgba(0,0,0,0.9)');
  grd.addColorStop(0.58, 'rgba(0,0,0,0.38)');
  grd.addColorStop(0.82, 'rgba(0,0,0,0.07)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Units stage 12: the blobs live in an InstanceLayer (one draw as before). Blobs pushed this frame
 * are transient; a unit that stays still keeps its blobs in persistent slots (keepBlock) and is not
 * re-pushed while it is skipped; releaseBlock frees them when it is drawn again, leaves or dies.
 */
export class ContactShadows {
  private readonly layer: InstanceLayer;

  constructor(parent: THREE.Object3D) {
    const geo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: '#000000', map: blobTexture(), transparent: true, opacity: 0.72, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false,
    });
    this.layer = new InstanceLayer(parent, geo, mat, null, [], 1024, false, { name: 'contactBlobs', tailDiff: true });
    // Before the other transparent passes (effects, rings) so smoke is not darkened twice.
    this.layer.mesh.renderOrder = -1;
  }

  begin(): void {
    this.layer.begin();
  }

  end(): void {
    this.layer.end();
    // Growing replaces the mesh: keep the draw order and the on / off switch.
    this.layer.mesh.renderOrder = -1;
    this.layer.mesh.visible = this.on && this.layer.count > 0;
  }

  /** Blobs drawn so far this frame (kept + pushed): where the next push lands. */
  get count(): number {
    return this.layer.count;
  }

  /** Keep the n blobs pushed from `start` this frame in persistent slots. */
  keepBlock(start: number, n: number): Slot[] {
    const out: Slot[] = [];
    for (let i = 0; i < n; i++) out.push(this.layer.keep(start + i));
    return out;
  }

  /** Free kept blobs. */
  releaseBlock(slots: readonly Slot[]): void {
    for (const s of slots) this.layer.release(s);
  }

  /**
   * A blob centred at (x, y, z) on ground with unit normal (nx, ny, nz), elongated along the
   * horizontal heading (ch, sh): half-extents `ra` along and `rb` across (m).
   */
  push(x: number, y: number, z: number, nx: number, ny: number, nz: number, ch: number, sh: number, ra: number, rb: number): void {
    const b = this.args;
    b[0] = x; b[1] = y; b[2] = z; b[3] = nx; b[4] = ny; b[5] = nz; b[6] = ch; b[7] = sh; b[8] = ra; b[9] = rb;
    this.pushFrom(b);
  }

  /**
   * push() with its ten numbers in b[0..9] (x, y, z, normal, heading cos / sin, radii). Units stage
   * 12: doubles passed to a call that is not inlined are boxed, one heap number each; thousands of
   * soldier blobs a frame made 10 MB/s of garbage. Callers on the per-soldier path fill a scratch
   * Float64Array instead (module-private, reused; read at once).
   */
  pushFrom(b: Float64Array): void {
    const x = b[0]; const y = b[1]; const z = b[2]; const nx = b[3]; const ny = b[4]; const nz = b[5];
    const ch = b[6]; const sh = b[7]; const ra = b[8]; const rb = b[9];
    // Forward tangent: heading projected onto the ground plane.
    let fx = ch - nx * (ch * nx + sh * nz);
    let fy = -ny * (ch * nx + sh * nz);
    let fz = sh - nz * (ch * nx + sh * nz);
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    // Side = forward × normal.
    const sx = fy * nz - fz * ny;
    const sy = fz * nx - fx * nz;
    const sz = fx * ny - fy * nx;
    const i = this.layer.add();
    const at = i * 16;
    // Into a scratch row first: a blob that holds last frame's numbers in its slot is not
    // re-uploaded (tailDiff layer; stage 12: static squads upload nothing).
    const m = this.row;
    m[0] = fx * ra; m[1] = fy * ra; m[2] = fz * ra; m[3] = 0;
    m[4] = nx; m[5] = ny; m[6] = nz; m[7] = 0;
    m[8] = sx * rb; m[9] = sy * rb; m[10] = sz * rb; m[11] = 0;
    m[12] = x + nx * LIFT; m[13] = y + ny * LIFT; m[14] = z + nz * LIFT; m[15] = 1;
    const te = this.layer.matrices;
    let same = i < this.layer.uploaded;
    for (let e = 0; e < 16 && same; e++) same = te[at + e] === m[e];
    if (same) return;
    te.set(m, at);
    this.layer.changedAt(i);
  }

  private on = true;
  /** Scratch for push() (see pushFrom). */
  private readonly args = new Float64Array(10);
  /** One blob's matrix (Float32, as stored), compared with its slot before writing. */
  private readonly row = new Float32Array(16);

  set visible(on: boolean) {
    this.on = on;
    this.layer.mesh.visible = on && this.layer.count > 0;
  }

  /** The instance matrices drawn (tests: compare the blob layer between two runs). */
  rows(): Float32Array {
    return this.layer.matrices.slice(0, this.layer.count * 16);
  }
}
