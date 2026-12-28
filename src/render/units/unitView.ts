import type * as THREE from 'three';
import type { ModelSpec } from '../unitModels';
import type { Trail } from '../soldierMotion';
import type { SquadLay } from './squadCover';
import type { Slot } from './slotRegion';

/** Per-unit render state (no Three.js objects — everything is drawn through shared batches). */
export interface UnitView {
  readonly id: number;
  /** Sim unit type (the authored-asset lookup key). */
  readonly unitType: string;
  readonly spec: ModelSpec;
  readonly color: THREE.Color;
  members: number;
  x: number;
  y: number;
  z: number;
  /** Rendered hull/squad heading, interpolated from hFrom to the latest sim heading. */
  heading: number;
  hFrom: number;
  /** Rendered turret world yaw and where its interpolation started. */
  turretYaw: number;
  tFrom: number;
  /** Sim tick of the last heading sample (a new tick restarts the interpolation). */
  tick: number;
  turretRel: number;
  /** Rendered hull pitch (nose up) and roll (right side up), eased toward the ground's. */
  pitch: number;
  roll: number;
  /** Tilt has been initialised (first sighting snaps instead of easing). */
  tilted: boolean;
  /** Gun recoil 0..1 (kicked by a big muzzle flash, springs back). */
  recoil: number;
  /** Missile truck: how far its missile stands up (0 lying .. 1 upright). */
  raise: number;
  /** Not hidden by fog this frame. */
  visible: boolean;
  /** Inside the camera frustum this frame. */
  onScreen: boolean;
  seen: number;
  /** Crew: personal yaw jitter (x of each pair). */
  readonly offs: Float32Array;
  laidOut: boolean;
  /** Squad: local formation slots (forward, right); crew: turret-space slots. */
  readonly goal: Float32Array;
  /** Per-soldier locomotion state (soldierMotion SOL_STRIDE floats each). */
  readonly sol: Float32Array;
  /** Squad slots ordered front to back (one pass along the trail). */
  readonly order: Uint8Array;
  /** Squad marching path (slots behind the leader follow it). */
  readonly trail: Trail | null;
  /** Soldiers were drawn last frame (otherwise they snap to their slots on sight). */
  drawn: boolean;
  /** Seconds since the squad last moved (debounces one-tick stops at waypoints). */
  still: number;
  /** Smoothed squad ground speed (m/s). */
  spd: number;
  pattern: string;
  patternN: number;
  /** Men the places were made for. */
  patternMen: number;
  patternFace: number;
  settled: boolean;
  /** The place a squad has taken in a fight (squadCover.takePlace); null: it has none. */
  lay: SquadLay | null;
  /** Cached soldier matrices for static squads (and their ground heights, for the blobs). */
  readonly cache: Float32Array;
  readonly cacheGround: Float32Array;
  readonly cacheKneel: Uint8Array;
  cacheN: number;
  cacheSit: string;
  cacheX: number;
  cacheZ: number;
  cacheFace: number;
  /** 5.1: the tight-layout weight (squadTight.ts tightWeight) the cache was written with. */
  cacheSpread: number;
  /** 5.1: the trench bay a halted squad stands in (units/trenchView.ts cachedBay record). */
  readonly bay: Float64Array;
  /** Stage 12: the stamp this unit was last drawn with (null: never / stamps off). */
  stamp: Float64Array | null;
  /** Stage 12: everything of it is in kept slots and its stamp held: skippable. */
  keptOk: boolean;
  /** Stage 12: per soldier (x, z, ground height) of the last ground read (NaN: none), so still soldiers do not re-read it. */
  groundAt: Float64Array;
  /**
   * Stage 12: the unit's last ground read, reused while it has not moved: [x, z, heading, kind
   * (1 tilted rest / 2 flat), y, pitch, roll, blob heading, blob normal x, y, z, blob y].
   */
  groundCache: Float64Array;
  /** Stage 12: the alpha interpolateFacing last ran with (a paused frame repeats it: skipped). */
  facingAlpha: number;
  /** The sim heading and turret interpolateFacing last ran toward (with facingAlpha: its inputs). */
  facingH: number;
  facingT: number;
  /** Seconds since the last full update (Variant A): the next one steps the men over all of it. */
  spreadDt: number;
  /** The squad's heading at its last full update (Variant A: a turn since forces a full one). */
  spreadHeading: number;
  /** Stage 12: UnitArt.viewStamp when `stamp` was written (its level, stamp[27], is reused while the view and place hold). */
  stampView: number;
  /** Stage 12: its contact blobs in persistent slots while it is skippable. */
  blobSlots: Slot[] | null;
  /** Motorized infantry riding its trucks (drawn as a two-truck column). */
  mounted: boolean;
  /** Trailing truck of the column: x, z, heading (allocated on first mount). */
  convoy: Float32Array | null;
  /** Getting on its trucks: 0 on foot, 1 all aboard (convoy.stepRide). */
  ride: number;
}

/**
 * Stage 12 (allocation): fields rewritten every frame must not stay V8 "const" fields. A const
 * double field that is re-stored with an equal value (a paused or still unit) allocates a heap
 * number per store; one store of a different value turns the field mutable for the shared map
 * (an in-place double box from then on). Done once per view at creation; values are restored.
 * Evidence: Node only (.probe/units/allocbench.ts, EXP field writes: 8 B -> 0.3 B per write for x, z,
 * heading, spd, still; 2026-12-09). No browser measurement yet: delete this if a browser heap
 * re-profile (CDP sampling, units' share) shows no gain without it.
 */
export function markMutable(v: UnitView): void {
  const { x, y, z, heading, hFrom, turretYaw, tFrom, turretRel, pitch, roll, recoil, raise, still, spd } = v;
  v.x = -1.5; v.y = -1.5; v.z = -1.5; v.heading = -1.5; v.hFrom = -1.5; v.turretYaw = -1.5; v.tFrom = -1.5;
  v.turretRel = -1.5; v.pitch = -1.5; v.roll = -1.5; v.recoil = -1.5; v.raise = -1.5; v.still = -1.5; v.spd = -1.5;
  v.x = x; v.y = y; v.z = z; v.heading = heading; v.hFrom = hFrom; v.turretYaw = turretYaw; v.tFrom = tFrom;
  v.turretRel = turretRel; v.pitch = pitch; v.roll = roll; v.recoil = recoil; v.raise = raise; v.still = still; v.spd = spd;
}
