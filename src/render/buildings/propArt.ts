import * as THREE from 'three';
import { InstanceLayer } from '../units/instanceLayer';
import { ppmAt, type LodView } from '../units/lod';
import type { PropRecord } from '../townProps';
import type { LoadedKit } from './assetLoader';
import { MODULE_ATTRS } from './artLayers';
import { moduleMaterial, type Palettes } from './materials';
import { PAINT_COLORS, rand } from './look';
import { PropGrid, propMatrix, ruinPropsShown } from './propPlacement';
import { ShownInstances } from './shown';

/**
 * Authored town props (5.0 Phase 5, stage 5): one InstanceLayer per prop type of the props kit,
 * filled per 64 m cell. A cell shows its props above the tier's pixels-per-metre threshold and
 * dissolves in and out over a band round it (the building dither, in eighths); a camera move
 * touches only the cells whose fade step changed (persistent slots, at most CELLS_PER_FRAME a
 * frame). Knocked props (ruin, blast) topple or vanish (propPlacement.ts).
 */

/**
 * Pixels per metre a cell's props appear at, per quality tier (high, medium, low): the large
 * ones (lamps, carts, stalls, wells, ricks, signposts) first, the small and numerous ones
 * (fences, walls, washing lines, benches, woodpiles, crates) only closer.
 */
const PROP_PPM: readonly number[] = [3.0, 5.0, Infinity];
const SMALL_PPM: readonly number[] = [5.0, 7.5, Infinity];
/** Small prop types; they cast no shadow either (fences and walls are most of the 26k props). */
const SMALL: ReadonlySet<string> = new Set(['fence_picket', 'fence_rail', 'wall_low', 'laundry', 'bench', 'woodpile', 'crates', 'gate']);
const BAND = 0.15;
const STEPS = 8;
const CELLS_PER_FRAME = 3;
const SHADOW_MARGIN = 20;

export class PropArt {
  private readonly grid: PropGrid;
  private readonly layers = new Map<string, InstanceLayer>();
  private readonly material: THREE.Material;
  private readonly shown: ShownInstances;
  private readonly sphere = new THREE.Sphere();
  private readonly paint: Float32Array;
  private threshold = PROP_PPM[0];
  private smallThreshold = SMALL_PPM[0];
  private readonly upright: Float32Array;
  private readonly small: Uint8Array;
  private deferred = false;
  private readonly forced = new Set<number>();
  private readonly shownCell: Uint8Array;
  private readonly layerList: InstanceLayer[];
  private readonly blocks: Block[];

  /** All prop layers (hidden as one for the runtime A/B switch). */
  readonly group = new THREE.Group();

  constructor(parent: THREE.Object3D, kit: LoadedKit, records: readonly PropRecord[], pal: Palettes) {
    this.group.name = 'props';
    parent.add(this.group);
    this.grid = new PropGrid(records, 64);
    this.material = moduleMaterial(kit.maps, pal, true);
    for (const [name, geo] of kit.modules) this.layers.set(name, new InstanceLayer(this.group, geo, this.material, null, MODULE_ATTRS, 64, !SMALL.has(name)));
    // Upright matrices once (a knocked prop's is made when it is drawn).
    this.upright = new Float32Array(records.length * 16);
    records.forEach((r, i) => this.upright.set(propMatrix(r, false), i * 16));
    this.small = Uint8Array.from(records, (r) => (SMALL.has(r.type) ? 1 : 0));
    this.shown = new ShownInstances(this.grid.cells.length);
    this.shownCell = new Uint8Array(this.grid.cells.length);
    this.layerList = [...this.layers.values()];
    this.blocks = blocksOf(this.grid.cells);
    // Paint colour per prop (picket fences, carts, signposts), from its position.
    this.paint = Float32Array.from(records, (r) => Math.floor(rand(Math.round(r.x * 8) ^ Math.round(r.z * 8) * 7919, 3) * PAINT_COLORS.length));
  }

  setTier(level: number): void {
    this.threshold = PROP_PPM[Math.max(0, Math.min(2, level))];
    this.smallThreshold = SMALL_PPM[Math.max(0, Math.min(2, level))];
  }

  /** Knock down (or with `remove`, take away) props within r m of (x, z); on-screen cells are redrawn. */
  knock(x: number, z: number, r: number, remove = false): void {
    this.grid.knock(x, z, r, remove);
    // Only cells on screen are redrawn now; the others show the knocked props when next drawn
    // (a forced cell outside the view was never visited, so it kept a frame running forever).
    for (const c of this.grid.dirtyCells()) if (this.shownCell[c]) this.forced.add(c);
  }

  /** Whether frame() wants to run again although the view did not move. */
  get pending(): boolean {
    return this.deferred || this.forced.size > 0;
  }

  /** Cull and fade the cells for the current view (after BuildingArt set the level view). */
  frame(frustum: THREE.Frustum, lod: LodView): void {
    const all = this.layerList;
    for (const l of all) l.begin();
    let budget = CELLS_PER_FRAME;
    this.deferred = false;
    const step = (ppm: number, t: number): number => {
      const lo = t * (1 - BAND);
      const hi = t * (1 + BAND);
      return ppm <= lo ? 0 : ppm >= hi ? STEPS : Math.round(((ppm - lo) / (hi - lo)) * STEPS);
    };
    // Blocks of cells first: most of the map is culled in a few hundred sphere tests.
    for (const b of this.blocks) {
      this.sphere.set(b.centre, b.radius + SHADOW_MARGIN);
      const seen = Number.isFinite(this.threshold) && frustum.intersectsSphere(this.sphere);
      if (!seen && !b.shown) continue;
      b.shown = false;
      for (const i of b.cells) {
        if (this.cell(i, seen, frustum, lod, step, budget > 0)) budget--;
        if (this.shownCell[i]) b.shown = true;
      }
    }
    for (const l of all) l.end();
  }

  /** One cell: returns whether it was redrawn (counts against the frame's budget). */
  private cell(i: number, seen: boolean, frustum: THREE.Frustum, lod: LodView, step: (ppm: number, t: number) => number, canDraw: boolean): boolean {
    {
      const c = this.grid.cells[i];
      this.sphere.set(c.centre, c.radius + SHADOW_MARGIN);
      let q = 0;
      let qs = 0;
      let close = false;
      if (seen && frustum.intersectsSphere(this.sphere)) {
        const ppm = ppmAt(lod, c.centre.x, c.centre.y, c.centre.z);
        q = step(ppm, this.threshold);
        qs = step(ppm, this.smallThreshold);
        close = ruinPropsShown(ppm);
      }
      const forced = this.forced.has(i);
      // Large and small props fade apart: one signature for both steps (-1: nothing shown).
      const sig = q + qs > 0 ? 1 + q * (STEPS + 1) + qs + (close ? 100 : 0) : -1;
      if (!forced && this.shown.unchanged(i, sig)) return false;
      if (!canDraw) {
        this.deferred = true;
        return false;
      }
      this.forced.delete(i);
      this.shown.replace(i, sig);
      this.shownCell[i] = sig >= 0 ? 1 : 0;
      if (q + qs > 0) this.fill(i, q / STEPS, qs / STEPS, close);
      return true;
    }
  }

  private fill(cell: number, fadeLarge: number, fadeSmall: number, close: boolean): void {
    for (const p of this.grid.cells[cell].props) {
      const r = this.grid.records[p];
      const layer = this.layers.get(r.type);
      const fade = this.small[p] ? fadeSmall : fadeLarge;
      // Props removed beside a ruin come back toppled at close zoom (ruinPropsShown).
      if (!layer || fade <= 0 || (this.grid.isRemoved(p) && !close)) continue;
      const knocked = this.grid.isKnocked(p);
      const j = layer.add();
      if (knocked) layer.matrices.set(propMatrix(r, true), j * 16);
      else layer.matrices.set(this.upright.subarray(p * 16, p * 16 + 16), j * 16);
      const look = layer.arrays[0];
      look[j * 4] = 0;
      look[j * 4 + 1] = 0;
      look[j * 4 + 2] = this.paint[p];
      look[j * 4 + 3] = (knocked ? 1 : 0) + ((p * 0.6180339) % 1) * 0.999;
      const v = layer.arrays[1];
      // Variant set 0, fade, no hit-table row (-1), no eaves (far below: no eave dirt).
      v[j * 4] = 0;
      v[j * 4 + 1] = fade;
      v[j * 4 + 2] = -1;
      v[j * 4 + 3] = -1000;
      this.shown.keep(cell, layer, j);
    }
  }

  dispose(): void {
    for (const l of this.layers.values()) {
      l.dispose();
    }
    this.material.dispose();
    this.group.removeFromParent();
  }
}

interface Block {
  readonly centre: THREE.Vector3;
  readonly radius: number;
  readonly cells: number[];
  /** Some cell of the block is drawn (it must be visited to hide it when the block leaves view). */
  shown: boolean;
}

/** Side (m) of the blocks cells are culled in first. */
const BLOCK = 512;

function blocksOf(cells: readonly { centre: THREE.Vector3; radius: number }[]): Block[] {
  const by = new Map<string, number[]>();
  cells.forEach((c, i) => {
    const key = `${Math.floor(c.centre.x / BLOCK)},${Math.floor(c.centre.z / BLOCK)}`;
    const l = by.get(key);
    if (l) l.push(i);
    else by.set(key, [i]);
  });
  return [...by.values()].map((list) => {
    const box = new THREE.Box3();
    for (const i of list) box.expandByPoint(cells[i].centre);
    const centre = box.getCenter(new THREE.Vector3());
    const radius = Math.max(...list.map((i) => centre.distanceTo(cells[i].centre) + cells[i].radius));
    return { centre, radius, cells: list, shown: false };
  });
}
