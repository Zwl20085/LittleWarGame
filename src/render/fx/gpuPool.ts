import * as THREE from 'three';
import { killRecord, REC, REC_FLOATS } from './layout';
import { RingPool, type BandSpec } from './ringPool';
import { RECORD_ATTRS } from './shaders/common';

/**
 * One GPU particle pool: a ring-allocated interleaved instance buffer of spawn records (32
 * floats each) drawn as one instanced mesh. The CPU writes a record once at spawn and uploads
 * only the slot ranges written that frame; the vertex shader does the rest.
 */
export class GpuPool {
  readonly ring: RingPool;
  readonly data: Float32Array;
  readonly geometry: THREE.InstancedBufferGeometry;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly bandIndex = new Map<string, number>();
  /** Highest slot ever written + 1 (the draw covers only that far). */
  private highWater = 0;
  /** Latest death time of any particle spawned (the pool can skip drawing once it has passed). */
  lastDeath = -Infinity;
  spawned = 0;
  refused = 0;

  constructor(bands: readonly BandSpec[], base: THREE.BufferGeometry) {
    this.ring = new RingPool(bands);
    bands.forEach((b, i) => this.bandIndex.set(b.name, i));
    this.data = new Float32Array(Math.max(1, this.ring.capacity) * REC_FLOATS);
    for (let i = 0; i < this.ring.capacity; i++) killRecord(this.data, i);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, REC_FLOATS, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    for (const [name, attr] of Object.entries(base.attributes)) g.setAttribute(name, attr);
    RECORD_ATTRS.forEach((name, k) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, k * 4)));
    g.instanceCount = 0;
    // Positions come from the shader: never let three.js cull or sort by the template's bounds.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e7, -1e7, -1e7), new THREE.Vector3(1e7, 1e7, 1e7));
    this.geometry = g;
  }

  /** Write one record into a free slot of `band`; false if the band refused. */
  spawn(band: string, rec: Float32Array, now: number): boolean {
    const bi = this.bandIndex.get(band) ?? 0;
    const death = rec[REC.t0] + rec[REC.life];
    const slot = this.ring.alloc(bi, now, death);
    if (slot < 0) {
      this.refused++;
      return false;
    }
    this.data.set(rec, slot * REC_FLOATS);
    if (slot + 1 > this.highWater) this.highWater = slot + 1;
    if (death > this.lastDeath) this.lastDeath = death;
    this.spawned++;
    return true;
  }

  /** Anything alive or scheduled at `now`. */
  active(now: number): boolean {
    return this.lastDeath > now;
  }

  /**
   * Upload the slots written since the last call. With the effect clock `now` the draw is also
   * trimmed to the highest live slot (dead slots above it are never drawn again until a spawn
   * reaches them; amortised O(1)); without it, every slot ever written is drawn.
   */
  flush(now?: number): void {
    if (now !== undefined) this.highWater = this.ring.liveTop(now, this.highWater);
    const ranges = this.ring.takeDirty();
    this.geometry.instanceCount = this.highWater;
    if (ranges.length === 0) return;
    // Ranges accumulate until three.js uploads (and clears) them: a frame in which the mesh is
    // hidden does not upload, and clearing here would lose that frame's writes (stale particles).
    for (const r of ranges) this.buffer.addUpdateRange(r.start * REC_FLOATS, (r.end - r.start) * REC_FLOATS);
    this.buffer.needsUpdate = true;
  }

  /** Kill everything (lab reset). */
  clear(): void {
    this.ring.clear();
    for (let i = 0; i < this.ring.capacity; i++) killRecord(this.data, i);
    this.lastDeath = -Infinity;
  }

  /** Free count of a band at `now` (O(band size); used sparingly for pressure checks). */
  live(now: number): number {
    return this.ring.liveCount(now);
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

/** Unit quad (corners ±0.5 in xy, uv 0..1), the template of sprite and streak pools. */
export function quadTemplate(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}
