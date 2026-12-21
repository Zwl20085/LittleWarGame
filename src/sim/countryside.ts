import { buildField, footprintPoints, type CountrysideField } from './countrysideField';
import { farmsPass, haltsPass, hamletsPass, lodgesPass, millsPass, ribbonsPass, suburbsPass, worksPass } from './countrysidePasses';
import { Placer, type CountrysideSite, type SiteKind } from './countrysidePlacer';
import { laneRaster, wornRaster } from './countrysideWorn';
import { COUNTRYSIDE, type CountrysideRules, type CountrysideSize } from './countrysideRules';
import type { MapDef } from './mapdef';
import { placeRoadside, type RoadsideTerrain } from './roadside';
import { Rng } from './rng';
import { Ground, type Building } from './terrain';
import type { V2 } from './vec';

/**
 * 5.1 countryside (owner: "buildings spread vastly over the whole map … continuously"). After the
 * settlements and the roadside farms are laid out, a density field over the whole map (settlement
 * pressure, ribbon reach along roads, regional dispersal, slope / flood plain / forest) places rail
 * halts, rail-side works, water mills, forest lodges, junction and bridge-head hamlets, ribbon and
 * street-village houses, the suburb fringe and isolated farmsteads. They are ordinary map buildings
 * (raster, collision, LOS, garrison cover, damage and collapse), never capture points, no income.
 *
 * It also clears the rail corridor of every earlier building (town layouts never read the rails:
 * a 5.0 still showed a line through a house). Deterministic: own RNG stream from the map seed.
 */

/** A/B switch for tests and headless comparisons (the game leaves it on). */
export const COUNTRYSIDE_AB = { enabled: true };

export interface CountrysideStats {
  /** Buildings before this pass (settlements + roadside). */
  readonly before: number;
  /** Earlier buildings removed from the rail corridor / station points. */
  readonly pruned: number;
  readonly added: number;
  readonly bySite: Partial<Record<SiteKind, number>>;
  /** The added buildings (same objects as in terrain.buildings). */
  readonly buildings: ReadonlyArray<Building>;
  /** The sites they form (yards and lanes for the ground). */
  readonly sites: ReadonlyArray<CountrysideSite>;
}

const statsOf = new WeakMap<object, CountrysideStats>();
const wornOf = new WeakMap<object, Float32Array>();
const lanesOf = new WeakMap<object, Float32Array>();
const siteOf = new WeakMap<Building, SiteKind>();

export function countrysideStats(t: object): CountrysideStats | undefined {
  return statsOf.get(t);
}

/** Worn-ground share per terrain grid node (farm yards, gardens, lanes), or null without countryside. Visual only. */
export function countrysideWorn(t: object): Float32Array | null {
  return wornOf.get(t) ?? null;
}

/** Farm-lane share per terrain grid node (subset of the worn raster), or null. Visual only. */
export function countrysideLanes(t: object): Float32Array | null {
  return lanesOf.get(t) ?? null;
}

/** The countryside site a building belongs to (farm, ribbon, …), undefined for settlement buildings. */
export function ruralSite(b: Building): SiteKind | undefined {
  return siteOf.get(b);
}

/** Map-size row of the table: generated maps carry it in their id (`gen_<seed>_<n>_<size>`). */
export function countrysideSize(def: MapDef): CountrysideSize {
  const m = /^gen_\d+_\d+_(small|medium|large)$/.exec(def.id);
  return (m?.[1] as CountrysideSize | undefined) ?? 'medium';
}

/** The table scaled for a map size (densities only; clearances unchanged). */
export function rulesFor(size: CountrysideSize, base: CountrysideRules = COUNTRYSIDE): CountrysideRules {
  const k = base.sizeScale[size];
  return { ...base, suburbP: base.suburbP * k, ribbonP: base.ribbonP * k, farmP: base.farmP * k, hamletP: Math.min(1, base.hamletP * k) };
}

/** Footprint enters the rail corridor or a station point. */
function onRail(field: CountrysideField, b: Building, pts: V2[]): boolean {
  const c = field.rules.clear;
  for (const p of footprintPoints(b, 0, pts)) if (field.rails.nearest(p.x, p.z).d < c.railM) return true;
  return false;
}

function pruneRail(t: RoadsideTerrain, field: CountrysideField): number {
  const pts: V2[] = [];
  const stations = t.def.stations ?? [];
  const r = field.rules.clear.stationPruneM;
  const kept = t.buildings.filter((b) => !onRail(field, b, pts) && !stations.some((s) => Math.hypot(s.pos.x - b.x, s.pos.z - b.z) < r + Math.hypot(b.w, b.d) / 2));
  const pruned = t.buildings.length - kept.length;
  if (pruned > 0) t.buildings.splice(0, t.buildings.length, ...kept);
  return pruned;
}

/** Forest sites stand in a clearing: forest cells around them become open, their trees go. */
function clearings(t: RoadsideTerrain, sites: ReadonlyArray<Building>, margin: number): void {
  if (!sites.length) return;
  for (const b of sites) {
    const r = Math.hypot(b.w, b.d) / 2 + margin;
    const i0 = Math.max(0, Math.floor((b.x - r) / t.cell));
    const i1 = Math.min(t.nx - 1, Math.ceil((b.x + r) / t.cell));
    const j0 = Math.max(0, Math.floor((b.z - r) / t.cell));
    const j1 = Math.min(t.nz - 1, Math.ceil((b.z + r) / t.cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * t.nx + i;
      if (t.ground[k] === Ground.Forest && Math.hypot(i * t.cell - b.x, j * t.cell - b.z) <= r) t.ground[k] = Ground.Open;
    }
  }
  const kept = t.trees.filter((tr) => t.groundAt(tr.x, tr.z) === Ground.Forest);
  t.trees.splice(0, t.trees.length, ...kept);
}

/** Terrain hook (Terrain.scatterProps, after placeRoadside, before the building raster). */
export function placeCountryside(t: RoadsideTerrain): void {
  const before = t.buildings.length;
  if (!COUNTRYSIDE_AB.enabled) {
    statsOf.set(t, { before, pruned: 0, added: 0, bySite: {}, buildings: [], sites: [] });
    return;
  }
  const field = buildField(t, rulesFor(countrysideSize(t.def)));
  const pruned = pruneRail(t, field);
  const P = new Placer(t, field, new Rng((t.def.seed ^ 0xc0a7e) >>> 0), t.buildings);
  for (const pass of [haltsPass, worksPass, millsPass, lodgesPass, hamletsPass, ribbonsPass, farmsPass, suburbsPass]) pass(P);
  t.buildings.push(...P.placed);
  clearings(t, P.forested, field.rules.clear.clearingM);
  for (const s of P.sites) for (const b of s.buildings) siteOf.set(b, s.kind);
  wornOf.set(t, wornRaster(t, P.sites));
  lanesOf.set(t, laneRaster(t, P.sites));
  statsOf.set(t, { before, pruned, added: P.placed.length, bySite: P.bySite, buildings: P.placed, sites: P.sites });
}

/** Terrain hook (Terrain.scatterProps): the 2.2 roadside farms, then the 5.1 countryside. */
export function placeRural(t: RoadsideTerrain): void {
  placeRoadside(t);
  placeCountryside(t);
}
