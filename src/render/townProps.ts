import * as THREE from 'three';
import { Ground, type Building, type Terrain } from '../sim/terrain';
import { GeoBuilder, trs } from './instancing';
import { isRoadside } from '../sim/roadside';
import { orchardTrees } from './farmProps';
import { CAPITAL_CELL, segDist, STREET_SCALE, type TownGrid, CAPITAL_PAVED_M } from './townPlan';
import type { TownTreeKind, TownTreePoint } from './vegetation/townTrees';

/**
 * Town and roadside detail (2.1): lamp posts along the streets, a monument or well with
 * market stalls on the town square, church yards with walls and headstones, garden fences
 * behind the houses, parked carts, factory crate yards with a rail spur, village wells, hay
 * ricks by the barns and telegraph poles along the country roads. Everything is static, so it
 * is baked per 900 m tile into the detailed variant of that tile's landmark mesh (settlements):
 * no extra draw call; the plain variant is shown at the overview and on medium / low quality.
 */

const TILE = 900;

const C = {
  iron: new THREE.Color('#2e3530'),
  lampGlass: new THREE.Color('#e8dcae'),
  stone: new THREE.Color('#bdb4a0'),
  stoneDark: new THREE.Color('#948b78'),
  bronze: new THREE.Color('#5b6a58'),
  wood: new THREE.Color('#6b5639'),
  woodLight: new THREE.Color('#8a7350'),
  woodDark: new THREE.Color('#4a3b28'),
  fence: new THREE.Color('#9a8d76'),
  wall: new THREE.Color('#aca18a'),
  canvasA: new THREE.Color('#b8564a'),
  canvasB: new THREE.Color('#e3d9c0'),
  canvasC: new THREE.Color('#5f7a5a'),
  crate: new THREE.Color('#9c8358'),
  barrel: new THREE.Color('#5a4a3a'),
  rail: new THREE.Color('#4b4a46'),
  sleeper: new THREE.Color('#5a4c3c'),
  hay: new THREE.Color('#c9b06a'),
  yew: new THREE.Color('#3f5236'),
  water: new THREE.Color('#2f4448'),
  roof: new THREE.Color('#6e4a3a'),
  pole: new THREE.Color('#5d4b36'),
  insulator: new THREE.Color('#d9d4c4'),
  leafA: new THREE.Color('#5d7040'),
  leafB: new THREE.Color('#71803f'),
  soil: new THREE.Color('#5e4a35'),
};

/** Pre-de-indexed primitives: GeoBuilder.add would otherwise de-index on every call. */
const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const geoCache = new Map<string, THREE.BufferGeometry>();
function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geoCache.get(key);
  if (!g) {
    g = make();
    if (g.index) g = g.toNonIndexed();
    geoCache.set(key, g);
  }
  return g;
}

/** Unit wedge: rises from y = 0 at x = 0 to y = 1 at x = 1; z in [-.5, .5]. */
function wedgeGeo(): THREE.BufferGeometry {
  const p = [
    [0, 0, -0.5], [1, 0, -0.5], [1, 1, -0.5], [0, 0, 0.5], [1, 0, 0.5], [1, 1, 0.5],
  ];
  const tris = [[0, 2, 1], [3, 4, 5], [0, 3, 5], [0, 5, 2], [1, 2, 5], [1, 5, 4], [0, 1, 4], [0, 4, 3]];
  const pos: number[] = [];
  for (const t of tris) for (const k of t) pos.push(...p[k]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** Local drawing frame: origin (x, z) on the map, rotated by a Three.js Y angle; y is absolute. */
export interface Frame {
  box(w: number, h: number, d: number, x: number, y: number, z: number, c: THREE.Color, rx?: number, ry?: number, rz?: number): void;
  cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, c: THREE.Color, rx?: number, ry?: number, rz?: number): void;
  cone(r: number, h: number, seg: number, x: number, y: number, z: number, c: THREE.Color, ry?: number): void;
  /** Wedge from local x0 (height 0) to x1 (height h), `depth` across, base at y. */
  slope(x0: number, x1: number, depth: number, y: number, h: number, c: THREE.Color): void;
  /** Rectangular pyramid (hipped roof), base centred at (x, y, z), w along x, d along z. */
  pyramid(w: number, h: number, d: number, x: number, y: number, z: number, c: THREE.Color): void;
  /** Low-poly blob (tree crown, bush) of radius r, squashed by `sy`. */
  blob(r: number, x: number, y: number, z: number, c: THREE.Color, sy?: number): void;
  /** World position of a local point. */
  point(x: number, y: number, z: number): THREE.Vector3;
  /** The frame's own transform (world x, z of its origin and yaw). */
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

export function frameAt(b: GeoBuilder, x: number, z: number, yaw: number): Frame {
  const base = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z);
  const m = new THREE.Matrix4();
  const at = (local: THREE.Matrix4): THREE.Matrix4 => m.multiplyMatrices(base, local);
  return {
    x, z, yaw,
    box(w, h, d, x, y, z, c, rx = 0, ry = 0, rz = 0) {
      b.add(BOX, at(trs(x, y, z, rx, ry, rz, w, h, d)), c);
    },
    cyl(rt, rb, h, seg, x, y, z, c, rx = 0, ry = 0, rz = 0) {
      const g = cached(`c${rt},${rb},${seg}`, () => new THREE.CylinderGeometry(rt, rb, 1, seg));
      b.add(g, at(trs(x, y, z, rx, ry, rz, 1, h, 1)), c);
    },
    cone(r, h, seg, x, y, z, c, ry = 0) {
      const g = cached(`k${seg}`, () => new THREE.ConeGeometry(1, 1, seg));
      b.add(g, at(trs(x, y, z, 0, ry, 0, r, h, r)), c);
    },
    slope(x0, x1, depth, y, h, c) {
      b.add(cached('wedge', wedgeGeo), at(trs(x0, y, 0, 0, 0, 0, x1 - x0, h, depth)), c);
    },
    pyramid(w, h, d, x, y, z, c) {
      const g = cached('pyr', () => new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.5, 0));
      b.add(g, at(trs(x, y, z, 0, 0, 0, w, h, d)), c);
    },
    blob(r, x, y, z, c, sy = 1) {
      const g = cached('ico', () => new THREE.IcosahedronGeometry(1, 0));
      b.add(g, at(trs(x, y, z, 0, (x * 7.1 + z * 3.3) % 6.28, 0, r, r * sy, r)), c);
    },
    point(px, py, pz) {
      return new THREE.Vector3(px, py, pz).applyMatrix4(base);
    },
  };
}

/** Frame of a building as drawn (Three.js rotation by `rot` about its centre). */
export function buildingFrame(b: GeoBuilder, bld: Building): Frame {
  return frameAt(b, bld.x, bld.z, bld.rot);
}

/** Inside a building footprint (+pad m), using the drawn rotation (as the sim rasterises it). */
function inBuilding(bs: readonly Building[], x: number, z: number, pad: number): boolean {
  for (const b of bs) {
    const dx = x - b.x;
    const dz = z - b.z;
    const r = Math.max(b.w, b.d) * 0.75 + pad;
    if (dx * dx + dz * dz > r * r) continue;
    const cs = Math.cos(b.rot);
    const sn = Math.sin(b.rot);
    if (Math.abs(dx * cs - dz * sn) <= b.w / 2 + pad && Math.abs(dx * sn + dz * cs) <= b.d / 2 + pad) return true;
  }
  return false;
}

function hash(x: number, z: number, s: number): number {
  const v = Math.sin(x * 12.9898 + z * 78.233 + s * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

type Ground3 = (x: number, z: number) => number;

/** Tile-keyed builders. */
class Tiles {
  readonly map = new Map<string, GeoBuilder>();
  constructor(private readonly size: number) {}
  at(x: number, z: number): GeoBuilder {
    const key = `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
    let b = this.map.get(key);
    if (!b) this.map.set(key, (b = new GeoBuilder()));
    return b;
  }
}

/**
 * Town trees (5.0 Phase 5, stage 4): the points go to the vegetation's town-tree hook, and the
 * 4.x trunk-and-crown geometry is built into tiles of its own so it can be hidden while the
 * authored trees draw. Filled by buildTownProps (the last call wins); read with townTrees().
 */
export interface TownTrees {
  readonly points: readonly TownTreePoint[];
  readonly tiles: ReadonlyMap<string, GeoBuilder>;
}

let treeTiles: Tiles | null = null;
let treePoints: TownTreePoint[] = [];
/** The map's rail lines as segments (x0, z0, x1, z1): no tree or hedge stands on a track bed. */
let railSegs: number[] = [];

function onRails(x: number, z: number): boolean {
  for (let k = 0; k < railSegs.length; k += 4) if (segDist(railSegs, k, x, z) < 4.5) return true;
  return false;
}
let lastTrees: TownTrees = { points: [], tiles: new Map() };

export function townTrees(): TownTrees {
  return lastTrees;
}

/** Nominal crown radius (m) of an average town tree (scale 1 at the vegetation side). */
const TREE_R = 2.2;

/**
 * Other greenery (shrubs, churchyard conifers) the same way as tree(): a point for the
 * vegetation, the 4.x shape drawn by `draw` into the tree tiles at the point (local 0, 0 there).
 */
function greenery(f: Frame, x: number, z: number, scale: number, kind: TownTreeKind, draw: (g: Frame, gx: number, gz: number) => void): void {
  const w = f.point(x, 0, z);
  if (onRails(w.x, w.z)) return;
  treePoints.push({ x: w.x, z: w.z, scale, kind });
  if (treeTiles) draw(frameAt(treeTiles.at(w.x, w.z), w.x, w.z, f.yaw), 0, 0);
  else draw(f, x, z);
}

/** A tree at local (x, z) of frame f, trunk height `trunk`, crown radius r. */
function tree(f: Frame, x: number, y: number, z: number, r: number, trunk: number, leaf: THREE.Color, kind: TownTreeKind): void {
  const w = f.point(x, 0, z);
  if (onRails(w.x, w.z)) return;
  treePoints.push({ x: w.x, z: w.z, scale: Math.max(0.35, Math.min(1.7, r / TREE_R)), kind });
  const t = treeTiles ? frameAt(treeTiles.at(w.x, w.z), w.x, w.z, 0) : f;
  const [tx, tz] = treeTiles ? [0, 0] : [x, z];
  t.cyl(0.14 * trunk / 2, 0.2 * trunk / 2, trunk, 5, tx, y + trunk / 2, tz, C.woodDark);
  t.blob(r, tx, y + trunk * 0.8 + r * 0.8, tz, leaf, 0.85);
}

/**
 * Authored town props (5.0 Phase 5, stage 5): each prop placement is recorded (type, world
 * position, yaw, scale) for the instanced prop layers (buildings/propArt.ts), and its 4.x
 * geometry goes to tiles of its own, drawn only while the authored props are absent.
 */
export type PropType =
  | 'fence_picket' | 'fence_rail' | 'wall_low' | 'gate' | 'lamp' | 'well' | 'cart' | 'haystack'
  | 'woodpile' | 'bench' | 'laundry' | 'stall' | 'crates' | 'signpost';

export interface PropRecord {
  readonly type: PropType;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  /** Stretch along the prop's length (fence and wall segments), and uniform scale. */
  readonly sx: number;
  readonly s: number;
}

export interface TownPropSet {
  readonly records: readonly PropRecord[];
  readonly tiles: ReadonlyMap<string, GeoBuilder>;
}

let propTiles: Tiles | null = null;
let propRecords: PropRecord[] = [];
let lastProps: TownPropSet = { records: [], tiles: new Map() };

export function townPropRecords(): TownPropSet {
  return lastProps;
}

/**
 * Record a prop of `type` at local (x, y, z) of frame f turned by `yaw` (y is a world height),
 * and draw its 4.x geometry with `draw` into the fallback tiles (same frame transform).
 */
function authored(f: Frame, type: PropType, x: number, y: number, z: number, yaw: number, sx: number, s: number, draw: (g: Frame) => void): void {
  const w = f.point(x, 0, z);
  propRecords.push({ type, x: w.x, y, z: w.z, yaw: f.yaw + yaw, sx, s });
  draw(propTiles ? frameAt(propTiles.at(f.x, f.z), f.x, f.z, f.yaw) : f);
}

/** Yaw that turns local +x toward the horizontal direction (dx, dz). */
function yawTo(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}

function lampPost(f: Frame, y: number): void {
  authored(f, 'lamp', 0, y, 0, 0, 1, 1, (g) => lampPost4x(g, y));
}

function lampPost4x(f: Frame, y: number): void {
  f.cyl(0.24, 0.3, 0.5, 6, 0, y + 0.25, 0, C.iron);
  f.cyl(0.08, 0.11, 5.6, 6, 0, y + 3.0, 0, C.iron);
  f.box(1.1, 0.09, 0.09, 0.5, y + 5.6, 0, C.iron);
  f.box(0.42, 0.5, 0.42, 1.0, y + 5.25, 0, C.lampGlass);
  f.cone(0.38, 0.3, 4, 1.0, y + 5.65, 0, C.iron, Math.PI / 4);
}

function marketStall(f: Frame, y: number, canvas: THREE.Color): void {
  authored(f, 'stall', 0, y, 0, 0, 1, 1, (g) => marketStall4x(g, y, canvas));
}

function marketStall4x(f: Frame, y: number, canvas: THREE.Color): void {
  for (const [x, z] of [[-1.3, -0.9], [1.3, -0.9], [-1.3, 0.9], [1.3, 0.9]]) f.box(0.12, 2.4, 0.12, x, y + 1.2, z, C.wood);
  f.box(2.8, 0.12, 1.6, 0, y + 0.95, 0, C.woodLight);
  f.box(2.6, 0.75, 1.4, 0, y + 0.5, 0, C.woodDark);
  for (let i = 0; i < 4; i++) f.box(0.7, 0.18, 1.6, -1.05 + i * 0.7, y + 2.55 - (i % 2) * 0.02, 0, i % 2 ? C.canvasB : canvas, 0.22);
  f.box(0.5, 0.35, 0.4, -0.7, y + 1.18, 0.2, C.crate);
  f.cyl(0.22, 0.22, 0.35, 6, 0.5, y + 1.18, -0.2, C.hay);
}

function cart(f: Frame, y: number, loaded: number): void {
  authored(f, 'cart', 0, y, 0, 0, 1, 1, (g) => cart4x(g, y, loaded));
}

function cart4x(f: Frame, y: number, loaded: number): void {
  f.box(2.3, 0.18, 1.4, 0, y + 0.95, 0, C.woodLight);
  for (const s of [-1, 1]) {
    f.box(2.3, 0.4, 0.08, 0, y + 1.2, s * 0.68, C.wood);
    f.cyl(0.6, 0.6, 0.1, 10, -0.2, y + 0.6, s * 0.82, C.woodDark, Math.PI / 2);
    f.box(1.9, 0.08, 0.08, 1.9, y + 0.75, s * 0.4, C.wood);
  }
  if (loaded > 0.5) {
    f.box(0.6, 0.5, 0.6, -0.5, y + 1.3, 0.25, C.crate);
    f.cyl(0.32, 0.32, 0.6, 8, 0.4, y + 1.3, -0.2, C.barrel, Math.PI / 2);
  } else f.box(1.8, 0.45, 1.1, 0, y + 1.25, 0, C.hay);
}

function fenceRun(f: Frame, x0: number, z0: number, x1: number, z1: number, y: (x: number, z: number) => number, stone: boolean): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.5) return;
  // Authored: 2.2 m segments stretched to fit, picket or rail fence by place, or a low wall.
  const type: PropType = stone ? 'wall_low' : hash(f.x + x0, f.z + z0, 61) < 0.55 ? 'fence_picket' : 'fence_rail';
  const n = Math.max(1, Math.round(len / FENCE_SEG));
  const ry = Math.atan2(-(z1 - z0), x1 - x0);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const px = x0 + (x1 - x0) * t;
    const pz = z0 + (z1 - z0) * t;
    const w = f.point(px, 0, pz);
    propRecords.push({ type, x: w.x, y: y(px, pz), z: w.z, yaw: f.yaw + ry, sx: len / n / FENCE_SEG, s: 1 });
  }
  fenceRun4x(propTiles ? frameAt(propTiles.at(f.x, f.z), f.x, f.z, f.yaw) : f, x0, z0, x1, z1, y, stone, len);
}

/** A clipped hedge from (x0, z0) to (x1, z1) of frame f, one clump about every 0.8 m (vegetation only: no 4.x shape). */
function hedgeRun(f: Frame, x0: number, z0: number, x1: number, z1: number): void {
  const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 0.8));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const w = f.point(x0 + (x1 - x0) * t, 0, z0 + (z1 - z0) * t);
    if (!onRails(w.x, w.z)) treePoints.push({ x: w.x, z: w.z, scale: 0.95 + 0.25 * hash(w.x, w.z, 71), kind: 'hedge' });
  }
}

/** Fence and wall segment length of the authored kit (prop_modules.py SEG). */
const FENCE_SEG = 2.2;

function fenceRun4x(f: Frame, x0: number, z0: number, x1: number, z1: number, y: (x: number, z: number) => number, stone: boolean, len: number): void {
  const ry = Math.atan2(-(z1 - z0), x1 - x0);
  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;
  const ym = y(mx, mz);
  if (stone) {
    f.box(len, 0.95, 0.4, mx, ym + 0.4, mz, C.wall, 0, ry);
    f.box(len + 0.05, 0.1, 0.5, mx, ym + 0.9, mz, C.stoneDark, 0, ry);
    return;
  }
  f.box(len, 0.08, 0.06, mx, ym + 0.95, mz, C.fence, 0, ry);
  f.box(len, 0.08, 0.06, mx, ym + 0.45, mz, C.fence, 0, ry);
  const n = Math.max(1, Math.round(len / 2.2));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const px = x0 + (x1 - x0) * t;
    const pz = z0 + (z1 - z0) * t;
    f.box(0.12, 1.25, 0.12, px, y(px, pz) + 0.55, pz, C.fence);
  }
}

/** Widths across a street, of the 12 m the furniture was set out for (townPlan.STREET_SCALE). */
const W = 1 / STREET_SCALE;

/** Street furniture, square, gardens, church yards and factory yards of one grid town. */
function gridTown(tiles: Tiles, t: Terrain, g: TownGrid, ground: Ground3): void {
  const b = tiles.at(g.x, g.z);
  // Grid frame: local x = u, local z = v (Three yaw −ang maps +x to the grid's u axis).
  const f = frameAt(b, g.x, g.z, -g.ang);
  const ca = Math.cos(g.ang);
  const sa = Math.sin(g.ang);
  const wx = (u: number, v: number): number => g.x + u * ca - v * sa;
  const wz = (u: number, v: number): number => g.z + u * sa + v * ca;
  const gy = (u: number, v: number): number => ground(wx(u, v), wz(u, v));
  const lines: number[] = [];
  if (g.cell < CAPITAL_CELL) for (let u = -g.half - g.cell / 2; u <= g.half + g.cell / 2; u += g.cell) if (Math.abs(u) < g.reach - 8) lines.push(u);
  const nearLine = (v: number): number => lines.reduce((m, l) => Math.min(m, Math.abs(v - l)), Infinity);
  const blocked = (u: number, v: number, pad: number): boolean => inBuilding(g.buildings, wx(u, v), wz(u, v), pad) || t.groundAt(wx(u, v), wz(u, v)) === Ground.Water;
  // Map roads cut across the street grid at any angle: nothing is planted on them or their pavements.
  const roads: number[] = [];
  for (const r of t.def.roads) for (let k = 1; k < r.length; k++) {
    const s = [r[k - 1].x, r[k - 1].z, r[k].x, r[k].z];
    if (segDist(s, 0, g.x, g.z) < g.reach + 20) roads.push(...s);
  }
  const unplantable = (u: number, v: number, pad: number): boolean => {
    if (blocked(u, v, pad)) return true;
    for (let k = 0; k < roads.length; k += 4) if (segDist(roads, k, wx(u, v), wz(u, v)) < 5.8 * W) return true;
    return false;
  };
  const onSquare = (u: number, v: number, extra: number): boolean => g.square !== null && Math.hypot(wx(u, v) - g.square.x, wz(u, v) - g.square.z) < g.square.r + extra;
  // Lamp posts along both kerbs of every street, staggered, clear of crossings and houses.
  for (const line of lines) {
    for (const side of [-1, 1]) {
      const off = line + side * 4.6 * W;
      const lim = Math.sqrt(Math.max(0, (g.reach - 6) ** 2 - off * off));
      for (let s = -lim + (side > 0 ? 6 : 19); s < lim; s += 26) {
        if (nearLine(s) < 8 * W || onSquare(off, s, 2)) continue;
        // Street along v at u = off, and the same lamp mirrored onto the street along u.
        for (const [u, v, du, dv] of [[off, s, -side, 0], [s, off, 0, -side]]) {
          if (blocked(u, v, 0.8)) continue;
          const yaw = yawTo(du * ca - dv * sa, du * sa + dv * ca);
          lampPost(frameAt(b, wx(u, v), wz(u, v), yaw), gy(u, v));
        }
      }
    }
  }
  // Parked carts on the carriageway edge.
  for (const line of lines) {
    for (const side of [-1, 1]) {
      const off = line + side * 2.4 * W;
      const lim = Math.sqrt(Math.max(0, (g.reach - 10) ** 2 - off * off));
      for (let s = -lim; s < lim; s += 34) {
        const hsh = hash(off + g.x, s + g.z, 9);
        if (hsh > 0.16 || nearLine(s) < 8 * W || onSquare(off, s, 4)) continue;
        for (const [u, v, alongU] of [[off, s, false], [s, off, true]] as const) {
          if (hash(u, v, 3) > 0.5 || blocked(u, v, 1.5)) continue;
          const yaw = alongU ? -g.ang : -g.ang - Math.PI / 2;
          cart(frameAt(b, wx(u, v), wz(u, v), yaw + (side > 0 ? Math.PI : 0)), gy(u, v), hash(u, v, 4));
        }
      }
    }
  }
  // Town square: monument (cities) or a well (towns), market stalls on the diagonals, benches.
  if (g.square) {
    const sq = g.square;
    const y = ground(sq.x, sq.z);
    const s = frameAt(b, sq.x, sq.z, -g.ang);
    if (g.kind === 'town') {
      authored(s, 'well', 0, y, 0, 0, 1, 1.8, (w) => {
        w.cyl(1.5, 1.6, 0.9, 12, 0, y + 0.45, 0, C.stone);
        w.cyl(1.15, 1.15, 0.12, 12, 0, y + 0.86, 0, C.water);
        for (const z of [-1.3, 1.3]) w.box(0.16, 2.6, 0.16, 0, y + 1.3, z, C.wood);
        w.box(0.12, 0.12, 2.8, 0, y + 2.4, 0, C.wood);
        w.slope(-1.2, 0, 3.2, y + 2.55, 0.8, C.roof);
        w.slope(1.2, 0, 3.2, y + 2.55, 0.8, C.roof);
      });
    } else {
      s.box(6.4, 0.6, 6.4, 0, y + 0.3, 0, C.stoneDark);
      s.box(5.0, 0.6, 5.0, 0, y + 0.9, 0, C.stone);
      s.box(2.6, 2.6, 2.6, 0, y + 2.5, 0, C.stone);
      s.box(2.9, 0.3, 2.9, 0, y + 3.9, 0, C.stoneDark);
      s.cyl(0.55, 0.8, 7.0, 8, 0, y + 7.5, 0, C.stone);
      s.box(1.3, 0.35, 1.3, 0, y + 11.1, 0, C.stoneDark);
      // A bronze figure on top (a standing officer, cloak and cap).
      s.cyl(0.38, 0.55, 1.6, 6, 0, y + 12.1, 0, C.bronze);
      s.cyl(0.22, 0.22, 0.45, 6, 0, y + 13.1, 0, C.bronze);
      s.box(0.12, 0.9, 0.12, 0.45, y + 12.6, 0.15, C.bronze, 0, 0, 0.5);
    }
    const stalls = g.kind === 'town' ? 2 : 4;
    for (let k = 0; k < 4; k++) {
      const a = Math.PI / 4 + (k * Math.PI) / 2;
      const r = sq.r * 0.72;
      const u = Math.cos(a) * r;
      const v = Math.sin(a) * r;
      const px = sq.x + u * ca - v * sa;
      const pz = sq.z + u * sa + v * ca;
      if (inBuilding(g.buildings, px, pz, 1.5)) continue;
      const yaw = -g.ang - a + Math.PI / 2;
      if (k < stalls) marketStall(frameAt(b, px, pz, yaw), ground(px, pz), [C.canvasA, C.canvasC, C.canvasA, C.canvasC][k]);
      else {
        const bf = frameAt(b, px, pz, yaw);
        const by = ground(px, pz);
        authored(bf, 'bench', 0, by, 0, 0, 1, 1, (g) => {
          g.box(2.2, 0.1, 0.5, 0, by + 0.5, 0, C.woodLight);
          for (const x of [-0.9, 0.9]) g.box(0.12, 0.5, 0.45, x, by + 0.25, 0, C.iron);
        });
      }
    }
  }
  for (const bld of g.buildings) {
    if (bld.kind === 'church') churchYard(b, t, g, bld, ground, lines, ca, sa);
    else if (bld.kind === 'factory') factoryYard(b, g, bld, ground);
    else if (bld.kind === 'house' && g.avenues) yard(b, t, g, bld, ground);
    else if (bld.kind === 'house') garden(f, g, bld, gy, lines, unplantable);
  }
  if (g.avenues) avenueProps(b, g, ground);
  else streetGreen(f, g, lines, gy, unplantable, onSquare);
  courtyardTrees(f, g, lines, gy, unplantable);
}

/** Trees and clipped hedges in the front gardens along the streets of a grid town (the pavement ends 12 m from the middle of a street, the houses begin at 18). */
function streetGreen(f: Frame, g: TownGrid, lines: readonly number[], gy: (u: number, v: number) => number, blocked: (u: number, v: number, pad: number) => boolean, onSquare: (u: number, v: number, extra: number) => boolean): void {
  const nearLine = (v: number): number => lines.reduce((m, l) => Math.min(m, Math.abs(v - l)), Infinity);
  for (const line of lines) {
    for (const side of [-1, 1]) {
      const off = line + side * 14.2;
      const lim = Math.sqrt(Math.max(0, (g.reach - 8) ** 2 - off * off));
      for (const alongU of [false, true]) {
        const at = (s: number, o: number): [number, number] => (alongU ? [s, o] : [o, s]);
        for (let s = -lim + 5; s < lim; s += 13) {
          const [u, v] = at(s, off);
          const h = hash(u + g.x, v + g.z, 72);
          if (nearLine(s) < 16 || onSquare(u, v, 5)) continue;
          if (h < 0.62 && !blocked(u, v, 1.4)) tree(f, u, gy(u, v), v, 1.8 + h, 2.4, C.leafA, 'street');
          const [hu0, hv0] = at(s + 1.5, line + side * 12.7);
          const [hu1, hv1] = at(s + 10, line + side * 12.7);
          if (hash(u + g.x, v + g.z, 73) < 0.4 && nearLine(s + 10) > 13 && !blocked(hu0, hv0, 0.6) && !blocked(hu1, hv1, 0.6)) hedgeRun(f, hu0, hv0, hu1, hv1);
        }
      }
    }
  }
}

/** Trees in the courts and gardens inside the blocks, wherever 3 m round them are free (capitals: between the avenues). */
function courtyardTrees(f: Frame, g: TownGrid, lines: readonly number[], gy: (u: number, v: number) => number, blocked: (u: number, v: number, pad: number) => boolean): void {
  const step = g.avenues ? 14 : 10;
  const roadFree = (u: number, v: number): boolean => {
    if (!g.avenues) return lines.every((l) => Math.abs(u - l) > 19 && Math.abs(v - l) > 19);
    const p = f.point(u, 0, v);
    for (let k = 0; k < g.avenues.length; k += 4) if (segDist(g.avenues, k, p.x, p.z) < 14) return false;
    return true;
  };
  for (let u0 = -g.reach; u0 < g.reach; u0 += step) {
    for (let v0 = -g.reach; v0 < g.reach; v0 += step) {
      const h = hash(u0 + g.x, v0 + g.z, 74);
      if (h > 0.5) continue;
      const u = u0 + hash(u0 + g.x, v0 + g.z, 75) * step * 0.7;
      const v = v0 + hash(u0 + g.x, v0 + g.z, 76) * step * 0.7;
      if (Math.hypot(u, v) > g.reach - 6 || !roadFree(u, v) || blocked(u, v, 2.6)) continue;
      if (g.square && Math.hypot(f.point(u, 0, v).x - g.square.x, f.point(u, 0, v).z - g.square.z) < g.square.r + 4) continue;
      tree(f, u, gy(u, v), v, 1.7 + h * 2.2, 2.2, h < 0.25 ? C.leafA : C.leafB, h < 0.12 ? 'fruit' : 'yard');
    }
  }
}

/** Fenced back garden of a terraced house, toward its block's courtyard (grid frame). */
function garden(f: Frame, g: TownGrid, bld: Building, gy: (u: number, v: number) => number, lines: readonly number[], blocked: (u: number, v: number, pad: number) => boolean): void {
  const ca = Math.cos(g.ang);
  const sa = Math.sin(g.ang);
  const dx = bld.x - g.x;
  const dz = bld.z - g.z;
  const u = dx * ca + dz * sa;
  const v = -dx * sa + dz * ca;
  const snap = (c: number): number => -g.half + Math.round((c + g.half) / g.cell) * g.cell;
  const bu = snap(u);
  const bv = snap(v);
  // Back direction: toward the block centre along the axis the house is offset on.
  const alongU = Math.abs(bu - u) > Math.abs(bv - v);
  gardenAt(f, bld, u, v, alongU, alongU ? Math.sign(bu - u) : Math.sign(bv - v), gy, lines, blocked);
}

/** The garden behind a house at (u, v) of frame `f`, `dir` = which way its back is (along u or v); clear of the streets at `lines`. */
function gardenAt(f: Frame, bld: Building, u: number, v: number, alongU: boolean, dir: number, gy: (u: number, v: number) => number, lines: readonly number[], blocked: (u: number, v: number, pad: number) => boolean): void {
  if (hash(bld.x, bld.z, 21) < 0.25) return;
  const halfW = Math.min(bld.w, 9) / 2;
  const back0 = 4.8;
  const depth = 6 + hash(bld.x, bld.z, 22) * 3;
  const fence = hash(bld.x, bld.z, 23);
  const stone = fence < 0.35;
  // Corners in (along-street, toward-back) → grid (u, v).
  const P = (a: number, k: number): [number, number] => (alongU ? [u + dir * k, v + a] : [u + a, v + dir * k]);
  const runs: [number, number, number, number][] = [[-halfW, back0, -halfW, back0 + depth], [-halfW, back0 + depth, halfW, back0 + depth]];
  for (const [a0, k0, a1, k1] of runs) {
    const [u0, v0] = P(a0, k0);
    const [u1, v1] = P(a1, k1);
    const mu = (u0 + u1) / 2;
    const mv = (v0 + v1) / 2;
    if (blocked(mu, mv, 0.4) || blocked(u1, v1, 0.2)) continue;
    const near = Math.min(...lines.map((l) => Math.abs(mu - l)), ...lines.map((l) => Math.abs(mv - l)));
    if (near < 6.5 * W) continue;
    if (fence > 0.65) hedgeRun(f, u0, v0, u1, v1);
    else fenceRun(f, u0, v0, u1, v1, gy, stone);
  }
  // 2.2: something growing in the garden — a fruit tree, a bush, or a vegetable plot.
  const pick = hash(bld.x, bld.z, 24);
  const [tu, tv] = P((hash(bld.x, bld.z, 25) - 0.5) * halfW, back0 + depth * (0.45 + hash(bld.x, bld.z, 26) * 0.3));
  const near = Math.min(...lines.map((l) => Math.abs(tu - l)), ...lines.map((l) => Math.abs(tv - l)));
  if (near < 7.5 * W || blocked(tu, tv, 1.6)) return;
  const y = gy(tu, tv);
  if (pick < 0.55) {
    const r = 1.6 + hash(bld.x, bld.z, 27) * 1.2;
    tree(f, tu, y, tv, r, 2.0, (pick < 0.3 ? C.leafA : C.leafB).clone().multiplyScalar(0.9 + pick * 0.3), 'fruit');
  } else if (pick < 0.8) {
    // Garden shrubs: small yard trees for the vegetation; the 4.x blobs only as its fallback.
    greenery(f, tu, tv, 0.35, 'yard', (g, gx, gz) => {
      g.blob(0.9, gx, y + 0.5, gz, C.yew, 0.7);
      g.blob(0.7, gx + 1.1, y + 0.4, gz + 0.4, C.leafB, 0.7);
    });
  } else {
    // Vegetable rows (dark soil, green lines).
    for (let i = -1; i <= 1; i++) {
      const [ru, rv] = alongU ? [tu, tv + i * 0.9] : [tu + i * 0.9, tv];
      f.box(alongU ? 3.4 : 0.5, 0.12, alongU ? 0.5 : 3.4, ru, gy(ru, rv) + 0.04, rv, C.soil);
      f.box(alongU ? 3.0 : 0.22, 0.3, alongU ? 0.22 : 3.0, ru, gy(ru, rv) + 0.2, rv, C.leafB);
    }
  }
}

/** 6.0 the garden of a capital's house, in the house's own frame: on the side away from the nearest avenue. */
function yard(b: GeoBuilder, t: Terrain, g: TownGrid, bld: Building, ground: Ground3): void {
  const f = buildingFrame(b, bld);
  const at = (lx: number, lz: number): { x: number; z: number } => f.point(lx, 0, lz);
  const toRoad = (p: { x: number; z: number }): number => { let d = Infinity; for (let k = 0; k < g.avenues!.length; k += 4) d = Math.min(d, segDist(g.avenues!, k, p.x, p.z)); return d; };
  const others = g.buildings.filter((o) => o !== bld && Math.hypot(o.x - bld.x, o.z - bld.z) < 40);
  const blocked = (lx: number, lz: number, pad: number): boolean => { const p = at(lx, lz); return inBuilding(others, p.x, p.z, pad) || t.groundAt(p.x, p.z) !== Ground.Town; };
  const gy = (lx: number, lz: number): number => { const p = at(lx, lz); return ground(p.x, p.z); };
  gardenAt(f, bld, 0, 0, false, toRoad(at(0, 6)) > toRoad(at(0, -6)) ? 1 : -1, gy, [], blocked);
}

/** Lamps along the kerbs of a capital's avenues and ring roads, and a row of trees either side of those of the core. */
function avenueProps(b: GeoBuilder, g: TownGrid, ground: Ground3): void {
  const s = g.avenues!;
  const free = (x: number, z: number, pad: number): boolean => !inBuilding(g.buildings, x, z, pad) && Math.hypot(x - g.x, z - g.z) < g.reach + 6;
  /** Off every road but the one it stands beside (junctions stay open). */
  const clear = (x: number, z: number, but: number, r: number): boolean => { for (let k = 0; k < s.length; k += 4) if (k !== but && segDist(s, k, x, z) < r) return false; return true; };
  for (let k = 0; k < s.length; k += 4) {
    const len = Math.hypot(s[k + 2] - s[k], s[k + 3] - s[k + 1]);
    if (len < 1) continue;
    const dx = (s[k + 2] - s[k]) / len;
    const dz = (s[k + 3] - s[k + 1]) / len;
    for (const side of [-1, 1]) {
      const put = (d: number, out: number): [number, number] => [s[k] + dx * d - dz * side * out, s[k + 1] + dz * d + dx * side * out];
      for (let d = len > 40 ? (side > 0 ? 8 : 24) : len / 2; d < len; d += 32) {
        const [x, z] = put(d, 7.4);
        if (Math.hypot(x - g.x, z - g.z) < CAPITAL_PAVED_M && free(x, z, 0.8) && clear(x, z, k, 7)) lampPost(frameAt(b, x, z, yawTo(dz * side, -dx * side)), ground(x, z));
      }
      if (Math.max(Math.hypot(s[k] - g.x, s[k + 1] - g.z), Math.hypot(s[k + 2] - g.x, s[k + 3] - g.z)) > g.half * 0.6) continue;
      for (let d = 7; d < len - 3; d += 15) {
        const [x, z] = put(d, 9.2);
        if (free(x, z, 0.3) && clear(x, z, k, 8.5)) tree(frameAt(b, x, z, 0), 0, ground(x, z), 0, 2.2, 2.6, C.leafA, 'street');
      }
    }
  }
}

/** Low wall around the church, a gate on the tower side, headstones and two yews. */
function churchYard(b: GeoBuilder, t: Terrain, g: TownGrid, bld: Building, ground: Ground3, lines: readonly number[], ca: number, sa: number): void {
  const f = buildingFrame(b, bld);
  const hw = bld.w / 2 + 5;
  const hd = bld.d / 2 + 5;
  const others = g.buildings.filter((o) => o !== bld);
  const streetD = (x: number, z: number): number => {
    const dx = x - g.x;
    const dz = z - g.z;
    const u = dx * ca + dz * sa;
    const v = -dx * sa + dz * ca;
    return Math.min(...lines.map((l) => Math.min(Math.abs(u - l), Math.abs(v - l))));
  };
  const ok = (lx: number, lz: number): boolean => {
    const p = f.point(lx, 0, lz);
    return !inBuilding(others, p.x, p.z, 0.6) && streetD(p.x, p.z) > 6.4 * W && t.groundAt(p.x, p.z) !== Ground.Road;
  };
  const yAt = (lx: number, lz: number): number => {
    const p = f.point(lx, 0, lz);
    return ground(p.x, p.z);
  };
  const corners: [number, number][] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], [-hw, -hd]];
  for (let s = 0; s < 4; s++) {
    const [x0, z0] = corners[s];
    const [x1, z1] = corners[s + 1];
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 3));
    for (let i = 0; i < n; i++) {
      const ax = x0 + ((x1 - x0) * i) / n;
      const az = z0 + ((z1 - z0) * i) / n;
      const bx = x0 + ((x1 - x0) * (i + 1)) / n;
      const bz = z0 + ((z1 - z0) * (i + 1)) / n;
      // Gate in the middle of the tower (−x) side.
      if (s === 3 && Math.abs((az + bz) / 2) < 2) continue;
      if (!ok((ax + bx) / 2, (az + bz) / 2)) continue;
      fenceRun(f, ax, az, bx, bz, yAt, true);
    }
  }
  for (let i = 0; i < 12; i++) {
    const lx = -bld.w * 0.3 + (i % 6) * (bld.w * 0.12);
    const lz = (i < 6 ? 1 : -1) * (bld.d / 2 + 2.2 + (hash(bld.x, i, 5) - 0.5) * 0.8);
    if (!ok(lx, lz)) continue;
    f.box(0.55, 0.85 + hash(bld.x, i, 6) * 0.3, 0.16, lx, yAt(lx, lz) + 0.4, lz, C.stone);
  }
  for (const [lx, lz] of [[bld.w / 2 + 2.5, hd - 2], [bld.w / 2 + 2.5, -hd + 2]]) {
    if (!ok(lx, lz)) continue;
    const y = yAt(lx, lz);
    greenery(f, lx, lz, 0.9, 'yard', (g, gx, gz) => {
      g.cyl(0.25, 0.3, 1.4, 5, gx, y + 0.7, gz, C.woodDark);
      g.cone(1.5, 4.2, 7, gx, y + 3.3, gz, C.yew);
    });
  }
}

/** Crate stacks, barrels and a rail spur along the factory's long side. */
function factoryYard(b: GeoBuilder, g: TownGrid, bld: Building, ground: Ground3): void {
  const f = buildingFrame(b, bld);
  const others = g.buildings.filter((o) => o !== bld);
  const free = (lx: number, lz: number, pad: number): boolean => {
    const p = f.point(lx, 0, lz);
    return !inBuilding(others, p.x, p.z, pad);
  };
  const yAt = (lx: number, lz: number): number => {
    const p = f.point(lx, 0, lz);
    return ground(p.x, p.z);
  };
  let spur = false;
  for (const side of [-1, 1]) {
    const lz = side * (bld.d / 2 + 3.2);
    // Rail spur: two rails on sleepers along one whole side, where the strip is clear; crates on the other.
    let clear = !spur;
    for (let x = -bld.w / 2; x <= bld.w / 2 && clear; x += 3) clear = free(x, lz, 1.2);
    if (clear) {
      spur = true;
      const y = yAt(0, lz);
      for (const r of [-0.72, 0.72]) f.box(bld.w + 4, 0.14, 0.1, 0, y + 0.27, lz + r, C.rail);
      for (let x = -bld.w / 2 - 2; x <= bld.w / 2 + 2; x += 1.1) f.box(0.3, 0.14, 2.2, x, yAt(x, lz) + 0.12, lz, C.sleeper);
      // A goods wagon standing on the spur.
      const wx = bld.w * 0.15;
      f.box(6.5, 2.4, 2.4, wx, y + 2.0, lz, C.woodDark);
      f.box(6.7, 0.25, 2.6, wx, y + 3.3, lz, C.rail);
      for (const x of [-2.2, 2.2]) for (const r of [-0.72, 0.72]) f.cyl(0.45, 0.45, 0.12, 8, wx + x, y + 0.75, lz + r, C.rail, Math.PI / 2);
      continue;
    }
    for (let k = 0; k < 3; k++) {
      const lx = -bld.w * 0.3 + k * bld.w * 0.3;
      if (!free(lx, lz, 1)) continue;
      const y = yAt(lx, lz);
      const n = 1 + Math.floor(hash(bld.x + k, bld.z, 8) * 3);
      authored(f, 'crates', lx, y, 0.5, hash(bld.x + k, bld.z, 64) * 0.6, 1, 1.4, (g) => {
        for (let i = 0; i < n; i++) g.box(1.2, 1.2, 1.2, lx + (i % 2) * 1.3, y + 0.6 + Math.floor(i / 2) * 1.2, (i % 2) * 0.2, C.crate, 0, hash(k, i, 2) * 0.3);
        for (let i = 0; i < 3; i++) g.cyl(0.45, 0.45, 1.1, 8, lx - 1.6 + i * 0.95, y + 0.55, 1.4, C.barrel);
      });
    }
  }
}

/** Village: a well on the green, fenced gardens, hay ricks and a cart by each barn. */
function village(tiles: Tiles, t: Terrain, town: { x: number; z: number; r: number }, bs: readonly Building[], ground: Ground3): void {
  const b = tiles.at(town.x, town.z);
  // The green lies beside the road where that runs through the middle: the nearest free ground.
  const free = (x: number, z: number): boolean => !inBuilding(bs, x, z, 3) && [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].every(([dx, dz]) => t.groundAt(x + dx, z + dz) !== Ground.Road);
  let green: { x: number; z: number } | null = null;
  for (let k = 0; k < 40 && !green; k++) {
    const [d, a] = [Math.ceil(k / 8) * 5, k * 0.785 + Math.ceil(k / 8) * 0.4];
    const p = { x: town.x + Math.cos(a) * d, z: town.z + Math.sin(a) * d };
    if (free(p.x, p.z)) green = p;
  }
  if (green) {
    const { x, z } = green;
    const f = frameAt(b, x, z, 0);
    const y = ground(x, z);
    authored(f, 'well', 0, y, 0, 0, 1, 1.5, (w) => {
      w.cyl(1.3, 1.4, 0.9, 10, 0, y + 0.45, 0, C.stone);
      w.cyl(1.0, 1.0, 0.1, 10, 0, y + 0.86, 0, C.water);
      w.box(0.14, 2.3, 0.14, 0, y + 1.15, 1.1, C.wood);
      w.box(1.6, 0.12, 0.12, 0.6, y + 2.3, 1.1, C.wood, 0, 0, -0.35);
    });
    // A signpost on the green (authored kit only).
    propRecords.push({ type: 'signpost', x: x + 3.2, y: ground(x + 3.2, z + 1.5), z: z + 1.5, yaw: hash(town.x, town.z, 65) * 6.28, sx: 1, s: 1 });
  }
  for (const bld of bs) {
    const f = buildingFrame(b, bld);
    const yAt = (lx: number, lz: number): number => {
      const p = f.point(lx, 0, lz);
      return ground(p.x, p.z);
    };
    const free = (lx: number, lz: number): boolean => {
      const p = f.point(lx, 0, lz);
      return !inBuilding(bs.filter((o) => o !== bld), p.x, p.z, 0.5) && t.groundAt(p.x, p.z) !== Ground.Road && t.groundAt(p.x, p.z) !== Ground.Water;
    };
    if (bld.kind === 'barn') {
      const lx = bld.w / 2 + 3;
      if (free(lx, 0)) {
        const y = yAt(lx, 0);
        authored(f, 'haystack', lx, y, 0, hash(bld.x, bld.z, 62) * 6.28, 1, 1.1, (g) => {
          g.cyl(1.5, 1.7, 2.2, 8, lx, y + 1.1, 0, C.hay);
          g.cone(1.75, 1.4, 8, lx, y + 2.9, 0, C.hay);
        });
      }
      if (free(0, bld.d / 2 + 3)) cart(frameAt(b, f.point(0, 0, bld.d / 2 + 3).x, f.point(0, 0, bld.d / 2 + 3).z, bld.rot + 0.3), yAt(0, bld.d / 2 + 3), hash(bld.x, bld.z, 4));
      // Big doors on the gable end.
      f.box(0.1, bld.h * 0.45, bld.d * 0.4, bld.w / 2 + 0.03, yAt(bld.w / 2, 0) - 0.5 + bld.h * 0.225, 0, C.woodDark);
      continue;
    }
    if (hash(bld.x, bld.z, 31) < 0.4) continue;
    // Garden on the side away from the village centre.
    const away = f.point(0, 0, 1);
    const sgn = (away.x - bld.x) * (bld.x - town.x) + (away.z - bld.z) * (bld.z - town.z) > 0 ? 1 : -1;
    const hw = bld.w / 2 + 0.6;
    const z0 = sgn * (bld.d / 2 + 0.3);
    const z1 = sgn * (bld.d / 2 + 6 + hash(bld.x, bld.z, 32) * 3);
    const fence = hash(bld.x, bld.z, 33);
    for (const [ax, az, bx, bz] of [[-hw, z0, -hw, z1], [-hw, z1, hw, z1], [hw, z1, hw, z0]] as const) {
      if (!free((ax + bx) / 2, (az + bz) / 2) || !free(bx, bz)) continue;
      if (fence > 0.6) hedgeRun(f, ax, az, bx, bz);
      else fenceRun(f, ax, az, bx, bz, yAt, fence < 0.3);
    }
    // A fruit tree or two in the garden, and one by the gable of some houses.
    for (const [k, lx, lzT] of [[67, hw * 0.55, z1 - sgn * 2], [68, -hw * 0.6, z1 - sgn * 2.6], [69, hw + 3.2, 0]] as const) {
      if (hash(bld.x, bld.z, k) < 0.5 && free(lx, lzT) && free(lx, lzT + 2) && free(lx, lzT - 2)) tree(f, lx, yAt(lx, lzT), lzT, 1.7 + hash(bld.x, bld.z, k + 20) * 1.1, 2.0, C.leafB, 'fruit');
    }
    // A washing line in some gardens (authored kit only).
    const lz = (z0 + z1) / 2;
    if (hash(bld.x, bld.z, 66) < 0.35 && free(0, lz)) {
      const w = f.point(0, 0, lz);
      propRecords.push({ type: 'laundry', x: w.x, y: yAt(0, lz), z: w.z, yaw: f.yaw, sx: Math.min(1, (2 * hw - 1) / 4.2), s: 1 });
    }
  }
}

/**
 * 2.2 roadside farmsteads, barns, inns and chapels (sim roadside.ts): a fenced yard on the side
 * away from the road, and by kind a hay rick, a well, a vegetable plot, a woodpile or a cart.
 */
function roadsideProps(tiles: Tiles, t: Terrain, ground: Ground3): void {
  const all = t.buildings.filter((b) => isRoadside(t.def, b));
  for (const bld of all) {
    const b = tiles.at(bld.x, bld.z);
    const f = buildingFrame(b, bld);
    const yAt = (lx: number, lz: number): number => {
      const p = f.point(lx, 0, lz);
      return ground(p.x, p.z);
    };
    const others = all.filter((o) => o !== bld && Math.hypot(o.x - bld.x, o.z - bld.z) < 40);
    const free = (lx: number, lz: number): boolean => {
      const p = f.point(lx, 0, lz);
      const g = t.groundAt(p.x, p.z);
      return !inBuilding(others, p.x, p.z, 0.8) && g !== Ground.Road && g !== Ground.Water && g !== Ground.Ford;
    };
    // Yard on the side (±local z) whose far edge stays clear of the road.
    const reach = bld.d / 2 + 9;
    const sgn = free(0, reach) && free(0, reach * 0.6) ? 1 : free(0, -reach) && free(0, -reach * 0.6) ? -1 : 0;
    if (sgn === 0) continue;
    const h0 = hash(bld.x, bld.z, 41);
    const hw = bld.w / 2 + 1.5 + h0 * 2;
    const z0 = sgn * (bld.d / 2 + 0.3);
    const z1 = sgn * (bld.d / 2 + 7 + h0 * 3);
    const stone = hash(bld.x, bld.z, 42) < 0.35;
    for (const [ax, az, bx, bz] of [[-hw, z0, -hw, z1], [-hw, z1, hw, z1], [hw, z1, hw, z0]] as const) {
      if (!free((ax + bx) / 2, (az + bz) / 2) || !free(bx, bz)) continue;
      fenceRun(f, ax, az, bx, bz, yAt, stone);
    }
    const zm = (z0 + z1) / 2;
    const pick = hash(bld.x, bld.z, 43);
    if (bld.kind === 'barn' || pick < 0.3) {
      // Hay rick in the yard.
      const lx = -hw * 0.5;
      if (free(lx, zm)) {
        const y = yAt(lx, zm);
        authored(f, 'haystack', lx, y, zm, hash(bld.x, bld.z, 63) * 6.28, 1, 1, (g) => {
          g.cyl(1.3, 1.5, 2.0, 8, lx, y + 1.0, zm, C.hay);
          g.cone(1.55, 1.3, 8, lx, y + 2.65, zm, C.hay);
        });
      }
    }
    if (bld.kind !== 'barn' && pick > 0.45) {
      // Well with a little roof.
      const lx = hw * 0.45;
      if (free(lx, zm)) {
        const y = yAt(lx, zm);
        authored(f, 'well', lx, y, zm, Math.PI / 2, 1, 1, (g) => {
          g.cyl(0.8, 0.85, 0.85, 10, lx, y + 0.42, zm, C.stone);
          g.cyl(0.6, 0.6, 0.08, 10, lx, y + 0.82, zm, C.water);
          for (const dz of [-0.75, 0.75]) g.box(0.12, 2.0, 0.12, lx, y + 1.0, zm + dz, C.wood);
          g.pyramid(1.9, 0.6, 2.1, lx, y + 2.0, zm, C.roof);
        });
      }
    } else if (bld.kind !== 'barn') {
      // Vegetable rows.
      for (let i = -1; i <= 1; i++) {
        const lz = zm + i * 1.0;
        if (!free(hw * 0.4, lz)) continue;
        f.box(3.6, 0.12, 0.5, hw * 0.4, yAt(hw * 0.4, lz) + 0.04, lz, C.soil);
        f.box(3.2, 0.3, 0.22, hw * 0.4, yAt(hw * 0.4, lz) + 0.2, lz, C.leafB);
      }
    }
    // Woodpile against the wall, and a fruit tree by the yard.
    if (free(-bld.w / 2 - 1, 0)) {
      const wy = yAt(-bld.w / 2 - 0.6, 0);
      const wl = Math.min(3, bld.d * 0.6);
      authored(f, 'woodpile', -bld.w / 2 - 0.6, wy, 0, Math.PI / 2, wl / 2.2, 1, (g) => g.box(0.9, 1.0, wl, -bld.w / 2 - 0.6, wy + 0.5, 0, C.woodLight));
    }
    const tz = z1 + sgn * 2.5;
    if (hash(bld.x, bld.z, 44) < 0.6 && free(hw, tz)) {
      const y = yAt(hw, tz);
      const r = 1.8 + hash(bld.x, bld.z, 45);
      tree(f, hw, y, tz, r, 2.2, C.leafA, 'yard');
    }
  }
}

/** Telegraph poles along the country roads (not in towns, water or on bridges). */
function telegraph(tiles: Tiles, t: Terrain, ground: Ground3): void {
  const towns = t.def.towns;
  for (const road of t.def.roads) {
    let carry = 0;
    for (let s = 0; s < road.length - 1; s++) {
      const a = road[s];
      const c = road[s + 1];
      const len = Math.hypot(c.x - a.x, c.z - a.z);
      if (len < 1) continue;
      const dx = (c.x - a.x) / len;
      const dz = (c.z - a.z) / len;
      for (let d = carry; d < len; d += 48) {
        carry = d + 48 - len;
        const x = a.x + dx * d - dz * 7;
        const z = a.z + dz * d + dx * 7;
        if (!t.inBounds(x, z) || towns.some((tw) => Math.hypot(tw.x - x, tw.z - z) < tw.r + 15)) continue;
        const gr = t.groundAt(x, z);
        if (gr === Ground.Water || gr === Ground.Ford || gr === Ground.Road || t.buildingH(x, z) > 0) continue;
        // Local +x along the road: the cross-arm (local z) stands across it.
        const f = frameAt(tiles.at(x, z), x, z, yawTo(dx, dz));
        const y = ground(x, z);
        f.cyl(0.13, 0.17, 7.6, 5, 0, y + 3.8, 0, C.pole);
        f.box(0.14, 0.14, 1.8, 0, y + 7.0, 0, C.pole);
        for (const zz of [-0.75, -0.25, 0.25, 0.75]) f.cyl(0.06, 0.06, 0.22, 4, 0, y + 7.2, zz, C.insulator);
      }
    }
  }
}

/** Places everything again (same terrain, same result), for a 4.x fallback asked for after its release. */
let placeAgain: (() => void) | null = null;

/** The renderer goes: let go of the match's ground, trees and props. */
export function forgetTown(): void {
  placeAgain = null;
  lastTrees = { points: [], tiles: new Map() };
  lastProps = { records: [], tiles: new Map() };
}

/** The 4.x tiles of the town trees or props, placed again if they were released. */
export function fallbackTiles(which: 'trees' | 'props'): ReadonlyMap<string, GeoBuilder> {
  const now = (): ReadonlyMap<string, GeoBuilder> => (which === 'trees' ? lastTrees : lastProps).tiles;
  if (now().size === 0) placeAgain?.();
  return now();
}

/**
 * Drop the 4.x tiles once their meshes are built. Every vertex sits in them as plain numbers:
 * kept for the whole match they were 150 MB on a medium map and 460 MB on Two Wings Plain.
 */
export function releaseFallbackTiles(): void {
  lastTrees = { points: lastTrees.points, tiles: new Map() };
  lastProps = { records: lastProps.records, tiles: new Map() };
}

/** Tile key shared with the settlements' landmark meshes (900 m tiles). */
export function tileKey(x: number, z: number): string {
  return `${Math.floor(x / TILE)},${Math.floor(z / TILE)}`;
}

/**
 * Town and roadside detail per tile. By default 900 m tiles, which settlements fold into each
 * tile's landmark mesh (a second, detailed variant of that mesh, no extra draw call); Phase 1a
 * passes smaller tiles and settlements draw them as separate, finely culled meshes.
 */
export function buildTownProps(t: Terrain, grids: readonly TownGrid[], ground: Ground3, tile = TILE): Map<string, GeoBuilder> {
  const tiles = new Tiles(tile);
  treeTiles = new Tiles(tile);
  treePoints = [];
  railSegs = (t.def.rails ?? []).flatMap((l) => l.pts.slice(1).flatMap((p, k) => [l.pts[k].x, l.pts[k].z, p.x, p.z]));
  propTiles = new Tiles(tile);
  propRecords = [];
  for (const g of grids) gridTown(tiles, t, g, ground);
  for (const town of t.def.towns) {
    const kind = town.kind ?? (town.buildings > 40 ? 'town' : 'village');
    if (kind !== 'village') continue;
    const bs = t.buildings.filter((b) => Math.hypot(b.x - town.x, b.z - town.z) < town.r + 12);
    village(tiles, t, town, bs, ground);
  }
  roadsideProps(tiles, t, ground);
  // 5.1: orchards behind the countryside farmsteads (farmProps.ts).
  for (const o of orchardTrees(t)) tree(frameAt(tiles.at(o.x, o.z), o.x, o.z, 0), 0, ground(o.x, o.z), 0, o.r, 2.0, C.leafB, 'fruit');
  telegraph(tiles, t, ground);
  lastTrees = { points: treePoints, tiles: treeTiles.map };
  lastProps = { records: propRecords, tiles: propTiles.map };
  placeAgain = () => void buildTownProps(t, grids, ground, tile);
  treeTiles = null;
  treePoints = [];
  propTiles = null;
  propRecords = [];
  return tiles.map;
}
