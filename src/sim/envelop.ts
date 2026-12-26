import { hostileMask } from './spatial';
import type { Faction, Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

export function inPoly(p: V2, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** The enemy combat units `f` knows of inside the ring. */
export function trappedIn(world: World, f: Faction, ring: readonly V2[]): Unit[] {
  if (ring.length < 3) return [];
  const cx = ring.reduce((a, p) => a + p.x, 0) / ring.length;
  const cz = ring.reduce((a, p) => a + p.z, 0) / ring.length;
  const r = Math.max(...ring.map((p) => Math.hypot(p.x - cx, p.z - cz))) + 10;
  const out: Unit[] = [];
  for (const e of world.spatial.queryOwners(cx, cz, r, hostileMask(world, f.id))) if (e.hp > 0 && e.primary !== null && !e.fixed && world.knows(f.id, e) && inPoly(e.pos, ring)) out.push(e);
  return out;
}
