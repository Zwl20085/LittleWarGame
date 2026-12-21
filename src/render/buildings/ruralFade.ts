import { ruralSite } from '../../sim/countryside';
import type { MapDef, TownDef } from '../../sim/mapdef';
import { isRoadside } from '../../sim/roadside';
import type { Building } from '../../sim/terrain';

/**
 * 5.1 far fade of the countryside buildings (owner: the whole-map view must not be peppered with
 * dots). Below RURAL_FADE_PPM[1] pixels per metre a rural building's far shell dissolves with the
 * levels' ordered dither, so the ground (its worn yard, the fields) shows through, and below
 * RURAL_FADE_PPM[0] it is not drawn. Village buildings fade the same way on a lower band
 * (VILLAGE_FADE_PPM), so a village stays a readable cluster further out and then leaves its worn
 * ground patch (Ground.Town) and its label to mark it; towns and cities keep their look at every
 * zoom. Pure.
 */

/** px/m: hidden below the first, fully drawn above the second. */
export const RURAL_FADE_PPM: readonly [number, number] = [0.45, 0.95];
/** px/m band of village-kind settlement buildings: whole down to 0.7, gone below 0.4 (the whole-map view at 2560x1440 rests at ~0.47 centre). */
export const VILLAGE_FADE_PPM: readonly [number, number] = [0.4, 0.7];

/** The settlement's layout kind, as terrain.ts layoutSettlement reads it (kind, else > 40 buildings = town). */
export function townKind(t: TownDef): NonNullable<TownDef['kind']> {
  return t.kind ?? (t.buildings > 40 ? 'town' : 'village');
}

/**
 * The settlement a building stands in: the town whose disc holds it most centrally (distance / r
 * smallest, within r; villages lay their houses inside 0.95 r), or undefined outside every disc.
 */
export function townOf(towns: readonly TownDef[], b: Building): TownDef | undefined {
  let best: TownDef | undefined;
  let bestQ = 1;
  for (const t of towns) {
    const q = Math.hypot(b.x - t.x, b.z - t.z) / Math.max(1e-6, t.r);
    if (q <= bestQ) {
      bestQ = q;
      best = t;
    }
  }
  return best;
}

/**
 * The far-fade band of a building (read once when the buildings are indexed, never per frame):
 * countryside / roadside buildings RURAL_FADE_PPM, village houses VILLAGE_FADE_PPM, town and city
 * buildings none (null: drawn at every zoom).
 */
export function farFadeBand(def: MapDef, b: Building): readonly [number, number] | null {
  if (isRuralBuilding(def, b)) return RURAL_FADE_PPM;
  const t = townOf(def.towns, b);
  return t && townKind(t) === 'village' ? VILLAGE_FADE_PPM : null;
}

/** Countryside and 2.2 roadside buildings (everything outside the settlements). */
export function isRuralBuilding(def: MapDef, b: Building): boolean {
  return ruralSite(b) !== undefined || isRoadside(def, b);
}

/** Share of a rural building's far shell drawn at `ppm` (1 = all, 0 = none), smooth in the band. */
export function ruralFade(ppm: number, band: readonly [number, number] = RURAL_FADE_PPM): number {
  if (!(ppm > band[0])) return 0;
  if (ppm >= band[1]) return 1;
  const t = (ppm - band[0]) / (band[1] - band[0]);
  return t * t * (3 - 2 * t);
}
