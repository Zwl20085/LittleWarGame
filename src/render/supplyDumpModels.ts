import * as THREE from 'three';
import type { SupplyView } from '../sim/supplyView';
import { DiffBatch } from './diffBatch';
import { GeoBuilder, tintedMaterial, trs } from './instancing';

/**
 * The FORWARD SUPPLY DUMP on the ground (sim/supplyDumps.ts): what the trucks unload behind an advancing party, so that they can turn back at once.
 * Boards on the grass, ammunition boxes in rows, shells in their wicker tubes, fuel cans, and a tarpaulin on poles over it. It grows with what lies in
 * it: `ground` always, `boxes` from a quarter of what it can hold, `more` from the half.
 */
export const DUMP_VIEW = { scale: 1.7 } as const;
export const NO_DUMPS: SupplyView['foeDumps'] = [];

const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const CYL = new THREE.CylinderGeometry(1, 1, 1, 7).toNonIndexed();
const C = {
  board: new THREE.Color('#6d5a3f'), box: new THREE.Color('#5f6a42'), boxLid: new THREE.Color('#74804f'), wood: new THREE.Color('#a3875a'), woodDark: new THREE.Color('#7d6744'),
  strap: new THREE.Color('#2f2a22'), can: new THREE.Color('#46503a'), wicker: new THREE.Color('#b89a63'), tarp: new THREE.Color('#7c7d5c'), tarpDark: new THREE.Color('#66684b'),
  pole: new THREE.Color('#4a4038'), mark: new THREE.Color('#26231c'),
};
const box = (b: GeoBuilder, w: number, h: number, d: number, x: number, y: number, z: number, c: THREE.Color, ry = 0, rz = 0, tint = 0): void => { b.add(BOX, trs(x, y, z, 0, ry, rz, w, h, d), c, tint); };

/** A box of ammunition (length along x) with its lid, straps and a white mark. */
function ammo(b: GeoBuilder, x: number, y: number, z: number, ry: number, wood: boolean): void {
  box(b, 1.15, 0.42, 0.62, x, y + 0.21, z, wood ? C.wood : C.box, ry);
  box(b, 1.2, 0.09, 0.67, x, y + 0.46, z, wood ? C.woodDark : C.boxLid, ry);
  for (const s of [-0.36, 0.36]) box(b, 0.07, 0.5, 0.69, x + s * Math.cos(ry), y + 0.26, z - s * Math.sin(ry), C.strap, ry);
}

function ground(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  for (let i = 0; i < 6; i++) box(b, 5.4, 0.1, 0.5, 0, 0.09, -1.75 + i * 0.7, C.board, (i % 3 - 1) * 0.012);
  for (const x of [-2, 2]) box(b, 0.22, 0.12, 4.3, x, 0.02, 0, C.woodDark);
  ammo(b, -1.6, 0.14, -1.1, 0.04, false);
  ammo(b, -0.2, 0.14, -1.15, -0.03, false);
  ammo(b, -1.5, 0.14, -0.3, 0, true);
  // Fuel cans in a row at the edge.
  for (let i = 0; i < 5; i++) { box(b, 0.2, 0.52, 0.4, 1.3 + i * 0.27, 0.4, 1.6, C.can, 0.03 * (i % 2)); box(b, 0.12, 0.08, 0.2, 1.3 + i * 0.27, 0.7, 1.6, C.strap); }
  // The owner's pennant.
  b.add(CYL, trs(2.5, 1.5, -1.9, 0, 0, 0, 0.05, 3, 0.05), C.pole);
  box(b, 0.95, 0.55, 0.04, 2.02, 2.65, -1.9, C.mark, 0, 0, 0.85);
  return b.build();
}

function boxes(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  for (let i = 0; i < 3; i++) for (let k = 0; k < 2; k++) ammo(b, -1.55 + i * 1.28, 0.14 + (k + (i < 2 ? 1 : 0)) * 0.52, -1.1, (i * 7 + k * 5) % 3 * 0.03 - 0.03, (i + k) % 3 === 2);
  ammo(b, -0.2, 0.14, -0.3, 0.05, true);
  ammo(b, -1.45, 0.66, -0.32, -0.06, true);
  // Shells in wicker tubes, laid in a heap.
  for (const [z, y] of [[0.7, 0.3], [1.05, 0.3], [1.4, 0.3], [0.87, 0.6], [1.22, 0.6], [1.05, 0.9]] as const) {
    b.add(CYL, trs(-1.3, y, z, 0, 0, Math.PI / 2, 0.17, 1.5, 0.17), C.wicker);
    b.add(CYL, trs(-0.52, y, z, 0, 0, Math.PI / 2, 0.175, 0.1, 0.175), C.strap);
  }
  return b.build();
}

function more(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) if (i + k < 4) ammo(b, 0.6 + (k % 2) * 0.06, 0.14 + k * 0.52, -0.3 + i * 0.72, 0.03 * (i - 1), (i + k) % 2 === 0);
  // The tarpaulin on four poles: two slopes with hanging edges.
  for (const x of [-2.35, 2.2]) for (const z of [-1.8, 1.8]) b.add(CYL, trs(x, 1.25, z, 0, 0, 0, 0.055, 2.5, 0.055), C.pole);
  for (const s of [-1, 1]) {
    b.add(BOX, trs(-0.08, 2.72, s * 0.98, s * 0.24, 0, 0, 4.9, 0.05, 2.06), s < 0 ? C.tarp : C.tarpDark);
    box(b, 4.9, 0.34, 0.05, -0.08, 2.32, s * 1.98, C.tarpDark);
  }
  return b.build();
}

export class SupplyDumpModels {
  readonly group = new THREE.Group();
  private readonly batches: DiffBatch[];
  private readonly m = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private shown: SupplyView['dumps'] | null = null;

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    const mat = tintedMaterial(1, 0);
    this.group.name = 'supplyDumps';
    this.batches = [ground(), boxes(), more()].map((g, i) => new DiffBatch(this.group, g, mat, 16).named(`supplyDumps:${['ground', 'boxes', 'more'][i]}`));
  }

  /** The dumps of the viewer's side, and the enemy's he sees, as his supply view has them (new lists once a second). */
  sync(dumps: SupplyView['dumps'], foes: SupplyView['foeDumps'], cap: number, me: number, colorOf: (owner: number) => string): void {
    if (dumps === this.shown) return;
    this.shown = dumps;
    for (const b of this.batches) b.begin();
    for (const d of [...dumps.map((x) => ({ ...x, owner: me })), ...foes]) {
      this.color.set(colorOf(d.owner));
      const { x, z } = d.at;
      const turn = ((x * 0.37 + z * 0.61) % 1) * Math.PI * 2;
      trs(x, this.heightAt(x, z), z, 0, turn, 0, DUMP_VIEW.scale, DUMP_VIEW.scale, DUMP_VIEW.scale, this.m);
      const full = d.stock / cap;
      this.batches.forEach((b, i) => { if (i === 0 || full >= i / 4) b.push(this.m, this.color); });
    }
    for (const b of this.batches) b.end();
  }
}
