/**
 * 5.1 countryside table (countryside.ts). The Terrain is built from a MapDef alone (no GameData),
 * so the numbers live here; docs/data/rules.json `countryside` mirrors them for designers and
 * tests/countryside.test.ts keeps the two equal (same pattern as mapgen RAIL_CITY_LINK_M).
 *
 * Densities are probabilities per placement slot, not buildings per km²: the map compresses real
 * distances (settlements ~300 m apart instead of 2-4 km), so the field is tuned by the count band.
 */

export type CountrysideSize = 'small' | 'medium' | 'large';

export interface CountrysideRules {
  /** Overall multiplier per map size (map option). */
  readonly sizeScale: Readonly<Record<CountrysideSize, number>>;
  /** Accepted (buildings after) / (buildings before) per size: the generation test band. */
  readonly countBand: Readonly<Record<CountrysideSize, readonly [number, number]>>;
  /** Settlement pressure: falloff length (m) beyond the settlement edge, by settlement kind (0 = no suburbs). */
  readonly fringeM: Readonly<Record<'village' | 'town' | 'city' | 'capital', number>>;
  /** Ribbon reach (m) along roads beyond the settlement edge, by kind. */
  readonly ribbonM: Readonly<Record<'village' | 'town' | 'city' | 'capital', number>>;
  /** Suburb slot (m) and probability at the settlement edge (falls with the pressure). */
  readonly suburbCellM: number;
  readonly suburbP: number;
  /** Suburb houses more than 45 m from a road only where the pressure is above this (the settlement edge). */
  readonly suburbLooseAbove: number;
  /** Ribbon plot step along the road (m, jittered) and probability at the settlement edge. */
  readonly ribbonStepM: readonly [number, number];
  readonly ribbonP: number;
  /** Second-row house behind a ribbon plot (probability, scaled by reach). */
  readonly ribbonBackP: number;
  /** Street villages: 1-D noise along a road above this makes a linear village stretch. */
  readonly streetVillageAbove: number;
  readonly streetVillageP: number;
  /** Farmstead slot (m) and probability in average country (scaled by the dispersal field). */
  readonly farmCellM: number;
  readonly farmP: number;
  /** Dispersal noise scale (m) and range of its multiplier (nucleated .. dispersed country). */
  readonly dispersalM: number;
  readonly dispersal: readonly [number, number];
  /** Clustering: noise scale (m), the noise band that ramps groups in, and the gain inside groups (keeps the total). */
  readonly clusterM: number;
  readonly clusterBand: readonly [number, number];
  readonly clusterGain: number;
  /** Ribbon runs: 1-D noise scale along a road (m), threshold, and the gain inside / outside a run. */
  readonly ribbonRunM: number;
  readonly ribbonRunAbove: number;
  readonly ribbonRunGain: readonly [number, number];
  /** Ribbon plots where the ribbon reach is below this become small farmsteads. */
  readonly ribbonFarmBelow: number;
  /** Farmsteads farther than this from a road get no lane and are skipped (m). */
  readonly farmLaneMaxM: number;
  /** Hamlets at road junctions / bridge heads: probability and house count. */
  readonly hamletP: number;
  readonly hamletHouses: readonly [number, number];
  /** Extra hamlet candidates: along roads in open country, and on stream sides (m between). */
  readonly roadHamletEveryM: readonly [number, number];
  readonly streamHamletEveryM: readonly [number, number];
  /** Rail halt every this much rail outside settlements (m), with this many houses. */
  readonly haltEveryM: readonly [number, number];
  readonly haltHouses: readonly [number, number];
  /** Water mill every this much river (m). */
  readonly millEveryM: readonly [number, number];
  /** Forest lodge every this much forest road (m). */
  readonly lodgeEveryM: readonly [number, number];
  /** Rail-side works near a city / capital: probability per rail line end. */
  readonly worksP: number;
  /** Slope ramp (deg): full density below lo, none above hi. */
  readonly slopeDeg: readonly [number, number];
  /** Flood plain: no building (except mills) within this of the water's edge (m). */
  readonly floodM: number;
  /** Forest share around a slot above which only lodges are placed. */
  readonly forestMax: number;
  /** Clearances (m). */
  readonly clear: {
    readonly roadMarginM: number;
    /** Every footprint at least this far from any road centreline (MOVEMENT: road cells keep their cost). */
    readonly roadClearM: number;
    /** Footprints keep this clear of forest ground (except forest lodges). */
    readonly forestEdgeM: number;
    readonly railM: number;
    readonly stationM: number;
    /** Existing (town) buildings within this of a station point are removed (the station art stands there). */
    readonly stationPruneM: number;
    readonly bridgeM: number;
    /** … and at least this far beyond the end of its deck, however long it is. */
    readonly bridgeHeadM: number;
    readonly fordM: number;
    readonly passM: number;
    readonly pointM: number;
    readonly objectiveM: number;
    readonly settlementM: number;
    readonly capitalGlacisM: number;
    /** Beyond the outer ring road of a capital (capitalRoads.ts). */
    readonly ringGlacisM: number;
    readonly edgeM: number;
    readonly siteGapM: number;
    /** Between neighbours in a row along a road (ribbons, street villages, suburbs, hamlets). */
    readonly rowGapM: number;
    readonly clusterGapM: number;
    readonly clearingM: number;
  };
}

export const COUNTRYSIDE: CountrysideRules = {
  sizeScale: { small: 0.85, medium: 1, large: 1 },
  countBand: { small: [1.15, 1.8], medium: [1.2, 1.7], large: [1.2, 1.7] },
  fringeM: { village: 0, town: 110, city: 170, capital: 200 },
  ribbonM: { village: 220, town: 380, city: 560, capital: 650 },
  suburbCellM: 26,
  suburbP: 1,
  suburbLooseAbove: 0.8,
  ribbonStepM: [13, 19],
  ribbonP: 0.95,
  ribbonBackP: 0.8,
  streetVillageAbove: 0.6,
  streetVillageP: 0.7,
  farmCellM: 50,
  farmP: 2.2,
  dispersalM: 1100,
  dispersal: [0.35, 1.6],
  clusterM: 380,
  clusterBand: [0.42, 0.62],
  clusterGain: 2.2,
  ribbonRunM: 170,
  ribbonRunAbove: 0.5,
  ribbonRunGain: [2.4, 0.3],
  ribbonFarmBelow: 0.45,
  farmLaneMaxM: 220,
  hamletP: 0.7,
  hamletHouses: [3, 10],
  roadHamletEveryM: [300, 550],
  streamHamletEveryM: [500, 900],
  haltEveryM: [500, 900],
  haltHouses: [2, 4],
  millEveryM: [700, 1200],
  lodgeEveryM: [500, 900],
  worksP: 0.6,
  slopeDeg: [5, 10],
  floodM: 35,
  forestMax: 0.35,
  clear: {
    roadMarginM: 3, roadClearM: 11, forestEdgeM: 6, railM: 11, stationM: 45, stationPruneM: 16, bridgeM: 62, bridgeHeadM: 40, fordM: 60, passM: 20, pointM: 45,
    objectiveM: 15, settlementM: 6, capitalGlacisM: 130, ringGlacisM: 90, edgeM: 50, siteGapM: 8, rowGapM: 6, clusterGapM: 3.5, clearingM: 8,
  },
};
