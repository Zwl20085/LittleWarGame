import type { Faction, Zone } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Match radius for "the same line again" (a re-issued Fortify order binds the existing zone). */
const ZONE_SAME_M = 40;
/** Shortest line that counts as a zone (works are laid every ~55 m). */
const ZONE_MIN_M = 60;

/**
 * Register a line a–b as a permanent fortified zone (a drawn Fortify directive). Same line again: the zone that is there.
 */
export function addZoneLine(world: World, f: Faction, a: V2, b: V2, name = ''): Zone | null {
  // A zone needs a real line to lay works along (a point order resolved on the capital gave a == b).
  if (dist(a, b) < ZONE_MIN_M) return null;
  const same = f.zones.find((z) => !z.cancelled && ((dist(z.a, a) < ZONE_SAME_M && dist(z.b, b) < ZONE_SAME_M) || (dist(z.a, b) < ZONE_SAME_M && dist(z.b, a) < ZONE_SAME_M)));
  if (same) return same;
  const z: Zone = { id: f.zoneSeq++, a: { ...a }, b: { ...b }, createdAt: world.time, cancelled: false };
  f.zones = [...f.zones, z];
  world.note(f.id, 'log.zonePlanned', { point: name || nearestPlaceId(world, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }) }, 'info');
  return z;
}

function nearestPlaceId(world: World, p: V2): string {
  let best = '';
  let bd = Infinity;
  for (const o of world.objectives) {
    const d = dist(o.pos, p);
    if (d < bd) { bd = d; best = o.id; }
  }
  return best;
}
