import * as THREE from 'three';
import type { Building } from '../../sim/terrain';
import { rand, type Archetype, type BuildingLook, type DamageState, type RoofType } from './look';

/**
 * Shared pieces of the building assembly (5.0 Phase 5): kit dimensions, the module emitter, wall
 * faces and bays, storey rows and the plan types. Module frame (three.js, after the glTF export):
 * walls face +Z with X along the facade; the roof ridge runs along X; heights from the origin.
 */

/** Height of the walls above the 4.x base (the 4.x base sat 0.5 m below the ground). */
export const BASE_DROP = 0.1;
export const OLD_DROP = 0.5;
/** No chimney (shell parameter). */
export const NO_CHIMNEY = 1e4;

export interface TownDims {
  readonly bay: number; readonly storey: number; readonly plinth: number;
  readonly roofDepth: number; readonly roofRise: number; readonly chimneyTop: number;
  readonly blockBay: number; readonly blockStorey: number; readonly blockPlinth: number; readonly blockGround: number;
  readonly cornice: number; readonly dormerSlope: number;
  readonly parapet: number; readonly mansardBreak: number; readonly mansardInset: number; readonly ruinHeight: number;
}

export interface FactoryDims {
  readonly bay: number; readonly height: number; readonly tooth: number; readonly toothDepth: number; readonly toothRise: number; readonly chimney: number;
}

export interface LandmarkDims {
  readonly churchBay: number; readonly churchWall: number; readonly towerSide: number; readonly towerBase: number;
  readonly belfry: number; readonly spire: number; readonly barnBay: number; readonly barnWall: number;
}

/** Every kit's dimensions; factory and landmark kits may be missing (their kinds stay 4.x). */
export interface KitDimsSet {
  readonly town: TownDims;
  readonly factory: FactoryDims | null;
  readonly landmark: LandmarkDims | null;
}

const TOWN_KEYS = ['bay', 'storey', 'plinth', 'roofDepth', 'roofRise', 'chimneyTop', 'blockBay', 'blockStorey', 'blockPlinth', 'blockGround', 'cornice', 'dormerSlope', 'parapet', 'mansardBreak', 'mansardInset', 'ruinHeight'] as const;
const FACTORY_KEYS = ['bay', 'height', 'tooth', 'toothDepth', 'toothRise', 'chimney'] as const;
const LANDMARK_KEYS = ['churchBay', 'churchWall', 'towerSide', 'towerBase', 'belfry', 'spire', 'barnBay', 'barnWall'] as const;

function readDims<K extends string>(d: Readonly<Record<string, number>>, keys: readonly K[], what: string): Record<K, number> {
  const out = {} as Record<K, number>;
  for (const k of keys) {
    const v = d[k];
    if (typeof v !== 'number' || !(v > 0)) throw new Error(`${what}.dims.${k}: missing or not positive`);
    out[k] = v;
  }
  return out;
}

export function townDims(d: Readonly<Record<string, number>>): TownDims {
  return readDims(d, TOWN_KEYS, 'town');
}

export function factoryDims(d: Readonly<Record<string, number>>): FactoryDims {
  return readDims(d, FACTORY_KEYS, 'factory');
}

export function landmarkDims(d: Readonly<Record<string, number>>): LandmarkDims {
  return readDims(d, LANDMARK_KEYS, 'landmark');
}

/** Validate a kit set (throws naming the missing dimension). */
export function kitDims(town: Readonly<Record<string, number>>, factory?: Readonly<Record<string, number>> | null, landmark?: Readonly<Record<string, number>> | null): KitDimsSet {
  return { town: townDims(town), factory: factory ? factoryDims(factory) : null, landmark: landmark ? landmarkDims(landmark) : null };
}

/** Module instances of one building: per module name, matrices (16 floats each) and variant codes. */
export interface ModuleRuns {
  readonly matrices: number[];
  readonly sets: number[];
}

/** Far-shell instance parameters (shells.ts reads them as vec4 attributes). */
export interface ShellParams {
  /** w, d, wall height H, roof rise (factory: tooth rise; church: nave wall height in H). */
  readonly dim: [number, number, number, number];
  /** groundTop, storeyH, upperTop, front door bay (-1 none); church: tower side, tower top, spire, -. */
  readonly row: [number, number, number, number];
  /** front bays, side bays, back door bay (-1 none), side-window key (0..4). */
  readonly bay: [number, number, number, number];
  /** Chimneys (x1, z1, x2, z2) local m, NO_CHIMNEY = none; factory: (x, z, top above base, radius). */
  readonly chim: [number, number, number, number];
  /** Shell kit code (SHELL_KIT), roof code (ROOF_CODE), parapet height, 0. */
  readonly type: [number, number, number, number];
}

/** Shell kit codes (shellShader.ts picks the cards with them). */
export const SHELL_KIT = { house: 0, block: 1, factory: 2, ruinTown: 3, ruinFactory: 4, tower: 5, church: 6, barn: 7 } as const;
export const ROOF_CODE: Readonly<Record<RoofType, number>> = { gable: 0, hip: 1, mansard: 2, flat: 3 };

export interface BuildingPlan {
  readonly archetype: Archetype;
  readonly state: DamageState;
  readonly roof: RoofType;
  readonly look: BuildingLook;
  readonly seed: number;
  /** World position of the module frame origin (building centre at the wall base). */
  readonly base: THREE.Vector3;
  /** Rotation about +Y of the building frame (the 4.x drawing's `b.rot`). */
  readonly yaw: number;
  readonly modules: Map<string, ModuleRuns>;
  readonly shell: ShellParams;
}

export interface PlanInput {
  readonly b: Building;
  /** Ground height at the building centre (the 4.x base was this minus 0.5). */
  readonly ground: number;
  readonly archetype: Archetype;
  readonly state: DamageState;
  readonly seed: number;
  /** Roof form override (tests, labs); otherwise from the seed. */
  readonly roof?: RoofType;
}

/** Rows of a rendered wall: ground storey (with plinth), uppers, and a band or cornice to the eaves. */
export interface Rows {
  readonly storeys: number;
  readonly groundTop: number;
  readonly storeyH: number;
  readonly upperTop: number;
}

export function houseRows(H: number, t: TownDims): Rows {
  const n = Math.max(1, Math.round((H - t.plinth) / t.storey));
  let s = (H - t.plinth) / n;
  if (s > 3.3) s = 3.3;
  return { storeys: n, groundTop: t.plinth + s, storeyH: s, upperTop: t.plinth + n * s };
}

/** Apartment block and tower: a tall ground storey, uppers, a cornice band at the top. */
export function blockRows(H: number, t: TownDims): Rows {
  const ground = t.blockPlinth + t.blockGround;
  const rest = Math.max(0, H - ground - t.cornice);
  const n = Math.max(0, Math.round(rest / t.blockStorey));
  const s = n > 0 ? rest / n : 0;
  return { storeys: n + 1, groundTop: ground, storeyH: s, upperTop: ground + n * s };
}

/** Roof rise: 32-60 % of the depth for houses (pitch 33-50 degrees), steeper mansards. */
export function roofRise(b: Building, seed: number, archetype: Archetype, roof: RoofType): number {
  if (roof === 'flat') return 0;
  // (a tower's roof stays one storey high whatever its depth: more read as a tent on the facade)
  if (archetype === 'tower') return Math.min(b.w, b.d) * ((roof === 'mansard' ? 0.34 : 0.24) + rand(seed, 10) * 0.08);
  if (roof === 'mansard') return b.d * (0.5 + rand(seed, 10) * 0.1);
  if (archetype === 'block') return Math.min(b.w, b.d) * (0.38 + rand(seed, 10) * 0.16);
  return b.d * (0.32 + rand(seed, 10) * 0.28);
}

/** Wall height above the new base so the eaves stay where the 4.x walls ended. */
export function wallHeight(b: Building): number {
  return b.h - (OLD_DROP - BASE_DROP);
}

const _l = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/** Collects module instances in the building frame. */
export class Emitter {
  readonly modules = new Map<string, ModuleRuns>();
  /** `on` false: shell parameters only (no module instances). */
  constructor(private readonly frame: THREE.Matrix4, readonly on = true) {}
  add(module: string, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, set = 0): void {
    if (!this.on) return;
    _q.setFromAxisAngle(_up, yaw);
    _l.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    _l.premultiply(this.frame);
    let r = this.modules.get(module);
    if (!r) this.modules.set(module, (r = { matrices: [], sets: [] }));
    for (let i = 0; i < 16; i++) r.matrices.push(_l.elements[i]);
    r.sets.push(set);
  }
}

/** World frame of a building: centre at the wall base, rotated as the 4.x drawing. */
export function frameOf(inp: PlanInput): THREE.Matrix4 {
  _q.setFromAxisAngle(_up, inp.b.rot);
  return new THREE.Matrix4().compose(_p.set(inp.b.x, inp.ground - BASE_DROP, inp.b.z), _q, _s.set(1, 1, 1));
}

/** A wall face: length, bay count, and the transform of a point `u` along it (left to right from outside). */
export interface Face {
  readonly index: number;
  readonly len: number;
  readonly n: number;
  at(u: number): [number, number, number];
}

/** The four faces of a w x d footprint (front +z, back -z, right +x, left -x), bays near `bw`. */
export function faces(w: number, d: number, bw: number, bwSide = bw): Face[] {
  const nf = Math.max(1, Math.round(w / bw));
  const ns = Math.max(1, Math.round(d / bwSide));
  return [
    { index: 0, len: w, n: nf, at: (u) => [u, d / 2, 0] },
    { index: 1, len: w, n: nf, at: (u) => [-u, -d / 2, Math.PI] },
    { index: 2, len: d, n: ns, at: (u) => [w / 2, -u, Math.PI / 2] },
    { index: 3, len: d, n: ns, at: (u) => [-w / 2, u, -Math.PI / 2] },
  ];
}

export function eachBay(f: Face, fn: (bay: number, x: number, z: number, yaw: number, bw: number) => void): void {
  const bw = f.len / f.n;
  for (let i = 0; i < f.n; i++) {
    const [x, z, yaw] = f.at(-f.len / 2 + (i + 0.5) * bw);
    fn(i, x, z, yaw, bw);
  }
}

/** Seeded door bay of a face with n bays: the middle for odd n, else one of the two middles. */
export function doorBay(n: number, seed: number, k: number): number {
  return n % 2 === 1 ? (n - 1) / 2 : n / 2 - (rand(seed, k) < 0.5 ? 1 : 0);
}

/** What the roof and ruin planners need of a building being assembled. */
export interface Ctx {
  readonly e: Emitter;
  readonly inp: PlanInput;
  readonly dims: KitDimsSet;
  readonly look: BuildingLook;
  readonly roof: RoofType;
}
