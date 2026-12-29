import type * as THREE from 'three';
import type { V2 } from '../sim/vec';

/** What ray-to-ground picking reads from the terrain. */
export interface PickTerrain {
  readonly maxHeight: number;
  /** The ground, or the water that covers it. */
  surfaceAt(x: number, z: number): number;
  inBounds(x: number, z: number): boolean;
}

/**
 * First hit of a ray with the ground or the water over it (VISUAL_UX §3.2 — no screen-ratio mapping): march in
 * 1.5 m steps through the slab between the highest terrain and 5 m below sea level, then bisect
 * the crossing 12 times (~0.4 mm). Works for any projection: the ray carries its own origin
 * (the camera for perspective, the near plane for orthographic). Null when it misses the table.
 */
export function rayToGround(ray: THREE.Ray, t: PickTerrain): V2 | null {
  const { origin: o, direction: d } = ray;
  if (d.y >= -1e-4) return null;
  const top = t.maxHeight + 5;
  let s0 = Math.max(0, (o.y - top) / -d.y);
  const s1 = (o.y + 5) / -d.y;
  const step = 1.5;
  const above = (s: number): boolean => o.y + d.y * s > t.surfaceAt(o.x + d.x * s, o.z + d.z * s);
  for (let s = s0; s <= s1; s += step) {
    if (above(s)) {
      s0 = s;
      continue;
    }
    let lo = s0;
    let hi = s;
    for (let k = 0; k < 12; k++) {
      const mid = (lo + hi) / 2;
      if (above(mid)) lo = mid;
      else hi = mid;
    }
    const x = o.x + d.x * hi;
    const z = o.z + d.z * hi;
    return t.inBounds(x, z) ? { x, z } : null;
  }
  return null;
}
