import * as THREE from 'three';
import { InstanceLayer, type InstanceBlock } from '../units/instanceLayer';
import type { LodView } from '../units/lod';
import { billboardDepthMaterial, billboardGeometry, billboardMaterial, bindCells, cellLevels, type BillboardSet, type CellLevels } from './billboards';
import { treeHit } from './damage';
import type { ImpostorAtlas } from './impostor';
import { CULL_PAD, CellGrid, INTERIOR_SCALE, SPAN_MARGIN, bandOf, winterBand0, VEG_LOD, cellPpm, cellPpmFar, forceSpanInto, levelSpanInto, type LodGroup } from './lod';
import { packSeat, unpackSeat } from './snowSeat';
import type { Plant } from './placement';
import { TREE_ATTRS, type VegUniforms } from './vegMaterial';

/**
 * Every drawn plant of one kind of vegetation (5.0 vegetation, stage 1). Plants are stored per
 * species, sorted by map cell, as instance matrices plus `aTree` (tint, state, seed, 0): one
 * contiguous block per species and cell. On a real camera move (or after damage) the cells near
 * the camera get a level (lod.ts) and their blocks are appended to the species' level layers in
 * one copy each; cells further out stay with the impostors (trees) or are not drawn (bushes,
 * ferns). Nothing is done per frame while the view is still.
 */

export interface FieldSpecies {
  readonly id: string;
  readonly group: LodGroup;
  /** Mesh per level (0 full, 1 low); a group level beyond these is not drawn as a mesh. */
  readonly levels: readonly THREE.BufferGeometry[];
  /** Impostor species index (trees), or -1. */
  readonly impostor: number;
  /** Levels that cast shadows (level index < castBelow). */
  readonly castBelow: number;
}

export interface FieldMaterials {
  /** Colour material of a group's level layer (its fade uniforms are the material's own). */
  /** `species`: the tree's impostor index (level-1 trees get a per-species material, crownAtlas.ts). */
  /** `id`: the species id (per-species level-1 shrub gain, vegMaterial.ts SHRUB_GAIN). */
  meshFor(group: LodGroup, level: number, species?: number, id?: string): THREE.Material;
  readonly depth: THREE.Material;
  /** Opaque shadow of tree meshes (no cut-out cards). */
  readonly solidDepth: THREE.Material;
  readonly uniforms: VegUniforms;
  /** Thresholds per group as drawn on this tier (level 0 off: its threshold is out of reach). */
  readonly thresholds: Readonly<Record<LodGroup, readonly number[]>>;
}

/** Share of a cell's plants drawn at level 1 (bushes: as the 4.x hedges, half below the close band). */
const THIN: Readonly<Record<LodGroup, number>> = { tree: 1, bush: 0.5, fern: 1, debris: 1, rock: 1 };

interface SpeciesData {
  readonly spec: FieldSpecies;
  readonly matrices: Float32Array;
  readonly attrs: Float32Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  /** Start of each cell's block (length cells + 1). */
  readonly start: Int32Array;
  readonly blocks: (InstanceBlock | null)[];
  /** The first `thin` share of each block (an even thinning: plants are shuffled within a cell). */
  readonly thinned: (InstanceBlock | null)[];
  readonly layers: InstanceLayer[];
  /** Per level: first instance of each cell's block in that layer after the last rebuild, or -1. */
  readonly at: Int32Array[];
  /** First slot of this species in bbSlot, or -1. */
  readonly bbOffset: number;
}

/**
 * Side of a billboard tile (m). Each tile of impostors is its own mesh, so three culls it against the
 * camera and against the sun's shadow box: one mesh over the whole map ran every tree of the map
 * through the vertex shader twice a frame whatever was on screen.
 */
const BB_TILE = 640;
/** Slack (m) round a tile's trunks for its crowns (width, height). */
const BB_PAD = 24;

/** Stable sort of idx[0, n) by key[idx] descending (bottom-up merge through tmp; no allocation). */
function sortByNearDesc(idx: Int32Array, tmp: Int32Array, n: number, key: Float64Array): void {
  let src = idx, dst = tmp;
  for (let w = 1; w < n; w *= 2) {
    for (let lo = 0; lo < n; lo += 2 * w) {
      const mid = Math.min(lo + w, n), hi = Math.min(lo + 2 * w, n);
      let i = lo, j = mid, o = lo;
      while (i < mid && j < hi) dst[o++] = key[src[j]] > key[src[i]] ? src[j++] : src[i++];
      while (i < mid) dst[o++] = src[i++];
      while (j < hi) dst[o++] = src[j++];
    }
    const t = src; src = dst; dst = t;
  }
  if (src !== idx) for (let k = 0; k < n; k++) idx[k] = src[k];
}

function hash01(i: number, salt: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ salt;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class VegField {
  readonly group = new THREE.Group();
  readonly grid: CellGrid;
  private readonly data: SpeciesData[] = [];
  private readonly lo: Float32Array;
  private readonly hi: Float32Array;
  private readonly cells: Int32Array;
  /** Cells holding an interior tree (their coarsest level is reached sooner). */
  private readonly interior: Uint8Array;
  private readonly levels: CellLevels;
  /** Cells whose level texel was set by the last rebuild (reset by the next). */
  private readonly touched: Int32Array;
  private nTouched = 0;
  /** Rebuild scratch: visible cells, merge buffer, ppm at each cell's near point, level spans. */
  private readonly vis: Int32Array;
  private readonly visTmp: Int32Array;
  private readonly near: Float64Array;
  private readonly treeSpan: [number, number] = [0, 0];
  private readonly span: [number, number] = [0, 0];
  /** Impostors in all, and where each one (bbOffset + plant) sits: its tile and index in that tile. */
  private readonly bbCount: number;
  private bbTile: Uint16Array | null = null;
  private bbSlot: Int32Array | null = null;
  private readonly bbTiles: { readonly mesh: THREE.Mesh; readonly attr: THREE.InstancedBufferAttribute }[] = [];
  private bbColor: THREE.Material | null = null;
  private bbDepth: THREE.Material | null = null;
  /** The billboard materials are this field's own (no caller set): disposed with it. */
  private ownsBb = true;
  private readonly box = new THREE.Box3();
  private readonly minPpm: number;
  /** Instances drawn per level after the last rebuild (stats). */
  readonly drawn = [0, 0, 0];
  /** Level-0 switch band of this season (lod.ts winterBand0). */
  private readonly band0: number;

  /**
   * `seat`: winter only, the snow level (snowSeat.ts) under a plant at (x, z), folded into its
   * level-scale channel; null leaves the channel as it was (every other season).
   */
  constructor(plants: readonly Plant[], species: readonly FieldSpecies[], heightAt: (x: number, z: number) => number, width: number, depth: number, private readonly mats: FieldMaterials, private readonly seat: ((x: number, z: number) => number) | null = null) {
    this.grid = new CellGrid(width, depth, VEG_LOD.cell);
    this.band0 = winterBand0(mats.uniforms.uSeason.value);
    const n = this.grid.count;
    this.lo = new Float32Array(n).fill(Infinity);
    this.hi = new Float32Array(n).fill(-Infinity);
    this.interior = new Uint8Array(n);
    this.levels = cellLevels(this.grid.nx, this.grid.nz, VEG_LOD.cell);
    let bbCount = 0;
    species.forEach((spec, k) => {
      const mine = plants.filter((p) => p.sp === spec.id);
      const d = this.build(spec, mine, heightAt, spec.impostor >= 0 ? bbCount : -1, k);
      if (spec.impostor >= 0) bbCount += mine.length;
      this.data.push(d);
    });
    this.cells = Int32Array.from([...Array(n).keys()].filter((c) => this.lo[c] <= this.hi[c]));
    this.touched = new Int32Array(this.cells.length);
    this.vis = new Int32Array(this.cells.length);
    this.visTmp = new Int32Array(this.cells.length);
    this.near = new Float64Array(n);
    this.minPpm = Math.min(...species.map((s) => { const i = Math.min(s.levels.length, VEG_LOD[s.group].length) - 1; return VEG_LOD[s.group][i] * (1 - bandOf(i)); }));
    this.bbCount = bbCount;
  }

  private build(spec: FieldSpecies, plants: readonly Plant[], heightAt: (x: number, z: number) => number, bbOffset: number, k: number): SpeciesData {
    const g = this.grid;
    // Shuffled within a cell (stable hash order), so any prefix of a cell's block is an even thinning.
    const order = plants.map((p, i) => ({ p, c: g.cellOf(p.x, p.z), h: hash01(i, k * 7 + 3) })).sort((a, b) => a.c - b.c || a.h - b.h);
    const m = new Float32Array(order.length * 16);
    const a = new Float32Array(order.length * 4);
    const xs = new Float32Array(order.length);
    const zs = new Float32Array(order.length);
    const start = new Int32Array(g.count + 1);
    order.forEach(({ p, c }, i) => {
      const y = heightAt(p.x, p.z) - (spec.group === 'tree' ? 0.12 : 0.04);
      const s = p.scale;
      const sy = s * (0.92 + 0.16 * hash01(i, k * 7 + 1));
      const cs = Math.cos(p.rot), sn = Math.sin(p.rot);
      m.set([cs * s, 0, -sn * s, 0, 0, sy, 0, 0, sn * s, 0, cs * s, 0, p.x, y, p.z, 1], i * 16);
      a.set([p.tint, 0, hash01(i, k * 7 + 2), packSeat(p.interior ? INTERIOR_SCALE : 1, this.seat ? this.seat(p.x, p.z) : 0)], i * 4);
      if (p.interior) this.interior[c] = 1;
      xs[i] = p.x;
      zs[i] = p.z;
      start[c + 1]++;
      this.lo[c] = Math.min(this.lo[c], y);
      this.hi[c] = Math.max(this.hi[c], y);
    });
    for (let c = 0; c < g.count; c++) start[c + 1] += start[c];
    const blocks: (InstanceBlock | null)[] = new Array(g.count).fill(null);
    const thinned: (InstanceBlock | null)[] = new Array(g.count).fill(null);
    const share = THIN[spec.group];
    const view = (s0: number, s1: number): InstanceBlock => ({ n: s1 - s0, matrices: m.subarray(s0 * 16, s1 * 16), arrays: [a.subarray(s0 * 4, s1 * 4)] });
    for (let c = 0; c < g.count; c++) {
      const s0 = start[c], s1 = start[c + 1];
      if (s1 <= s0) continue;
      blocks[c] = view(s0, s1);
      thinned[c] = view(s0, s0 + Math.max(1, Math.ceil((s1 - s0) * share)));
    }
    const layers = spec.levels.map((geo, lv) => new InstanceLayer(this.group, geo, this.mats.meshFor(spec.group, lv, spec.impostor, spec.id), spec.group === 'tree' ? this.mats.solidDepth : this.mats.depth, TREE_ATTRS, 256, lv < spec.castBelow));
    const at = layers.map(() => new Int32Array(g.count).fill(-1));
    return { spec, matrices: m, attrs: a, x: xs, z: zs, start, blocks, thinned, layers, at, bbOffset };
  }

  /**
   * The overview impostors of the tree species (call once the atlas is baked). `set`: the caller's
   * materials, kept across this field's rebuilds (re-pointed at this field's cells; not disposed here).
   */
  attachBillboards(atlas: ImpostorAtlas, set?: BillboardSet): void {
    if (this.bbCount === 0) return;
    // Plants by tile, species after species (the order the single mesh had).
    const cols = Math.ceil((this.grid.nx * this.grid.cell) / BB_TILE);
    const lists = new Map<number, number[]>();
    this.bbTile = new Uint16Array(this.bbCount);
    this.bbSlot = new Int32Array(this.bbCount);
    this.data.forEach((d, k) => {
      if (d.bbOffset < 0) return;
      for (let i = 0; i < d.x.length; i++) {
        const c = d.bbOffset + i;
        const key = Math.max(0, Math.floor(d.z[i] / BB_TILE)) * cols + Math.max(0, Math.floor(d.x[i] / BB_TILE));
        let l = lists.get(key);
        if (!l) lists.set(key, (l = []));
        this.bbSlot![c] = l.length / 2;
        l.push(k, i);
      }
    });
    if (set) bindCells(set.cells, this.levels);
    this.ownsBb = !set;
    this.bbColor = set ? set.color : billboardMaterial(atlas, this.mats.uniforms, this.levels);
    this.bbDepth = set ? set.depth : billboardDepthMaterial(atlas, this.mats.uniforms, this.levels);
    const box = new THREE.Box3(), v = new THREE.Vector3();
    for (const l of lists.values()) {
      const n = l.length / 2;
      const pos = new Float32Array(n * 4), attr = new Float32Array(n * 4);
      box.makeEmpty();
      for (let s = 0; s < n; s++) {
        const d = this.data[l[s * 2]], i = l[s * 2 + 1], m = d.matrices;
        this.bbTile[d.bbOffset + i] = this.bbTiles.length;
        pos.set([m[i * 16 + 12], m[i * 16 + 13], m[i * 16 + 14], Math.atan2(-m[i * 16 + 2], m[i * 16])], s * 4);
        attr.set([Math.hypot(m[i * 16], m[i * 16 + 2]), d.spec.impostor + (unpackSeat(d.attrs[i * 4 + 3]).scale > 1 ? 32 : 0), d.attrs[i * 4 + 1], d.attrs[i * 4]], s * 4);
        box.expandByPoint(v.set(pos[s * 4], pos[s * 4 + 1], pos[s * 4 + 2]));
      }
      const geo = billboardGeometry(pos, attr);
      geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      geo.boundingSphere.radius += BB_PAD;
      const mesh = new THREE.Mesh(geo, this.bbColor);
      mesh.customDepthMaterial = this.bbDepth;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      this.bbTiles.push({ mesh, attr: geo.getAttribute('iBb') as THREE.InstancedBufferAttribute });
      this.group.add(mesh);
    }
  }

  /** Levels and instance blocks for this view (call on a real camera move or a changed field; allocation-free). */
  rebuild(view: LodView, frustum: THREE.Frustum, margin = SPAN_MARGIN, pad = CULL_PAD): void {
    for (let k = 0; k < this.data.length; k++) {
      const d = this.data[k];
      for (let l = 0; l < d.layers.length; l++) { d.layers[l].begin(); d.at[l].fill(-1); }
    }
    const tex = this.levels.texture.image.data as Uint8Array;
    for (let k = 0; k < this.nTouched; k++) tex[this.touched[k]] = 2;
    this.nTouched = 0;
    this.drawn.fill(0);
    const thr = this.mats.thresholds;
    const g = this.grid, cs = g.cell;
    // Near cells first: instances go front to back, so solid crown cores reject what is behind
    // them in the depth test instead of being shaded and overdrawn (stable: ties keep cell order).
    let nVis = 0;
    for (let k = 0; k < this.cells.length; k++) {
      const c = this.cells[k];
      const x0 = (c % g.nx) * cs, z0 = Math.floor(c / g.nx) * cs;
      const near = cellPpm(view, x0, z0, x0 + cs, z0 + cs, this.lo[c]);
      if (near * (1 + margin) < this.minPpm) continue;
      this.box.min.set(x0 - pad, this.lo[c] - 2, z0 - pad);
      this.box.max.set(x0 + cs + pad, this.hi[c] + 16, z0 + cs + pad);
      if (!frustum.intersectsBox(this.box)) continue;
      this.near[c] = near;
      this.vis[nVis++] = c;
    }
    sortByNearDesc(this.vis, this.visTmp, nVis, this.near);
    const force = this.mats.uniforms.uVegForce.value;
    const treeSpan = this.treeSpan, span = this.span;
    for (let v = 0; v < nVis; v++) {
      const c = this.vis[v];
      const near = this.near[c];
      const x0 = (c % g.nx) * cs, z0 = Math.floor(c / g.nx) * cs;
      const far = cellPpmFar(view, x0, z0, x0 + cs, z0 + cs, this.lo[c]);
      // Slack for the view's drift until the next rebuild (lod.ts SPAN_MARGIN): a superset of the levels.
      const nearM = near * (1 + margin), farM = far * (1 - margin);
      levelSpanInto(treeSpan, 'tree', nearM, farM, this.interior[c] ? INTERIOR_SCALE : 1, thr.tree, this.band0);
      if (treeSpan[1] < 2) {
        tex[c] = treeSpan[1];
        this.touched[this.nTouched++] = c;
      }
      for (let k = 0; k < this.data.length; k++) {
        const d = this.data[k];
        const grp = d.spec.group;
        if (grp === 'tree') { span[0] = treeSpan[0]; span[1] = treeSpan[1]; } else levelSpanInto(span, grp, nearM, farM, 1, thr[grp], this.band0);
        // Debug force (stage 10): the forced mesh level is also built on the CPU side, or it has no instances.
        forceSpanInto(span, force);
        const top = Math.min(span[1], d.layers.length - 1);
        for (let l = span[0]; l <= top; l++) {
          const blk = l === 1 && grp === 'bush' ? d.thinned[c] : d.blocks[c];
          if (!blk) continue;
          d.at[l][c] = d.layers[l].count;
          d.layers[l].addBlock(blk);
          this.drawn[l] += blk.n;
        }
      }
    }
    for (let k = 0; k < this.data.length; k++) { const ls = this.data[k].layers; for (let l = 0; l < ls.length; l++) ls[l].end(); }
    this.levels.texture.needsUpdate = true;
  }

  /** Upload the plant states written in place by damage() since the last call (no rebuild). */
  flush(): void {
    for (let k = 0; k < this.data.length; k++) { const ls = this.data[k].layers; for (let l = 0; l < ls.length; l++) ls[l].end(); }
  }

  /** Test / debug: the drawn (species, level, cell) triples after the last rebuild. */
  drawnKeys(): Set<string> {
    const out = new Set<string>();
    for (let k = 0; k < this.data.length; k++) {
      const d = this.data[k];
      for (let l = 0; l < d.layers.length; l++) for (let c = 0; c < this.grid.count; c++) if (d.at[l][c] >= 0) out.add(`${k}:${l}:${c}`);
    }
    return out;
  }

  /** Test / debug: every drawn instance carries its plant's current state. */
  drawnStatesMatch(): boolean {
    for (const d of this.data) {
      for (let l = 0; l < d.layers.length; l++) {
        const a = d.layers[l].arrays[0];
        for (let c = 0; c < this.grid.count; c++) {
          const o = d.at[l][c];
          if (o < 0) continue;
          const blk = l === 1 && d.spec.group === 'bush' ? d.thinned[c] : d.blocks[c];
          for (let k = 0; k < (blk?.n ?? 0); k++) if (a[(o + k) * 4 + 1] !== d.attrs[(d.start[c] + k) * 4 + 1]) return false;
        }
      }
    }
    return true;
  }

  /**
   * Remove the plants within r m of (x, z) in place (town trees beside a ruin): their stored and drawn
   * matrices and impostors collapse to zero scale; one upload range per layer at flush(), no rebuild.
   * Returns the number removed. Already-removed plants (zero matrix) are skipped.
   */
  remove(x: number, z: number, r: number): number {
    const g = this.grid;
    let n = 0;
    const c0 = g.cellOf(x - r, z - r), c1 = g.cellOf(x + r, z + r);
    const i0 = c0 % g.nx, j0 = Math.floor(c0 / g.nx), i1 = c1 % g.nx, j1 = Math.floor(c1 / g.nx);
    const r2 = r * r;
    for (let k = 0; k < this.data.length; k++) {
      const d = this.data[k];
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const c = j * g.nx + i;
          for (let p = d.start[c]; p < d.start[c + 1]; p++) {
            const dx = d.x[p] - x, dz = d.z[p] - z;
            if (dx * dx + dz * dz > r2 || d.matrices[p * 16 + 15] === 0) continue;
            d.matrices.fill(0, p * 16, p * 16 + 16);
            n++;
            const kk = p - d.start[c];
            for (let l = 0; l < d.layers.length; l++) {
              const o = d.at[l][c];
              if (o < 0) continue;
              const blk = l === 1 && d.spec.group === 'bush' ? d.thinned[c] : d.blocks[c];
              if (!blk || kk >= blk.n) continue;
              d.layers[l].matrices.fill(0, (o + kk) * 16, (o + kk) * 16 + 16);
              d.layers[l].rewriteAttr(o + kk, d.layers[l].arrays.length);
            }
            if (d.bbOffset >= 0) this.writeBillboard(d.bbOffset + p, 0, 0);
          }
        }
      }
    }
    return n;
  }

  /** One value of a plant's impostor (0 scale, 2 state), rewritten in place in its tile. */
  private writeBillboard(c: number, field: 0 | 2, value: number): void {
    if (!this.bbTile || !this.bbSlot) return;
    const { attr } = this.bbTiles[this.bbTile[c]];
    const o = this.bbSlot[c] * 4;
    attr.array[o + field] = value;
    attr.addUpdateRange(o, 4);
    attr.needsUpdate = true;
  }

  /** A blast of radius r at (x, z): returns true if any plant changed (the caller rebuilds). */
  damage(x: number, z: number, r: number): boolean {
    const reach = r * 1.3;
    const g = this.grid;
    let changed = false;
    const c0 = g.cellOf(x - reach, z - reach), c1 = g.cellOf(x + reach, z + reach);
    const i0 = c0 % g.nx, j0 = Math.floor(c0 / g.nx), i1 = c1 % g.nx, j1 = Math.floor(c1 / g.nx);
    for (const d of this.data) {
      // Shells do not move boulders.
      if (d.spec.group === 'rock') continue;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const c = j * g.nx + i;
          for (let p = d.start[c]; p < d.start[c + 1]; p++) {
            const dist = Math.hypot(d.x[p] - x, d.z[p] - z);
            if (dist > reach) continue;
            const prev = d.attrs[p * 4 + 1];
            const s = treeHit(dist, r, hash01(p, Math.round(x * 13 + z * 7)), prev);
            if (s === prev) continue;
            d.attrs[p * 4 + 1] = s;
            changed = true;
            // The drawn copies of this plant (one per level its cell is on), rewritten in place.
            const k = p - d.start[c];
            for (let l = 0; l < d.layers.length; l++) {
              const o = d.at[l][c];
              if (o < 0) continue;
              const blk = l === 1 && d.spec.group === 'bush' ? d.thinned[c] : d.blocks[c];
              if (!blk || k >= blk.n) continue;
              d.layers[l].arrays[0][(o + k) * 4 + 1] = s;
              d.layers[l].rewriteAttr(o + k, 0);
            }
            if (d.bbOffset >= 0) this.writeBillboard(d.bbOffset + p, 2, s);
          }
        }
      }
    }
    return changed;
  }

  /** Debug / attribution: hide species levels (`show(species, level)` false) and the impostors. */
  debugShow(show: (species: string, level: number) => boolean, billboards: boolean): void {
    for (const d of this.data) d.layers.forEach((l, lv) => { l.hidden = !show(d.spec.id, lv); });
    for (const t of this.bbTiles) t.mesh.visible = billboards;
  }

  /** Plants by state (stats): [alive, burnt, blown]. */
  states(): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0];
    for (const d of this.data) for (let i = 1; i < d.attrs.length; i += 4) out[Math.round(d.attrs[i])]++;
    return out;
  }

  /** Per species: plants, and instances drawn per mesh level after the last rebuild (stats). */
  census(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const d of this.data) out[d.spec.id] = [d.x.length, ...d.layers.map((l) => l.count)];
    return out;
  }

  /** This field's cell levels (billboard sets bind them). */
  get levelsTexture(): CellLevels {
    return this.levels;
  }

  get count(): number {
    return this.data.reduce((n, d) => n + d.x.length, 0);
  }

  dispose(): void {
    for (const d of this.data) for (const l of d.layers) l.dispose();
    for (const t of this.bbTiles) t.mesh.geometry.dispose();
    if (this.ownsBb) {
      this.bbColor?.dispose();
      this.bbDepth?.dispose();
    }
    this.levels.texture.dispose();
  }
}
