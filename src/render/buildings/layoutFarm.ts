import { ruralSite } from '../../sim/countryside';
import type { Building } from '../../sim/terrain';
import { lookOf, rand, roofTypeOf, type Archetype, type BuildingLook, type RoofType } from './look';

/**
 * 5.1 farm palette for countryside buildings (sim countryside.ts): same modules, roofs and
 * materials as town houses, only the colour indices and roof forms differ. Farmhouses and rural
 * houses: limewash, white or grey render under clay or weathered roofs, gabled; barns and sheds:
 * timber-brown or grey walls under weathered or brown roofs, long gables (half-hips rarely).
 * Settlement buildings keep lookOf / roofTypeOf.
 */

/** WALL_COLORS indices: cream limewash, white, grey, sand (houses); rust timber, grey, ochre (barns). */
const HOUSE_WALLS = [0, 0, 6, 6, 2, 4] as const;
const BARN_WALLS = [7, 7, 2, 1] as const;
/** ROOF_COLORS indices: clay reds / browns and weathered grey-brown; barns lean to weathered. */
const HOUSE_ROOFS = [0, 2, 1, 5] as const;
const BARN_ROOFS = [5, 5, 1, 3] as const;
/** PAINT_COLORS indices: greens, brown, ox red. */
const FARM_PAINT = [0, 5, 2, 3] as const;

const pick = (list: readonly number[], r: number): number => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/** Palette of building `b`: the farm palette when it is a countryside building. */
export function buildingLook(seed: number, archetype: Archetype, b: Building): BuildingLook {
  if (!ruralSite(b) || (archetype !== 'house' && archetype !== 'barn')) return lookOf(seed, archetype, b);
  const barn = archetype === 'barn';
  const shut = rand(seed, 5);
  return {
    wall: pick(barn ? BARN_WALLS : HOUSE_WALLS, rand(seed, 1)),
    roof: pick(barn ? BARN_ROOFS : HOUSE_ROOFS, rand(seed, 3)),
    paint: pick(FARM_PAINT, rand(seed, 4)),
    closed: shut < 0.15 ? 0.9 : 0.2 + shut * 0.3,
  };
}

/** Roof form: countryside houses mostly gabled, barns long gables (a few half-hips). */
export function buildingRoof(seed: number, archetype: Archetype, b: Building): RoofType {
  if (!ruralSite(b) || (archetype !== 'house' && archetype !== 'barn')) return roofTypeOf(seed, archetype, b);
  const r = rand(seed, 40);
  return archetype === 'barn' ? (r < 0.15 ? 'hip' : 'gable') : r < 0.2 ? 'hip' : 'gable';
}
