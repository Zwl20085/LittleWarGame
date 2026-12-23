import * as THREE from 'three';
import { distanceForView, fovForZoom, type CameraRig } from '../camera';
import { DOF, maxCocFor, sharpBand } from './postSettings';

/** Per-frame view state the post chain needs from the renderer. */
export interface PostView {
  /** CSS pixels per metre at the target (zoom band). */
  ppm: number;
  /** Focus distance (m along the view axis) of the depth of field: the camera rig's target. */
  focus: number;
  /** Added to view depths before the CoC (orthographic camera: maps onto the perspective distance). */
  depthOffset: number;
  /** Relative depth band kept fully sharp (covers `DOF.sharpScreenFraction` of the screen). */
  focusBand: number;
  /** Largest circle of confusion (full-resolution px) at this zoom. */
  maxCoc: number;
  /** Depth of field on (player setting, high tier). */
  dof: boolean;
  /** Ambient occlusion on (player setting; high and medium tiers). */
  ao: boolean;
}

export function newPostView(): PostView {
  return { ppm: 0, focus: 1, depthOffset: 0, focusBand: DOF.minFocusBand, maxCoc: DOF.maxCocPx, dof: true, ao: true };
}

const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hit = new THREE.Vector3();
const fwd = new THREE.Vector3();

/** View depth (m along the camera axis) of the target-height ground under screen row `ndcY`; NaN on a miss. */
function groundDepthAt(rig: CameraRig, ndcY: number): number {
  const cam = rig.camera;
  ndc.set(0, ndcY);
  ray.setFromCamera(ndc, cam);
  plane.constant = -rig.target.y;
  if (!ray.ray.intersectPlane(plane, hit)) return Number.NaN;
  cam.getWorldDirection(fwd);
  return hit.sub(cam.position).dot(fwd);
}

/**
 * Fill `v` for this frame. Focus is the rig's target distance. The orthographic camera sits
 * 4.5 km out, where relative depth differences vanish, so its depths are shifted onto the
 * distance the perspective camera would have at this zoom (same blur in both projections). The
 * sharp band is fitted to the ground depths at the top and bottom of the sharp screen fraction.
 */
export function fillPostView(v: PostView, rig: CameraRig, ppm: number, dof: boolean, ao = true): PostView {
  v.ppm = ppm;
  v.dof = dof;
  v.ao = ao;
  if (rig.isPerspective) {
    v.focus = rig.distance;
    v.depthOffset = 0;
  } else {
    v.focus = distanceForView(rig.halfHeight, fovForZoom(rig.zoom, rig.minZoom));
    v.depthOffset = v.focus - rig.distance;
  }
  const f = DOF.sharpScreenFraction;
  v.focusBand = sharpBand(v.focus, groundDepthAt(rig, f) + v.depthOffset, groundDepthAt(rig, -f) + v.depthOffset);
  v.maxCoc = maxCocFor(rig.zoom);
  return v;
}
