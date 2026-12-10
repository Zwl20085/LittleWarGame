import * as THREE from 'three';
import { InstanceBatch } from './instancing';

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

/**
 * An InstanceBatch refilled the same way (begin → push… → end) that uploads only the instances
 * whose matrix or colour differ from what the GPU already holds (5.0 stage 5): a refill that
 * writes the same instances in the same order uploads nothing. The CPU arrays always mirror the
 * GPU buffers (every change is uploaded), so comparing against them is exact. Not strided.
 */
export class DiffBatch extends InstanceBatch {
  /** Changed instance range of this refill; lo > hi: none. */
  private lo = Infinity;
  private hi = -1;
  /** Bytes the end() calls asked to upload (tests, profile). */
  uploadBytes = 0;
  private label = '';

  /** Name its mesh (kept across growth: profiles and the program inventory attribute by name). */
  named(label: string): this {
    this.label = label;
    this.mesh.name = label;
    return this;
  }

  override push(m: THREE.Matrix4, c: THREE.Color, stride = 0): void {
    const i = this.count;
    const mesh = this.mesh;
    if (i >= this.capacity || this.differs(i, m.elements, c)) this.mark(i);
    super.push(m, c, stride);
    // Growth made new buffers: three uploads them whole.
    if (this.mesh !== mesh) {
      this.mark(0);
      this.mesh.name = this.label;
    }
  }

  /**
   * Push an instance stored as 16 matrix floats at `o` of `ms` and its colour (values already
   * float32-exact, e.g. Math.fround'ed when recorded): compared and written only when it differs,
   * with no Matrix4 in between (a replayed work).
   */
  pushRaw(ms: ArrayLike<number>, o: number, r: number, g: number, b: number): void {
    const i = this.count;
    if (i >= this.capacity) {
      this.push(_m.fromArray(ms as number[], o), _c.setRGB(r, g, b));
      return;
    }
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const col = this.mesh.instanceColor!.array as Float32Array;
    const d = i * 16;
    let diff = col[i * 3] !== r || col[i * 3 + 1] !== g || col[i * 3 + 2] !== b;
    for (let k = 0; k < 16 && !diff; k++) diff = m[d + k] !== ms[o + k];
    // next() reserves the slot (and writes the colour, unchanged unless it differs).
    this.next(_c.setRGB(r, g, b));
    if (diff) {
      for (let k = 0; k < 16; k++) m[d + k] = ms[o + k];
      this.mark(i);
    }
  }

  /**
   * A run of `k` instances last written at `start` and unchanged since: when this refill has
   * reached exactly `start`, their slots already hold them (CPU and GPU), so they are kept as they
   * are and nothing is compared or written. False: not at `start`, write them again (pushRaw).
   */
  keepRun(start: number, k: number): boolean {
    if (this.n !== start || start + k > this.capacity) return false;
    this.n += k;
    return true;
  }

  /** Mark instance i changed (and, after a growth, everything from 0). */
  private mark(i: number): void {
    if (i < this.lo) this.lo = i;
    if (i > this.hi) this.hi = i;
  }

  private get capacity(): number {
    return (this.mesh.instanceMatrix.array as Float32Array).length / 16;
  }

  private differs(i: number, e: readonly number[], c: THREE.Color): boolean {
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const o = i * 16;
    for (let k = 0; k < 16; k++) if (m[o + k] !== Math.fround(e[k])) return true;
    const col = this.mesh.instanceColor!.array as Float32Array;
    return col[i * 3] !== Math.fround(c.r) || col[i * 3 + 1] !== Math.fround(c.g) || col[i * 3 + 2] !== Math.fround(c.b);
  }

  override end(): void {
    const n = this.count;
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    const hi = Math.min(this.hi, n - 1);
    const im = this.mesh.instanceMatrix;
    const ic = this.mesh.instanceColor!;
    im.clearUpdateRanges();
    ic.clearUpdateRanges();
    if (this.lo <= hi) {
      const k = hi - this.lo + 1;
      im.addUpdateRange(this.lo * 16, k * 16);
      im.needsUpdate = true;
      ic.addUpdateRange(this.lo * 3, k * 3);
      ic.needsUpdate = true;
      this.uploadBytes += k * 19 * 4;
    }
    this.lo = Infinity;
    this.hi = -1;
  }
}
