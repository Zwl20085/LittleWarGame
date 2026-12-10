import * as THREE from 'three';
import type { Unit } from '../../sim/types';
import type { World } from '../../sim/world';

/** What picking needs of a unit view (moved out of unitViews.ts unchanged, 5.0 Phase 4). */
export interface PickView {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly visible: boolean;
  readonly spec: { readonly top: number };
}

/** Screen-space pick of the nearest unit (ground point or counter point) to an NDC point. */
export function pickUnit(views: ReadonlyMap<number, PickView>, world: World, ndc: THREE.Vector2, camera: THREE.Camera, maxPx: number, viewport: { w: number; h: number }, filter: (u: Unit) => boolean): Unit | null {
  let best: Unit | null = null;
  let bd = maxPx;
  const v3 = new THREE.Vector3();
  for (const [id, v] of views) {
    const u = world.units.get(id);
    if (!u || !v.visible || !filter(u)) continue;
    for (const dy of [0, v.spec.top]) {
      v3.set(v.x, v.y + dy, v.z).project(camera);
      // Outside the depth range (perspective: behind the camera, where x / y flip): not on screen.
      if (v3.z < -1 || v3.z > 1) continue;
      const d = Math.hypot(((v3.x - ndc.x) * viewport.w) / 2, ((v3.y - ndc.y) * viewport.h) / 2);
      if (d < bd) {
        bd = d;
        best = u;
      }
    }
  }
  return best;
}

/** Units whose ground position projects inside a screen rectangle (NDC). */
export function unitsInRect(views: ReadonlyMap<number, PickView>, world: World, a: THREE.Vector2, b: THREE.Vector2, camera: THREE.Camera, filter: (u: Unit) => boolean): Unit[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  const out: Unit[] = [];
  const v3 = new THREE.Vector3();
  for (const [id, v] of views) {
    const u = world.units.get(id);
    if (!u || !filter(u)) continue;
    v3.set(v.x, v.y, v.z).project(camera);
    if (v3.z < -1 || v3.z > 1) continue;
    if (v3.x >= x0 && v3.x <= x1 && v3.y >= y0 && v3.y <= y1) out.push(u);
  }
  return out;
}
