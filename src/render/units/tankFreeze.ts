import { stepTankMotion, type TankMotion, type TankPose } from './tankArt';
import type { LodView } from './lod';

/**
 * Parked vehicles (5.0 Phase 4 stages 5-6): a tank, truck or gun that has not moved, traversed or
 * fired since last frame, under the same camera, keeps its instance slot (stage 6: persistent,
 * written once, nothing per frame but marking it seen); its wheel and spring step is skipped
 * while it stands. Anything that changes the instance wakes it in the same frame: a move,
 * a turn, a traverse, a shot (recoil), a slope change, the gun's setup or elevation, its colour,
 * a camera change (its level of detail may change), a clock rebase. Death and removal forget the
 * motion state, so a new vehicle with the same id starts awake.
 */

/** Pose fields the frozen instance was built from, in this order. */
const KEY = ['x', 'y', 'z', 'heading', 'pitch', 'roll', 'scale', 'turretRel', 'gunElev', 'setup'] as const;
/** Springs below this (rad, model m and per s) count as settled. */
const SETTLED = 1e-4;

/** What the freezer needs of a TankArt (a fake in the tests). */
export interface TankSink {
  readonly lodPpm: readonly number[];
  lodAt(view: LodView, x: number, y: number, z: number, prev: number): number;
  /** Write the instance; returns its index in level `lod`. */
  push(p: TankPose, m: TankMotion, lod: number): number;
  /** Keep instance i of level `lod` (pushed this frame) in a persistent slot. */
  keep(lod: number, i: number): unknown;
  /** Free a kept instance. */
  release(slots: unknown): void;
}

/** Per-vehicle frozen instance (kept on the TankMotion). */
export interface Frozen {
  /** The persistent slots (TankSink.keep) while frozen. */
  slots: unknown;
  readonly key: Float64Array;
  color: unknown;
  view: number;
  lod: number;
  ok: boolean;
  /** Last frame it was drawn (UnitArt frees kept vehicles not drawn this frame). */
  seen: number;
}

export function newFrozen(): Frozen {
  return { slots: null, key: new Float64Array(KEY.length), color: null, view: -1, lod: -1, ok: false, seen: -1 };
}

/** Kept and unchanged since it was kept: re-use its slot. */
function sameKey(f: Frozen, p: TankPose, view: number): boolean {
  return f.ok && samePose(f, p, view);
}

/**
 * The pose (and camera version, colour) equals the one recorded at the last draw. Unrolled (this
 * runs for every drawn vehicle every frame): same order as KEY.
 */
function samePose(f: Frozen, p: TankPose, view: number): boolean {
  if (f.view !== view || f.color !== p.color || p.recoil !== 0) return false;
  const k = f.key;
  return k[0] === p.x && k[1] === p.y && k[2] === p.z && k[3] === p.heading && k[4] === p.pitch && k[5] === p.roll
    && k[6] === p.scale && k[7] === p.turretRel && k[8] === p.gunElev && k[9] === p.setup;
}

/** Standing still since last frame, not firing, springs settled: nothing to step. */
function atRest(m: TankMotion, p: TankPose): boolean {
  return m.init && p.x === m.x && p.z === m.z && p.heading === m.heading && p.recoil === 0 && m.recoil === 0
    && Math.abs(m.pitchV) < SETTLED && Math.abs(m.heaveV) < SETTLED;
}

/**
 * Draw one vehicle this frame: re-append it if frozen and unchanged, else pick its level, step
 * its motion (unless it stands at rest or is at the coarsest level), push it, and freeze it when
 * it stands at rest. `view` is the camera version (UnitArt bumps it on any camera change).
 * Returns true when the frozen instance was reused. A vehicle is kept on the second of two
 * identical draws.
 */
export function drawVehicle(art: TankSink, m: TankMotion, f: Frozen, p: TankPose, lodView: LodView, view: number, dt: number, frame = 0): boolean {
  if (sameKey(f, p, view)) {
    f.seen = frame;
    return true;
  }
  // Woken: its kept slot goes at this frame's end, the fresh instance below replaces it.
  if (f.ok) unfreeze(art, f);
  m.lod = art.lodAt(lodView, p.x, p.y, p.z, m.lod);
  // Kept only when this draw repeats the last one (stage 7): a pose that changes every frame
  // (a traversing turret, a moving camera) never pays the keep / release churn.
  const repeat = samePose(f, p, view) && f.lod === m.lod;
  const rest = atRest(m, p);
  if (!rest && m.lod < art.lodPpm.length) stepTankMotion(m, p.x, p.z, p.heading, p.recoil, p.scale, dt);
  else {
    // At rest or a few pixels big: no wheel turn or spring worth stepping; keep the place so
    // motion picks up without a jump.
    m.x = p.x; m.z = p.z; m.heading = p.heading; m.recoil = p.recoil; m.init = true;
    if (rest) m.speed = 0;
  }
  const i = art.push(p, m, m.lod);
  f.ok = rest && repeat;
  f.seen = frame;
  if (f.ok) f.slots = art.keep(m.lod, i);
  for (let k = 0; k < KEY.length; k++) f.key[k] = p[KEY[k]];
  f.color = p.color;
  f.view = view;
  f.lod = m.lod;
  return false;
}

/** Free a frozen vehicle's slots (woken, gone from view, dead). */
export function unfreeze(art: TankSink, f: Frozen): void {
  if (f.ok && f.slots) art.release(f.slots);
  f.ok = false;
  f.slots = null;
}

/**
 * The frozen vehicles of one frame loop: any not drawn this frame (culled, hidden, dead, gone)
 * lose their slots at the frame's end, so a kept slot never outlives its vehicle's visibility.
 */
export class FrozenVehicles {
  private readonly frozen = new Map<Frozen, TankSink>();

  /** After drawVehicle: remember a vehicle that is (now) frozen. */
  track(f: Frozen, art: TankSink): void {
    if (f.ok) this.frozen.set(f, art);
  }

  /** Free one now (forget / death). */
  drop(f: Frozen): void {
    const art = this.frozen.get(f);
    if (art) unfreeze(art, f);
    this.frozen.delete(f);
  }

  /** Frame end: free every frozen vehicle not drawn in `frame`. */
  sweep(frame: number): void {
    // forEach, not for-of over entries: no [key, value] array per kept vehicle per frame (stage 12).
    this.frozen.forEach((art, f) => {
      if (f.ok && f.seen === frame) return;
      unfreeze(art, f);
      this.frozen.delete(f);
    });
  }

  get size(): number {
    return this.frozen.size;
  }
}
