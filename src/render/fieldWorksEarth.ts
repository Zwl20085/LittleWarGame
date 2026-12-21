import * as THREE from 'three';
import type { SweepArrays } from './trenchSweep';

/** One trench sweep: its cache key, arrays, the build it was last used in and its slot in the merged buffers. */
export interface EarthSweep {
  key: number;
  arrays: SweepArrays;
  frame: number;
  off: number;
  cap: number;
  fresh: boolean;
}

/** Counters FieldWorks reports (tests, profile): full re-layouts and partial patches. */
export interface EarthStats {
  earthFlushes: number;
  earthPatches: number;
}

/** Colour floats per position float (RGBA per vertex vs xyz). */
const COL = 4 / 3;

const EMPTY_SWEEP: SweepArrays = { pos: new Float32Array(0), nor: new Float32Array(0), col: new Float32Array(0) };

/**
 * The merged trench earthworks of FieldWorks (split out of fieldWorks.ts): every trench sweep has
 * a slot (its size plus headroom) in one set of buffers. A sweep that changed is written into its
 * own slot (the rest of the slot zeroed into degenerate triangles) and only that range is
 * uploaded; a gone sweep's slot is zeroed. The buffers are laid out again only when a sweep
 * outgrows its slot or a new one appears.
 */
export class EarthSweeps {
  private readonly sweeps = new Map<number, EarthSweep>();
  private pos = new Float32Array(0);
  private nor = new Float32Array(0);
  private col = new Float32Array(0);
  private patches = 0;

  constructor(private readonly mesh: THREE.Mesh, private readonly stats: EarthStats) {}

  /** The sweep stored under `id` (created empty if new). */
  slot(id: number): EarthSweep {
    let c = this.sweeps.get(id);
    if (!c) {
      c = { key: NaN, arrays: EMPTY_SWEEP, frame: 0, off: -1, cap: 0, fresh: false };
      this.sweeps.set(id, c);
    }
    return c;
  }

  /** An unchanged sweep keeps its cached arrays (and its place) in build `frame`. */
  keep(id: number, frame: number): void {
    const c = this.sweeps.get(id);
    if (c) c.frame = frame;
  }

  /** End of build `frame`: drop sweeps not used in it, write the fresh ones, upload the changed ranges. */
  flush(frame: number): void {
    let relayout = false;
    for (const [id, c] of this.sweeps) {
      if (c.frame === frame) {
        if (c.fresh && (c.off < 0 || c.arrays.pos.length > c.cap)) relayout = true;
        continue;
      }
      if (c.off >= 0) this.zeroSlot(c.off, c.cap);
      this.sweeps.delete(id);
    }
    if (relayout) {
      this.layout();
      return;
    }
    for (const c of this.sweeps.values()) {
      if (!c.fresh) continue;
      c.fresh = false;
      this.writeSlot(c);
    }
    if (this.patches > 0) {
      this.patches = 0;
      this.stats.earthPatches++;
      for (const n of ['position', 'normal', 'color']) this.mesh.geometry.getAttribute(n).needsUpdate = true;
    }
  }

  private layout(): void {
    this.stats.earthFlushes++;
    let n = 0;
    for (const c of this.sweeps.values()) {
      // Headroom for growth: half its size again, whole triangles (9 floats).
      c.cap = Math.ceil((c.arrays.pos.length * 1.5) / 9) * 9 + 9;
      c.off = n;
      n += c.cap;
    }
    this.pos = new Float32Array(n);
    this.nor = new Float32Array(n);
    this.col = new Float32Array(n * COL);
    for (const c of this.sweeps.values()) {
      c.fresh = false;
      this.writeSlot(c);
    }
    this.patches = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    g.computeBoundingSphere();
    this.mesh.geometry.dispose();
    g.name = 'fieldWorks:earth';
    this.mesh.geometry = g;
  }

  private writeSlot(c: EarthSweep): void {
    const a = c.arrays;
    this.pos.set(a.pos, c.off);
    this.nor.set(a.nor, c.off);
    this.col.set(a.col, c.off * COL);
    if (c.cap > a.pos.length) {
      this.pos.fill(0, c.off + a.pos.length, c.off + c.cap);
      this.nor.fill(0, c.off + a.pos.length, c.off + c.cap);
      this.col.fill(0, (c.off + a.pos.length) * COL, (c.off + c.cap) * COL);
    }
    this.patchRange(c.off, c.cap);
  }

  private zeroSlot(off: number, cap: number): void {
    this.pos.fill(0, off, off + cap);
    this.patchRange(off, cap);
  }

  private patchRange(off: number, count: number): void {
    this.patches++;
    for (const n of ['position', 'normal', 'color']) {
      const at = this.mesh.geometry.getAttribute(n) as THREE.BufferAttribute | undefined;
      const k = n === 'color' ? COL : 1;
      at?.addUpdateRange(off * k, count * k);
    }
  }
}
