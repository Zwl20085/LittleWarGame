/**
 * Per-instance level of detail by on-screen pixels per metre (5.0 Phase 4). With the perspective
 * camera the scale falls off with distance, so a unit in the foreground of a close shot and one
 * at the horizon get different levels in the same frame. Pure functions; the frame's camera
 * state lives in LodView.
 */

/** Hysteresis: a level is left only when the scale is this fraction past its threshold. */
export const LOD_HYSTERESIS = 0.12;

export interface LodView {
  /** Camera position (world m). */
  x: number;
  y: number;
  z: number;
  /** Perspective: ppm × distance (constant along the view); orthographic: the ppm itself. */
  k: number;
  perspective: boolean;
  /** Camera distance to its target (m): the scale of "a real move". */
  dist: number;
}

export function newLodView(): LodView {
  return { x: 0, y: 0, z: 0, k: 1, perspective: true, dist: 1 };
}

/**
 * Fill `out` from the camera: `ppmCentre` is the renderer's pixels per metre at the view
 * target, `targetDist` the camera's distance to it.
 */
export function setLodView(out: LodView, camX: number, camY: number, camZ: number, ppmCentre: number, targetDist: number, perspective: boolean): LodView {
  out.x = camX;
  out.y = camY;
  out.z = camZ;
  out.perspective = perspective;
  out.dist = targetDist;
  out.k = perspective ? ppmCentre * Math.max(1e-3, targetDist) : ppmCentre;
  return out;
}

/** Pixels per metre at a world point. */
export function ppmAt(view: LodView, x: number, y: number, z: number): number {
  if (!view.perspective) return view.k;
  // sqrt, not Math.hypot (V8 boxes hypot's result: per-unit garbage; units stage 12).
  const dx = x - view.x; const dy = y - view.y; const dz = z - view.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return view.k / Math.max(1e-3, d);
}

/**
 * Level for an instance at `ppm` given descending thresholds (level i is used above
 * thresholds[i]; the last level below them all). `prev` (the level last frame, or -1) adds
 * hysteresis so a unit hovering at a boundary does not flicker between models.
 */
export function pickLod(ppm: number, thresholds: readonly number[], prev = -1): number {
  let lod = thresholds.length;
  for (let i = 0; i < thresholds.length; i++) {
    if (ppm > thresholds[i]) {
      lod = i;
      break;
    }
  }
  if (prev < 0 || prev === lod || prev > thresholds.length) return lod;
  // Moving to a coarser level (zooming out): stay until clearly below the boundary.
  if (lod > prev) return ppm > thresholds[prev] * (1 - LOD_HYSTERESIS) ? prev : lod;
  // Moving to a finer level (zooming in): switch only when clearly above it.
  return ppm < thresholds[lod] * (1 + LOD_HYSTERESIS) ? Math.min(prev, lod + 1) : lod;
}

/**
 * Has the camera moved enough since `at` to matter for levels of detail (or for re-deriving a
 * parked vehicle)? A move of more than `frac` of the camera distance, or a scale change of more
 * than `frac`, or a projection change. The rig's easing never quite stops, so exact equality
 * would never hold (stage 5).
 */
export function viewChanged(at: LodView, now: LodView, frac: number): boolean {
  if (at.perspective !== now.perspective) return true;
  if (Math.abs(now.k - at.k) > frac * Math.max(1e-6, Math.abs(at.k))) return true;
  const ex = now.x - at.x; const ey = now.y - at.y; const ez = now.z - at.z;
  const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
  return d > frac * Math.max(1e-3, now.dist);
}

export function copyLodView(from: LodView, to: LodView): LodView {
  to.x = from.x; to.y = from.y; to.z = from.z; to.k = from.k; to.perspective = from.perspective; to.dist = from.dist;
  return to;
}
