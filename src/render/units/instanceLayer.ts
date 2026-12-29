import * as THREE from 'three';
import { markRange, sentWhole } from '../gl/uploadRange';
import { IntList } from './intList';
import { SlotRegion, type Slot } from './slotRegion';

/**
 * Colour-pass material of a shadow-only proxy (a coarser level casting the shadow of a detailed
 * one): every vertex is placed outside the clip volume, so the main pass rasterises nothing and
 * writes nothing; the shadow pass draws the proxy with its own depth material. The proxy stays on
 * the default layer: three r169's shadow pass tests object layers against the MAIN camera
 * (WebGLShadowMap.renderObject), so a layer seen only by the shadow camera cast nothing
 * (stage 5 fix).
 */
let shadowOnlyMaterial: THREE.ShaderMaterial | null = null;
function proxyMaterial(): THREE.ShaderMaterial {
  shadowOnlyMaterial ??= new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    colorWrite: false, depthWrite: false, depthTest: false,
  });
  return shadowOnlyMaterial;
}

/**
 * Geometries owned by a live InstanceLayer. A layer stores its per-instance attributes ON its
 * geometry (setAttribute), so a second layer on the same geometry silently replaced the first's
 * attributes: the first then uploaded past the new buffers and drew with the other layer's data.
 * Construction throws instead; dispose() releases the geometry.
 */
const OWNED = new WeakSet<THREE.BufferGeometry>();

/** Construction options of an InstanceLayer. */
export interface InstanceLayerOptions {
  /** Upload the instance matrix (default true; false when the shader builds the transform). */
  readonly matrix?: boolean;
  /** Mesh name (kept across growth), so upload probes can attribute the layer (stage 12). */
  readonly name?: string;
  /**
   * Re-appended instances are uploaded only where the owner marks them changed (rewrite(i)), plus
   * any slot past the last upload (stage 12: the contact blobs re-uploaded 128 KB a frame for
   * squads that had not moved). The owner must call rewrite(i) for every appended slot whose data
   * differs from what it held at the last end(); frames that keep or free slots upload as before.
   */
  readonly tailDiff?: boolean;
}

/** Instances copied out of a layer, to be appended again unchanged (a static squad). */
export interface InstanceBlock {
  readonly n: number;
  readonly matrices: Float32Array;
  readonly arrays: readonly Float32Array[];
}

/** A per-instance float attribute of an InstanceLayer (name as used in the shader, floats per instance). */
export interface InstanceAttr {
  readonly name: string;
  readonly size: number;
}

/**
 * Growths per layer name since load (units stage 12): layers are sized for a battle's peak, so a
 * growth in play is worth knowing about. Read through `window.__unitGrowths` under `?perf`.
 */
export const LAYER_GROWTHS = new Map<string, number>();
if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf')) {
  Object.assign(globalThis, { __unitGrowths: (): Record<string, number> => Object.fromEntries(LAYER_GROWTHS) });
}

/** Settled holes closer than this (instances) upload as one run; past MAX_HOLE_RUNS runs, one range. */
const HOLE_GAP = 8;
const MAX_HOLE_RUNS = 48;

/**
 * A growable InstancedMesh refilled every frame (begin → add… → end) with any number of extra
 * per-instance float attributes. Shadows use the layer's depth material, so vertex animation
 * (articulation, VAT) is cast as drawn. Only the written range is uploaded; an empty layer is
 * hidden (no program switch in either pass).
 *
 * Stage 6: instances can be kept across frames (keep / release, see slotRegion.ts): they occupy
 * [0, persistent) and are not re-appended; begin() starts the transient run after them. three
 * r169 uploads one bufferSubData per merged update range (WebGLAttributes.updateBuffer), so a
 * frame uploads [lowest rewritten persistent slot or the transient start, count): nothing when
 * every instance is kept and none changed.
 */
export class InstanceLayer {
  mesh: THREE.InstancedMesh;
  /** Per-instance attribute arrays by name (valid until the next add(): growing replaces them). */
  readonly data = new Map<string, Float32Array>();
  /** The same arrays in the order of the layer's attributes (no map lookup per instance). */
  arrays: Float32Array[] = [];
  /** The instance matrix array (same validity as `data`). */
  matrices: Float32Array;
  private n = 0;
  private cap: number;
  /** First slot written since the last upload (only [dirtyFrom, n) is uploaded). */
  private dirtyFrom = 0;
  private hide = false;
  private castShadow: boolean;
  /** Shadow-only proxy: casts with its depth material, draws nothing in the colour pass. */
  private shadowOnly = false;
  private readonly region = new SlotRegion();
  /** Where this frame's transient run began (everything from here was written this frame). */
  private transientStart = 0;
  /**
   * Slots rewritten in place since the last end(), per attribute (index attrs.length: the
   * instance matrix); lo > hi: none.
   */
  private readonly rewriteLo: number[];
  private readonly rewriteHi: number[];
  /**
   * Slots settle() rewrote below the upload start this end(), as merged [start, end) instance
   * runs (stage 12): a few frees among thousands of kept instances upload a few slots, not
   * everything above the lowest hole (the contact blobs uploaded 1.5 MB on snapshot frames).
   */
  private readonly settled = new IntList();
  /** tailDiff: re-appended slots marked changed since the last end() (see changedAt). */
  private readonly changed = new IntList();
  private readonly holeRuns = new IntList();
  /** False: the shader composes the transform itself (soldiers, stage 11); the matrix is never uploaded. */
  private readonly uploadMatrix: boolean;
  private readonly name: string;
  private readonly tailDiff: boolean;
  /** Instances drawn at the last end() (tailDiff: slots past it are new to the GPU). */
  private uploadedN = 0;

  constructor(
    private readonly parent: THREE.Object3D,
    readonly geometry: THREE.BufferGeometry,
    readonly material: THREE.Material,
    private readonly depthMaterial: THREE.Material | null,
    private readonly attrs: readonly InstanceAttr[],
    cap = 64,
    shadow = true,
    options: InstanceLayerOptions = {},
  ) {
    this.uploadMatrix = options.matrix ?? true;
    this.name = options.name ?? '';
    this.tailDiff = options.tailDiff ?? false;
    this.rewriteLo = new Array<number>(attrs.length + 1).fill(Infinity);
    this.rewriteHi = new Array<number>(attrs.length + 1).fill(-1);
    if (OWNED.has(geometry)) {
      throw new Error(`InstanceLayer: geometry "${geometry.name || geometry.uuid}" already belongs to another live InstanceLayer (its per-instance attributes live on the geometry); give each layer its own geometry (geometry.clone()) or dispose the other layer first`);
    }
    OWNED.add(geometry);
    this.cap = cap;
    this.castShadow = shadow;
    this.mesh = this.make(cap, null);
    this.matrices = this.mesh.instanceMatrix.array as Float32Array;
    parent.add(this.mesh);
  }

  private make(cap: number, old: THREE.InstancedMesh | null): THREE.InstancedMesh {
    const im = new THREE.InstancedMesh(this.geometry, this.shadowOnly ? proxyMaterial() : this.material, cap);
    sentWhole(im.instanceMatrix).setUsage(THREE.DynamicDrawUsage);
    if (old) (im.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    for (const a of this.attrs) {
      const arr = new Float32Array(cap * a.size);
      const prev = this.data.get(a.name);
      if (prev) arr.set(prev);
      const attr = sentWhole(new THREE.InstancedBufferAttribute(arr, a.size));
      attr.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(a.name, attr);
      this.data.set(a.name, arr);
    }
    this.arrays = this.attrs.map((a) => this.data.get(a.name)!);
    if (this.depthMaterial) im.customDepthMaterial = this.depthMaterial;
    im.castShadow = this.castShadow;
    im.receiveShadow = !this.shadowOnly;
    im.frustumCulled = false;
    im.matrixAutoUpdate = false;
    im.name = this.name;
    im.count = 0;
    im.visible = old?.visible ?? true;
    return im;
  }

  private grow(): void {
    // Stage 12: growth re-creates every buffer (a full upload): counted per layer name for `?perf`.
    LAYER_GROWTHS.set(this.name, (LAYER_GROWTHS.get(this.name) ?? 0) + 1);
    const cap = this.cap * 2;
    const im = this.make(cap, this.mesh);
    this.parent.remove(this.mesh);
    this.mesh.dispose();
    this.parent.add(im);
    this.mesh = im;
    this.matrices = im.instanceMatrix.array as Float32Array;
    this.cap = cap;
  }

  /**
   * A one-instance, zero-scale stand-in with this layer's geometry, colour and depth materials
   * (stage 8 warm-up, see warmUp.ts): drawn once it compiles the layer's programs (casting when
   * the layer has a depth material, whatever its current shadow switch) and uploads its textures,
   * and shows nothing. The layer itself is not touched.
   */
  warmMesh(): THREE.InstancedMesh {
    const im = new THREE.InstancedMesh(this.geometry, this.mesh.material, 1);
    im.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0));
    if (this.depthMaterial) im.customDepthMaterial = this.depthMaterial;
    im.castShadow = this.depthMaterial !== null;
    im.receiveShadow = this.mesh.receiveShadow;
    im.frustumCulled = false;
    im.matrixAutoUpdate = false;
    im.name = 'unitWarm';
    return im;
  }

  /** Make this layer a shadow caster only (a cheaper stand-in for a detailed level). */
  castOnlyShadows(): this {
    this.shadowOnly = true;
    this.mesh.material = proxyMaterial();
    this.mesh.receiveShadow = false;
    return this;
  }

  /** Copy instance i of `src` (same attribute layout) into a new instance of this layer. */
  copyFrom(src: InstanceLayer, i: number): void {
    const j = this.add();
    const sm = src.matrices;
    const dm = this.matrices;
    for (let e = 0; e < 16; e++) dm[j * 16 + e] = sm[i * 16 + e];
    for (let a = 0; a < this.attrs.length; a++) {
      const n = this.attrs[a].size;
      const s = src.arrays[a];
      const d = this.arrays[a];
      for (let e = 0; e < n; e++) d[j * n + e] = s[i * n + e];
    }
  }

  get count(): number {
    return this.n;
  }

  /** Copies of instances [start, start + n): matrices and every attribute (see addBlock). */
  snapshot(start: number, n: number): InstanceBlock {
    return {
      n,
      matrices: this.matrices.slice(start * 16, (start + n) * 16),
      arrays: this.attrs.map((a, i) => this.arrays[i].slice(start * a.size, (start + n) * a.size)),
    };
  }

  /** Append a block of instances taken by snapshot() (same attribute layout): one copy per array. */
  addBlock(b: InstanceBlock): void {
    while (this.n + b.n > this.cap) this.grow();
    const at = this.n;
    this.matrices.set(b.matrices, at * 16);
    for (let i = 0; i < this.attrs.length; i++) this.arrays[i].set(b.arrays[i], at * this.attrs[i].size);
    this.n += b.n;
  }

  set shadow(on: boolean) {
    this.castShadow = on;
    this.mesh.castShadow = on;
  }

  /** Hidden regardless of content (e.g. corpses at the overview). */
  set hidden(on: boolean) {
    this.hide = on;
    this.mesh.visible = !on && this.n > 0;
  }

  /**
   * Persistent use: begin() / add() only on change, end() uploads just the slots written since
   * the last end() (appending one corpse uploads one corpse).
   */
  persistent(): this {
    return this;
  }

  begin(): void {
    this.n = this.region.persistent;
    this.transientStart = this.n;
    if (!this.tailDiff) this.dirtyFrom = Math.min(this.dirtyFrom, this.n);
  }

  /** Instances the GPU held after the last end() (tailDiff owners compare against [0, this)). */
  get uploaded(): number {
    return this.uploadedN;
  }

  /**
   * Instance i (kept, or of a persistent layer) was rewritten in place: the next end() uploads it.
   * Rewrites of one frame are uploaded as one range [lowest, highest] per attribute, next to the
   * appended / settled range (three r169 merges overlapping update ranges).
   */
  rewrite(i: number): void {
    for (let a = 0; a <= this.attrs.length; a++) this.rewriteAttr(i, a);
  }

  /**
   * tailDiff: re-appended instance i differs from what it held at the last end(): uploaded as part
   * of a run of changed slots (not one span from the lowest to the highest change).
   */
  changedAt(i: number): void {
    this.changed.push(i);
  }

  /**
   * Only attribute `a` (index in the layer's attributes; attrs.length: the matrix) of instance i
   * was rewritten in place: the next end() uploads that attribute's rewritten span alone (one
   * range per attribute per frame, whatever the number of instances; stage 11).
   */
  rewriteAttr(i: number, a: number): void {
    if (i < this.rewriteLo[a]) this.rewriteLo[a] = i;
    if (i > this.rewriteHi[a]) this.rewriteHi[a] = i;
  }

  /** Keep instance i (added this frame) in its slot from now on: not re-appended, not re-uploaded. */
  keep(i: number): Slot {
    return this.region.keep(i);
  }

  /** Free a kept instance (it is gone from this frame's draw on). */
  release(s: Slot): void {
    this.region.release(s);
  }

  /** Kept instances (persistent slots). */
  get kept(): number {
    return this.region.persistent;
  }

  /** Only ever passed to region.settle() (end() empties `settled` just before). */
  private copyInstance = (dst: number, src: number): void => {
    this.settled.push(dst);
    const m = this.matrices;
    for (let e = 0; e < 16; e++) m[dst * 16 + e] = m[src * 16 + e];
    for (let a = 0; a < this.attrs.length; a++) {
      const k = this.attrs[a].size;
      const d = this.arrays[a];
      for (let e = 0; e < k; e++) d[dst * k + e] = d[src * k + e];
    }
  };

  /** Reserve the next instance and return its index (write matrices[i*16..] and data[i*size..]). */
  add(): number {
    if (this.n >= this.cap) this.grow();
    return this.n++;
  }

  end(): void {
    // tailDiff: the re-appended run uploads only its rewritten slots (marked by the owner) and the
    // slots past the last upload; otherwise the whole run from the transient start.
    const tailFrom = this.tailDiff ? this.uploadedN : this.transientStart;
    let from = Math.min(this.dirtyFrom, tailFrom >= this.n ? Infinity : tailFrom);
    this.holeRuns.clear();
    if (this.region.pending) {
      // A free scratch slot for swaps.
      if (this.n >= this.cap) this.grow();
      this.settled.clear();
      const r = this.region.settle(this.n, this.copyInstance, this.n);
      this.n = r.count;
      from = Math.min(from, this.transientStart);
      if (r.dirtyFrom < from) from = this.holesBelow(from);
    }
    // tailDiff: the re-appended slots the owner marked changed, as runs.
    if (this.changed.n > 0) {
      from = this.runsBelow(this.changed, from);
      this.changed.clear();
    }
    this.transientStart = this.n;
    this.uploadedN = this.n;
    this.mesh.count = this.n;
    this.mesh.visible = !this.hide && this.n > 0;
    this.dirtyFrom = Infinity;
    // Ranges per attribute: [from, n) appended / settled; the settled holes below it; [lo, hi]
    // rewritten in place (three merges touching ranges). An attribute with none is not uploaded.
    const tail = from < this.n;
    const k = this.attrs.length;
    if (this.uploadMatrix) this.upload(this.mesh.instanceMatrix, 16, k, tail, from);
    else { this.rewriteLo[k] = Infinity; this.rewriteHi[k] = -1; }
    for (let a = 0; a < k; a++) {
      this.upload(this.geometry.getAttribute(this.attrs[a].name) as THREE.InstancedBufferAttribute, this.attrs[a].size, a, tail, from);
    }
  }

  /**
   * Merge the slots settle() rewrote below `from` into runs (holeRuns). Past MAX_HOLE_RUNS runs
   * the lowest slot becomes the upload start instead (one long range beats many tiny ones).
   * Returns the upload start.
   */
  private holesBelow(from: number): number {
    return this.runsBelow(this.settled, from);
  }

  /**
   * Append the slots of `list` below `from` to holeRuns as merged runs (sorted in place: no array
   * per call). Past MAX_HOLE_RUNS runs in all, they are dropped and the lowest slot becomes the
   * upload start instead. Returns the upload start.
   */
  private runsBelow(list: IntList, from: number): number {
    // Appended slots arrive in order (no sort); settle's do not.
    list.sortAscending();
    const d = list.a;
    const runs = this.holeRuns;
    const first = runs.n;
    for (let k = 0; k < list.n; k++) {
      const i = d[k];
      if (i >= from || i >= this.n) break;
      const last = runs.n - 1;
      if (last > first && i <= runs.a[last] + HOLE_GAP) runs.a[last] = Math.max(runs.a[last], i + 1);
      else { runs.push(i); runs.push(i + 1); }
    }
    if (runs.n / 2 <= MAX_HOLE_RUNS) return from;
    let lo = from;
    for (let r = 0; r < runs.n; r += 2) lo = Math.min(lo, runs.a[r]);
    runs.clear();
    return lo;
  }

  /** Mark one attribute's changes of this end() for upload (see end()). */
  private upload(attr: THREE.BufferAttribute, size: number, a: number, tail: boolean, from: number): void {
    let lo = this.rewriteLo[a];
    let hi = Math.min(this.rewriteHi[a] + 1, this.n);
    this.rewriteLo[a] = Infinity;
    this.rewriteHi[a] = -1;
    let start = from;
    if (lo >= hi) { lo = 0; hi = 0; }
    if (tail && hi > lo && hi >= from) { start = Math.min(from, lo); lo = 0; hi = 0; }
    const runs = this.holeRuns;
    if (!tail && hi <= lo && runs.n === 0) return;
    // Added to the ranges not sent yet (a hidden layer, or several end()s before one picture).
    if (tail) markRange(attr, start * size, (this.n - start) * size);
    for (let r = 0; r < runs.n; r += 2) markRange(attr, runs.a[r] * size, (runs.a[r + 1] - runs.a[r]) * size);
    if (hi > lo) markRange(attr, lo * size, (hi - lo) * size);
  }

  dispose(): void {
    this.parent.remove(this.mesh);
    this.mesh.dispose();
    OWNED.delete(this.geometry);
  }
}
