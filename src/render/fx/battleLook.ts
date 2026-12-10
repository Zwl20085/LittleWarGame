import type { Recipe, Rgb, StageSpec } from './recipeTypes';
import { RECIPES } from './recipes';
import { heat, HOT, lin, PAL } from './recipes/palette';

/**
 * Battle smoke over a town (5.0 battle-smoke pass). The old recipes stay selectable for the
 * same-session A/B (`BATTLE_RECIPES.old`); the new set overrides five of them:
 * - town.smoke and wreck.smoke: continuous dark columns instead of strings of big puffs. Small,
 *   closely spaced puffs (each moves less than half its visible size before the next), a quick
 *   fade-in, slow growth (exponent <= 1), the open middle of the flipbook only; near-black or
 *   brown-black at the base, lit orange only at the fire (the heat term fades in 0.25 s), paling
 *   to neutral grey and thinning downwind.
 * - impact.ground settle / linger: dust that settles in 6-10 s, neutral grey, far smaller and fainter.
 * - impact.building masonry dust: plaster pale, at most half opaque after the first second.
 * - haze: faint (<= 0.15) and neutral.
 * Emission rates of the columns (per burning building, per wreck) are in COLUMN.
 */

/** Neutral greys (linear): no beige or tan in lasting smoke. */
export const NEUTRAL = {
  smoke: lin('#8a8987'),
  smokeLight: lin('#a09f9d'),
  smokeDark: lin('#5e5d5b'),
  /** Brown-grey of a burning building's column higher up (no beige). */
  brownGrey: lin('#57504a'),
  brownGreyDark: lin('#4a4540'),
  brownGreyLight: lin('#6e675f'),
  dust: lin('#8f8e8b'),
  dustLight: lin('#a7a6a3'),
} as const satisfies Record<string, Rgb>;

/** Column puffs per second: per burning building (towns.ts) and the wreck stream's rate multiplier. */
export const COLUMN = {
  townRate: 4,
  /** Roof flame sprites per second of a burning building (towns.ts), shared round-robin by its 2-3 tongues. */
  flameRate: 20,
  /** Towns farther than this many view extents from the view emit at farRateK of the rate (unseen detail). */
  farExtents: 3,
  farRateK: 0.25,
  /** Puffs per second of a fresh wreck in the new look (streams.ts multiplies its own schedule). */
  wreckRate: 5.2,
  wreckRateK: 1.3,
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
  color0: [PAL.oilBlack, PAL.soot], color1: [NEUTRAL.brownGreyLight, NEUTRAL.brownGrey, NEUTRAL.brownGreyDark], colT: 14, alpha: [0.8, 0.9],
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
  alpha: [1, 1], fadeIn: 0.04, fadeOut: 1.2, variant: 2, fps: 24, add: 0.9,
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
  color0: [PAL.oilBlack, PAL.soot], color1: [NEUTRAL.smokeDark, NEUTRAL.smoke], colT: 10, jitter: 0.08, alpha: [0.45, 0.55],
  fadeIn: 0.3, fadeOut: 1.1, variant: 0, frames: [0.4, 0.75], heat: 1.8,
};

/** Replace stages of a recipe by name (shallow patches), returning a new recipe. */
function patched(id: string, patches: Readonly<Record<string, Partial<StageSpec>>>): Recipe {
  const r = RECIPES.get(id);
  if (!r) throw new Error(`battleLook: no recipe ${id}`);
  return { id, stages: r.stages.map((s) => (patches[s.name] ? { ...s, ...patches[s.name] } : s)) };
}

const NEW_ONLY: readonly Recipe[] = [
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
  {
    id: 'wreck.smoke', stages: [WRECK_COLUMN],
  },
  patched('impact.ground', {
    // Clods: flat slabs of very different sizes, not uniform dark balls.
    clods: { size0: [0.18, 0.9], size1: [0.16, 0.75], aux: [0.08, 0.2], jitter: 0.25 },
    settle: {
      count: [4, 5], life: [6, 9], size0: [6, 8], size1: [10, 13], grow: 1, alpha: [0.25, 0.32], fadeIn: 0.6, fadeOut: 1.3,
      color0: [NEUTRAL.dust, NEUTRAL.smoke, NEUTRAL.dustLight], frames: [0.4, 0.8],
    },
    linger: {
      count: [1, 2], life: [8, 10], size0: [8, 10], size1: [12, 15], grow: 1, alpha: [0.12, 0.15], fadeIn: 1, fadeOut: 1.2,
      color0: [NEUTRAL.dustLight, NEUTRAL.smoke], frames: [0.4, 0.8],
    },
  }),
  patched('impact.building', {
    masonryDust: { life: [4, 7], alpha: [0.6, 0.7], fadeOut: 2.5, color0: [PAL.masonry, PAL.plaster, PAL.masonryDark] },
  }),
  patched('haze', { haze: { alpha: [0.12, 0.15], color0: [NEUTRAL.smoke, NEUTRAL.smokeLight] } }),
];

/** Summer: gun smoke reads as dust-tan, not white steam (winter keeps it pale against the snow). */
const SUMMER_GUNS: readonly Recipe[] = [
  patched('muzzle.tank', { blast: { color0: [PAL.dustPale, PAL.dust] } }),
  patched('muzzle.gun', { blast: { color0: [PAL.dustPale, PAL.dust] } }),
  patched('muzzle.mortar', { blast: { color0: [PAL.dustPale, PAL.dust] } }),
  patched('muzzle.howitzer', { blast: { color0: [PAL.dustPale, PAL.dust] }, side: { color0: [PAL.dustPale, PAL.dust] } }),
];

/** Recipe sets by look: `old` is the shipped set unchanged; `new` (summer) and `newWinter` override the above. */
export type BattleLook = ReadonlyMap<string, Recipe>;
const NEW_WINTER: BattleLook = new Map([...RECIPES, ...NEW_ONLY.map((r) => [r.id, r] as const)]);
export const BATTLE_RECIPES: { readonly old: BattleLook; readonly new: BattleLook; readonly newWinter: BattleLook } = {
  old: RECIPES,
  new: new Map([...NEW_WINTER, ...SUMMER_GUNS.map((r) => [r.id, r] as const)]),
  newWinter: NEW_WINTER,
};