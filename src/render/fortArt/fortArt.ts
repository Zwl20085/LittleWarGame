import * as THREE from 'three';
import { BROWSER_DEPS, type LoaderDeps } from '../units/assetLoader';
import { InstanceLayer } from '../units/instanceLayer';
import type { Slot } from '../units/slotRegion';
import { newLodView, pickLod, ppmAt, setLodView, type LodView } from '../units/lod';
import { FORT_ASSET_DIR, fortMeshNames, parseFortAsset, parseFortIndex, type FortAsset, type FortKind } from './manifest';
import { FORT_ATTRS, FORT_VIEW, fortMaterials, fortSnowCover, type FortMaps } from './fortMaterial';
import type { FortState } from './stages';

/**
 * Authored fortifications and economy structures (5.0 trains and fortifications). Per kind: one
 * InstanceLayer per level for finished structures, one double-sided layer for structures being
 * built (the most detailed level, clipped at the build height), one per ruin level. Assets load
 * in the background and each on its own; a kind with no loaded asset keeps its 4.x drawing
 * (structures.ts asks `has(kind)`). Instances are refilled only when StructureViews rebuilds.
 */

interface KindArt {
  readonly def: FortKind;
  readonly lodPpm: readonly number[];
  readonly lods: InstanceLayer[];
  readonly site: InstanceLayer;
  readonly ruins: InstanceLayer[];
}

/** The camera moved enough to re-pick levels: 3 % of the distance, or a 4 % zoom change. */
const MOVE_FRACTION = 0.03;

export class FortArt {
  readonly group = new THREE.Group();
  /** Every asset has finished loading (loaded or failed). */
  loaded = false;
  readonly errors: string[] = [];
  private readonly kinds = new Map<string, KindArt>();
  private readonly view: LodView = newLodView();
  private viewSet = false;
  private readonly last = { x: NaN, y: NaN, z: NaN, k: NaN };
  private readonly layerList: InstanceLayer[] = [];
  private readonly touched = new Set<InstanceLayer>();

  constructor() {
    this.group.name = 'fortArt';
    if (typeof location !== 'undefined') FORT_VIEW.snow.value = fortSnowCover(location.search);
  }

  async load(deps: LoaderDeps = BROWSER_DEPS, base = FORT_ASSET_DIR): Promise<void> {
    try {
      const r = await deps.fetch(`${base}manifest.json`);
      if (!r.ok) throw new Error(`${base}manifest.json: HTTP ${r.status}`);
      const ids = parseFortIndex(await r.json());
      await Promise.all(ids.map((id) => this.loadOne(id, deps, base)));
    } catch (err: unknown) {
      this.errors.push(err instanceof Error ? err.message : String(err));
    }
    this.loaded = true;
  }

  private async loadOne(id: string, deps: LoaderDeps, base: string): Promise<void> {
    const loaded: { dispose(): void }[] = [];
    try {
      const r = await deps.fetch(`${base}${id}.json`);
      if (!r.ok) throw new Error(`${base}${id}.json: HTTP ${r.status}`);
      const a = parseFortAsset(await r.json());
      const names = fortMeshNames(a);
      const [geos, albedo, normal, orm] = await Promise.all([
        deps.meshes(base + a.glb, names), deps.texture(base + a.albedo, true, false), deps.texture(base + a.normal, false, false), deps.texture(base + a.orm, false, false),
      ]);
      loaded.push(...geos, albedo, normal, orm);
      const byName = new Map<string, THREE.BufferGeometry>();
      names.forEach((n, i) => byName.set(n, rigFortGeometry(geos[i])));
      this.build(a, byName, { albedo, normal, orm });
    } catch (err: unknown) {
      for (const d of loaded) d.dispose();
      this.errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private build(a: FortAsset, geos: Map<string, THREE.BufferGeometry>, maps: FortMaps): void {
    const done = fortMaterials(a.id, maps, false);
    const site = fortMaterials(a.id, maps, true);
    for (const [kind, def] of Object.entries(a.kinds)) {
      const lods = def.lods.map((n, i) => new InstanceLayer(this.group, geos.get(n)!, done.color, done.depth, FORT_ATTRS, 8, true, { name: `fortArt:${kind}:lod${i}` }));
      // The site layer needs its own geometry: instance attributes live on the geometry.
      const siteLayer = new InstanceLayer(this.group, geos.get(def.lods[0])!.clone(), site.color, site.depth, FORT_ATTRS, 4, true, { name: `fortArt:${kind}:site` });
      // A ruin sharing a level's mesh gets its own copy (instance attributes live on the geometry).
      const ruins = def.ruin.map((n, i) => new InstanceLayer(this.group, def.lods.includes(n) ? geos.get(n)!.clone() : geos.get(n)!, done.color, done.depth, FORT_ATTRS, 4, true, { name: `fortArt:${kind}:ruin${i}` }));
      for (const l of [...lods, siteLayer, ...ruins]) l.end();
      this.kinds.set(kind, { def, lodPpm: a.lodPpm, lods, site: siteLayer, ruins });
      this.layerList.length = 0;
    }
  }

  has(kind: string): boolean {
    return this.kinds.has(kind);
  }

  kindDef(kind: string): FortKind | undefined {
    return this.kinds.get(kind)?.def;
  }

  /**
   * Camera for the per-structure level; true when it moved enough that levels should be
   * re-picked (StructureViews then rebuilds).
   */
  setView(camera: THREE.Camera, ppmCentre: number, targetDist: number): boolean {
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    setLodView(this.view, camera.position.x, camera.position.y, camera.position.z, ppmCentre, targetDist, persp);
    FORT_VIEW.ppm.value = ppmCentre;
    this.viewSet = true;
    const l = this.last;
    const v = this.view;
    const moved = !(Math.hypot(v.x - l.x, v.y - l.y, v.z - l.z) < v.dist * MOVE_FRACTION && Math.abs(v.k - l.k) < l.k * 0.04);
    if (moved) {
      l.x = v.x;
      l.y = v.y;
      l.z = v.z;
      l.k = v.k;
    }
    return moved;
  }

  /** Level for a structure of `kind` at (x, y, z), with hysteresis against `prev`. */
  level(kind: string, x: number, y: number, z: number, prev: number): number {
    const k = this.kinds.get(kind);
    if (!k) return 0;
    if (!this.viewSet) return 0;
    return pickLod(ppmAt(this.view, x, y, z), k.lodPpm, prev);
  }

  begin(): void {
    for (const l of this.allLayers()) l.begin();
  }

  /** Every instance layer, listed once (no per-frame array building). */
  private allLayers(): readonly InstanceLayer[] {
    if (this.layerList.length === 0) for (const k of this.kinds.values()) this.layerList.push(...k.lods, k.site, ...k.ruins);
    return this.layerList;
  }

  /** The layer a structure in `state` at `level` is drawn in (null: kind not loaded). */
  layerFor(kind: string, state: FortState, level: number): InstanceLayer | null {
    const k = this.kinds.get(kind);
    if (!k) return null;
    return state.mode === 'site' ? k.site : state.mode === 'ruin' ? k.ruins[Math.min(k.ruins.length - 1, Math.max(0, level - 1))] : k.lods[Math.min(k.lods.length - 1, level)];
  }

  /**
   * Kept instances (5.0 stage 5): a structure holds one slot in its layer across frames. Changes
   * of one frame are made between beginEdits() and endEdits(); only the layers touched upload,
   * and only the slots written (InstanceLayer keep / rewrite / release).
   */
  beginEdits(): void {
    this.touched.clear();
  }

  private touch(l: InstanceLayer): void {
    if (this.touched.has(l)) return;
    this.touched.add(l);
    l.begin();
  }

  /** Write a structure into `layer`: in place when `slot` is already there, else into a new kept slot (the old one released). */
  place(layer: InstanceLayer, slot: Slot | null, from: InstanceLayer | null, m: Float32Array, state: FortState, seed: number, tint: THREE.Color): Slot {
    if (slot && from === layer && slot.index >= 0) {
      this.write(layer, slot.index, m, state, seed, tint);
      layer.rewrite(slot.index);
      this.touch(layer);
      return slot;
    }
    if (slot && from) this.release(from, slot);
    this.touch(layer);
    const i = layer.add();
    this.write(layer, i, m, state, seed, tint);
    return layer.keep(i);
  }

  release(layer: InstanceLayer, slot: Slot): void {
    this.touch(layer);
    layer.release(slot);
  }

  endEdits(): void {
    for (const l of this.touched) l.end();
    this.touched.clear();
  }

  private write(layer: InstanceLayer, i: number, m: Float32Array, state: FortState, seed: number, tint: THREE.Color): void {
    layer.matrices.set(m, i * 16);
    const s = layer.arrays[0];
    s[i * 4] = state.clip;
    s[i * 4 + 1] = state.mode === 'site' ? 0 : 1;
    s[i * 4 + 2] = state.damage;
    s[i * 4 + 3] = seed;
    const t = layer.arrays[1];
    t[i * 3] = tint.r;
    t[i * 3 + 1] = tint.g;
    t[i * 3 + 2] = tint.b;
  }

  /** Bytes the layers would upload now (pending update ranges, every attribute); clears them (tests, profile). */
  takeUploadBytes(): number {
    let b = 0;
    for (const l of this.allLayers()) {
      const attrs = [l.mesh.instanceMatrix, ...Object.values(l.geometry.attributes).filter((a) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute)] as THREE.BufferAttribute[];
      for (const at of attrs) {
        for (const r of at.updateRanges) b += r.count * 4;
        at.clearUpdateRanges();
      }
    }
    return b;
  }

  /** As push(), from a matrix kept as 16 floats (a structure re-laid from its cache). */
  pushArray(kind: string, m: Float32Array, state: FortState, level: number, seed: number, tint: THREE.Color): void {
    const k = this.kinds.get(kind);
    if (!k) return;
    const layer = state.mode === 'site' ? k.site : state.mode === 'ruin' ? k.ruins[Math.min(k.ruins.length - 1, Math.max(0, level - 1))] : k.lods[Math.min(k.lods.length - 1, level)];
    const i = layer.add();
    layer.matrices.set(m, i * 16);
    const s = layer.arrays[0];
    s[i * 4] = state.clip;
    s[i * 4 + 1] = state.mode === 'site' ? 0 : 1;
    s[i * 4 + 2] = state.damage;
    s[i * 4 + 3] = seed;
    const t = layer.arrays[1];
    t[i * 3] = tint.r;
    t[i * 3 + 1] = tint.g;
    t[i * 3 + 2] = tint.b;
  }

  /** One structure: `m` its world matrix, `state` from stages.ts, `tint` faction colour (linear). */
  push(kind: string, m: THREE.Matrix4, state: FortState, level: number, seed: number, tint: THREE.Color): void {
    const k = this.kinds.get(kind);
    if (!k) return;
    const layer = state.mode === 'site' ? k.site : state.mode === 'ruin' ? k.ruins[Math.min(k.ruins.length - 1, Math.max(0, level - 1))] : k.lods[Math.min(k.lods.length - 1, level)];
    const i = layer.add();
    m.toArray(layer.matrices, i * 16);
    const s = layer.arrays[0];
    s[i * 4] = state.clip;
    s[i * 4 + 1] = state.mode === 'site' ? 0 : 1;
    s[i * 4 + 2] = state.damage;
    s[i * 4 + 3] = seed;
    const t = layer.arrays[1];
    t[i * 3] = tint.r;
    t[i * 3 + 1] = tint.g;
    t[i * 3 + 2] = tint.b;
  }

  end(): void {
    for (const l of this.allLayers()) l.end();
  }

  dispose(): void {
    for (const k of this.kinds.values()) for (const l of [...k.lods, k.site, ...k.ruins]) l.dispose();
    this.group.removeFromParent();
  }
}

/**
 * GLB custom attributes of a structure (_part, _tint) → the shader's aPart, aTint. Structures
 * have no running gear: the axle attributes (_ax, _ay, _rad) the train kit writes are not needed
 * (stage 3 assets omit them; older ones are stripped here).
 */
export function rigFortGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const take = (name: string): Float32Array => {
    const a = g.getAttribute(name);
    if (!a) throw new Error(`mesh lacks attribute ${name}`);
    const out = new Float32Array(a.count);
    for (let i = 0; i < a.count; i++) out[i] = a.getX(i);
    return out;
  };
  const part = take('_part');
  const tint = take('_tint');
  for (const n of ['_part', '_ax', '_ay', '_rad', '_tint', '_upg']) if (g.getAttribute(n)) g.deleteAttribute(n);
  g.setAttribute('aPart', new THREE.BufferAttribute(part, 1));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  g.computeBoundingSphere();
  return g;
}
