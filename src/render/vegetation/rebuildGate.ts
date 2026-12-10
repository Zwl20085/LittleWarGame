import * as THREE from 'three';
import { CULL_PAD, SPAN_MARGIN } from './lod';

/** Largest distance between two shaken poses per unit of amplitude (camera.ts: 1.5 per axis, both ends). */
const SHAKE_REACH = 1.5 * Math.SQRT2 * 2;
/** A pan may drift this share of the cull pad before the drawn cells must follow (frame-edge margin). */
const PAD_SHARE = 0.6;
/** Translation as a share of the target distance that keeps every cell's ppm within the span margin
 * (the nearest visible ground sits at ~0.6 x the target distance: 0.06 / 0.6 = SPAN_MARGIN). */
const MOVE_OF_DIST = 0.06;
/** Scale / projection change kept under the span margin. */
const SCALE_TOL = SPAN_MARGIN * 0.6;

/**
 * When the vegetation field rebuilds its levels and instance blocks (stage 10): only when an input
 * changed by a step that can change what is drawn. Inputs are the view and `dirty` (a new field, a
 * debug switch, a capture). Damage is not an input: it is written in place (VegField.damage + flush).
 *
 * The drawn set carries slack (stage 10, perceptual: a paced pan rebuilt every frame): cells are culled
 * against the frustum grown by CULL_PAD and each cell's level span is widened by SPAN_MARGIN on both
 * sides (vegField.ts), so the view may move PAD_SHARE of the pad, translate MOVE_OF_DIST of its distance,
 * turn until the far edge has swept that much, or change scale by SCALE_TOL, before anything visible
 * could be missing. The shader's per-plant fade decides what is actually seen, every frame. While the
 * view moves, at most one rebuild per `every` frames; dirty rebuilds at once; a still view never does.
 */
export class RebuildGate {
  private readonly pos = new THREE.Vector3(Infinity, 0, 0);
  private readonly quat = new THREE.Quaternion();
  private ppm = 0;
  private proj = 0;
  private since: number;
  /** Rebuilds so far (stats: rebuilds per second). */
  rebuilds = 0;

  constructor(private readonly every: number) {
    this.since = every;
  }

  /** `shake`: the rig's shake amplitude (camera.ts); a shaking camera is not a move. */
  frame(camera: THREE.Camera, ppm: number, dist: number, dirty: boolean, shake = 0): boolean {
    this.since++;
    if (!dirty && (this.since < this.every || !this.moved(camera, ppm, dist, shake))) return false;
    this.since = 0;
    this.pos.copy(camera.position);
    this.quat.copy(camera.quaternion);
    this.ppm = ppm;
    this.proj = camera.projectionMatrix.elements[5];
    this.rebuilds++;
    return true;
  }

  /** Whether the view left the slack of the last rebuild. */
  private moved(camera: THREE.Camera, ppm: number, dist: number, shake: number): boolean {
    const move = Math.min(MOVE_OF_DIST * dist, PAD_SHARE * CULL_PAD) + SHAKE_REACH * shake;
    const turn = Math.min(0.03, (PAD_SHARE * CULL_PAD) / (3 * Math.max(1, dist)));
    const d = Math.min(1, Math.abs(camera.quaternion.dot(this.quat)));
    const p = camera.projectionMatrix.elements[5];
    return camera.position.distanceTo(this.pos) > move
      || 2 * Math.acos(d) > turn
      || Math.abs(ppm / (this.ppm || 1) - 1) > SCALE_TOL
      || Math.abs(p / (this.proj || 1) - 1) > SCALE_TOL;
  }

  reset(): void {
    this.pos.set(Infinity, 0, 0);
  }

  /**
   * The next frame rebuilds from the exact current view, whatever the history (captures: the drawn cells,
   * levels and shadow casters then depend only on the camera, not on the pose of the last rebuild).
   */
  force(): void {
    this.since = this.every;
    this.reset();
  }
}
