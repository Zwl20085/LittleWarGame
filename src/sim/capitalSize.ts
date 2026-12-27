import { HOME } from './commandTable';
import { CAPITAL_CITY_R, capitalEdgeM } from './capitalRoads';
import type { CityDef } from './mapdef';
import type { World } from './world';

/**
 * 6.0 THE ONE MEASURE of a capital's size, for all that reckons with it (owner: four ring roads instead of two).
 *
 * The distances of the tables (commandTable.HOME, AXES.capitalClearM, ARTY.capitalR, the draw radius, the ring of the
 * cut-off ...) were set for a city that ends at CAPITAL_CITY_R. Outside it now lie the suburbs, out to the outermost ring
 * road (`capitalEdgeM`), and what was measured from the city's edge outward moves out with that edge, by `capitalGrowM`:
 * 230 m for four rings, 110 m for three, 0 on a map without rings. What belongs to the city itself does not move: the
 * bunkers of the last line and the siege that stops the production (an enemy between them), the rest and repair at the HQ,
 * the trucks' park, the station.
 */
export const capitalGrowM = (c: Pick<CityDef, 'ring'>): number => Math.max(0, capitalEdgeM(c, 0) - CAPITAL_CITY_R);

export const homeGrowM = (world: World, f: number): number => capitalGrowM(world.cityOf(f));

/** commandTable.HOME's distances at the capital of `f` (m). */
export const homeWorksM = (world: World, f: number): number => HOME.worksRadiusM + homeGrowM(world, f);
export const homeTrenchM = (world: World, f: number): number => HOME.trenchR + homeGrowM(world, f);

const START_ROW_M = 160;
/**
 * A side starts with the places this near to its HQ (m): the table's radius (territory.initial_radius_m), and at a capital with suburbs
 * the first row of towns outside the outermost ring road, about as many as before it had them (6 a side, over ten maps).
 */
export const startPlacesM = (world: World, f: number, tableM: number): number => {
  const c = world.cityOf(f);
  return tableM > 0 && capitalGrowM(c) > 0 ? Math.max(tableM, capitalEdgeM(c, 0) + START_ROW_M) : tableM;
};
