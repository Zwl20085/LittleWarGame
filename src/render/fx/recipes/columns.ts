import type { Recipe, StageSpec } from '../recipeTypes';
import { heat, HOT, lin, PAL } from './palette';

/**
 * The columns of burning buildings and wrecks, and their flames: continuous dark columns of small, closely spaced puffs (each moves
 * less than half its visible size before the next), a quick fade-in, slow growth, only the open middle of the flipbook; near-black
 * at the base, lit orange only at the fire, paling and thinning downwind. How many a second: COLUMN.
 */

/** Brown-grey of a burning building's column higher up (no beige). */
const BROWN = { grey: lin('#57504a'), dark: lin('#4a4540'), light: lin('#6e675f') } as const;

/** Column puffs per second: per burning building (towns.ts) and the wreck stream's rate multiplier. */
export const COLUMN = {
  townRate: 4,
  /** Roof flame sprites per second of a burning building (towns.ts), shared round-robin by its 2-3 tongues. */
  flameRate: 20,
  /** Towns farther than this many view extents from the view emit at farRateK of the rate (unseen detail). */
  farExtents: 3,
  farRateK: 0.25,
  /** Puffs per second of a fresh wreck (streams.ts: smokeRate + smokeRateK). */
  wreckRate: 5.2,
} as const;

/** How strongly the town columns drift with the wind (the shadow under them sits downwind by this). */
export const TOWN_COLUMN_WIND = 0.85;

const TOWN_COLUMN: StageSpec = {
  name: 'column', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.3, speed: 0.3 }, smoky: true, band: 'long',
  // A narrow, dense, lumpy column, the tallest thing in the frame: hot and buoyant it climbs 60-80 m,
  // leaning with the shared wind; 4-5 m wide at the base, at most about 9 m at the top (visible core
  // PUFF_CORE of the quad); dense in the core (overlapping clumpy billows at 0.8+), only the top part
  // dispersing. Visible from the map view (the overview enlargement stays on).
  shape: 'disc', radius: [0, 0.8], lift: [0, 0.6], axis: 'up', cone: [0, 6], speed: [4, 5], drag: [0.4, 0.5], grav: -1.2,
  // Lives spread wide (18-32 s): the upper third holds only the long-lived puffs, so it breaks into billows with gaps.
  wind: TOWN_COLUMN_WIND, turb: [1.2, 2.6], life: [18, 32], size0: [7, 9], size1: [16, 20], grow: 0.6, spin: [0.05, 0.2],
  // Near-black core at the fire, brown-grey higher, lighter grey-brown on top (the sun lights it; no beige).
  color0: [PAL.oilBlack, PAL.soot], color1: [BROWN.light, BROWN.grey, BROWN.dark], colT: 14, alpha: [0.8, 0.9],
  // A slow fade-in: the first puffs start inside the flames (towns.ts sinks the source) and blend out of them.
  fadeIn: 0.9, fadeOut: 0.5, variant: 1, frames: [0.35, 0.7], heat: 2.5,
};

/**
 * Roof flame tongues of a burning building (towns.ts flameTongues: 2-3 anchors per roof). A tongue is a fast train
 * of narrow sprites that rise ~2.5 m while they shrink: taller than wide, wide and yellow-white at the root, thin
 * and orange-red at the tip, flickering on the flame-loop flipbook.
 */
const ROOF_FLAME: StageSpec = {
  name: 'roofFlame', pool: 'fire', count: [1, 1], scale: { count: 0, size: 0.3, life: 0.2 }, shape: 'disc', radius: [0, 0.25],
  lift: [0.8, 1.2], axis: 'up', cone: [0, 6], speed: [1.2, 2], drag: [1.2, 1.2], grav: -1.5, wind: 0.3, life: [0.5, 0.8],
  // Yellow-white hot core at the root, orange-red at the tip.
  size0: [3, 3.8], size1: [2.4, 3], grow: 1, color0: [heat(6.5, 1, 0.95, 0.8)], color1: [heat(2.4, 1, 0.42, 0.12)], colT: 0.35,
  alpha: [1, 1], fadeIn: 0.04, fadeOut: 1.2, variant: 2, upright: true, fps: 24, add: 0.9,
};

const EMBERS: StageSpec = {
  name: 'embers', pool: 'streak', count: [2, 3], scale: { count: 0 }, farCount: 0, minPx: 0.5, maxTier: 1, shape: 'disc', radius: [0, 1.5],
  lift: [0, 1], axis: 'up', cone: [0, 25], speed: [4, 6], drag: [0.6, 0.8], grav: -0.5, wind: 0.6, turb: [1, 2], life: [1.8, 2.6],
  size0: [0.08, 0.12], size1: [0.04, 0.06], aux: [0.08, 0.12], color0: [HOT.ember], color1: [HOT.emberCool], colT: 1.6,
  alpha: [1, 1], fadeOut: 0.8, add: 1,
};

const WRECK_COLUMN: StageSpec = {
  name: 'column', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.4, life: 0.2, speed: 0.4 }, smoky: true, band: 'long',
  shape: 'disc', radius: [0, 0.5], lift: [1, 1.6], axis: 'up', cone: [0, 10], speed: [2, 2.6], drag: [0.45, 0.6], grav: -0.6,
  wind: 0.9, turb: [1, 2.5], life: [16, 22], size0: [2.6, 3.2], size1: [12, 16], grow: 0.8, spin: [0.1, 0.4],
  color0: [PAL.oilBlack, PAL.soot], color1: [PAL.smokeDark, PAL.smokeGrey], colT: 10, jitter: 0.08, alpha: [0.45, 0.55],
  fadeIn: 0.3, fadeOut: 1.1, variant: 0, frames: [0.4, 0.75], heat: 1.8,
};

export const COLUMN_RECIPES: readonly Recipe[] = [
  { id: 'town.smoke', stages: [TOWN_COLUMN] },
  { id: 'town.fire', stages: [ROOF_FLAME] },
  // Per-building column variety (towns.ts columnVariant): taller and lower columns.
  { id: 'town.smoke.tall', stages: [{ ...TOWN_COLUMN, speed: [5, 6.2], life: [21, 37] }] },
  { id: 'town.smoke.low', stages: [{ ...TOWN_COLUMN, speed: [3.2, 4], life: [15, 26], size1: [14, 17] }] },
  // Flames licking out of top-floor windows (small, quick, hot).
  { id: 'town.fire.window', stages: [{ ...ROOF_FLAME, name: 'windowFlame', radius: [0, 0.2], lift: [1, 1.4], speed: [0.6, 1.2], size0: [2.6, 3.2], size1: [2.2, 2.6], life: [0.5, 0.8] }] },
  // Burnt-through roof (burning look 2): a big tongue from inside the open roof.
  // One dominant flame mass in the opening: the scattered roof tongues give way to it (towns.ts).
  { id: 'town.fire.core', stages: [{ ...ROOF_FLAME, name: 'coreFlame', radius: [0, 0.4], lift: [1.2, 1.8], speed: [1.5, 2.5], size0: [4.5, 5.5], size1: [3.6, 4.4], life: [0.6, 0.9], color0: [heat(7, 1, 0.95, 0.8)], colT: 0.3 }] },
  // Sparks and embers rising in the first ~10 m of the column, cooling from yellow to dull red.
  { id: 'town.embers', stages: [EMBERS] },
  { id: 'wreck.smoke', stages: [WRECK_COLUMN] },
  // A late, thin smoulder (grey) once the fire is mostly out.
  { id: 'wreck.smoulder', stages: [{ ...WRECK_COLUMN, name: 'smoulder', count: [1, 1], color0: [PAL.oilGrey, PAL.burstGrey], color1: [PAL.lingerGrey], alpha: [0.4, 0.5], size0: [4, 5], size1: [9, 13], speed: [1.5, 3], heat: 0, variant: 2 }] },
];
