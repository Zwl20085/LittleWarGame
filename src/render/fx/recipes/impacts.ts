import type { Recipe, StageSpec } from '../recipeTypes';
import { HOT, PAL } from './palette';

/**
 * Ground impacts, scaled by ordnance (scale 1 = a field-gun / howitzer HE shell; mortar ~0.7,
 * tank HE 0.4-0.55, AT round 0.3, a bullet ~0.08). One impact is a staged sequence:
 * 1 flash with radial sparks; 2 a crown of thick, lit earth fingers; 3 a short shaped fireball
 * with tongues, collapsing into a sooty core; 4 the fingers slowing and swelling into a clumpy,
 * sun-lit plume rooted on a rolling dust skirt; 5 clods, sticks and dust puffs where they land; 6 dust settling for 8-12 s and a
 * faint haze for 25-30 s, drifting; 7 the scorch (decal, added by the router). Smoke atlas variants: 0 billow, 1 clumpy.
 * Fire atlas variants: 0-1 fireball, 2 flame loop, 3 flash star.
 */

const FLASH: StageSpec = {
  name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0, life: 0.2 },
  lift: [1.5, 2.2], speed: [0, 0], life: [0.06, 0.09], size0: [7, 8], size1: [10, 12], grow: 0.6,
  color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
};

/** Hot light on the ground right around the burst: two or three frames, about half the crown's radius. */
const GROUND_GLOW: StageSpec = {
  name: 'groundGlow', pool: 'fire', count: [1, 1], scale: { count: 0, life: 0.2 }, maxTier: 1,
  lift: [0.4, 0.4], speed: [0, 0], life: [0.06, 0.08], size0: [7, 7], size1: [8, 8],
  color0: [HOT.groundGlow], alpha: [0.25, 0.25], fadeOut: 2, variant: 3, add: 1,
};

const SPARKS: StageSpec = {
  name: 'sparks', pool: 'streak', count: [22, 30], farCount: 0.2, minPx: 0.4, maxTier: 1,
  lift: [0.5, 1], axis: 'up', cone: [0, 80], speed: [28, 60], drag: [1.2, 1.8], grav: 9.8,
  life: [0.2, 0.45], size0: [0.16, 0.22], size1: [0.08, 0.1], aux: [0.03, 0.045],
  color0: [HOT.spark], color1: [HOT.sparkCool], colT: 0.35, alpha: [1, 1], fadeOut: 0.8, add: 1,
};

/**
 * The crown, the impact's signature: thick, soft-edged fingers of earth. Each finger is a chain
 * of lit smoke puffs thrown along one direction at falling speeds (tip fastest), drawn stretched
 * while fast; dark umber at the root, tan at the tip. They do not vanish: they slow, swell and
 * become the plume's vertical fingers.
 */
const FINGERS: StageSpec = {
  name: 'fingers', pool: 'smoke', count: [28, 36], farCount: 0.3, scale: { count: 0.5, speed: 0.5 },
  chain: { links: 8, rootSpeed: 0.38, tipSize: 1, tipColor: [PAL.earthTan, PAL.earthTip], linkDelay: 0.006 },
  lift: [0.6, 1.2], shape: 'disc', radius: [0.3, 1.4], axis: 'up', cone: [3, 38], speed: [52, 82],
  drag: [2.3, 2.9], grav: 6, wind: 0.3, turb: [0.4, 1.2], life: [3.2, 5.2], size0: [2.8, 3.5], size1: [9.5, 12.5], grow: 1.8,
  spin: [0.1, 0.4], color0: [PAL.earthDark, PAL.earthBrown], jitter: 0.1, alpha: [0.95, 1],
  fadeIn: 0.02, fadeOut: 1.5, variant: 1, heat: 0.25,
};

/** Fast pebbles and grit over the fingers (thin lit streaks that land). */
const PEBBLES: StageSpec = {
  name: 'pebbles', pool: 'streak', count: [26, 36], farCount: 0.15, minPx: 0.5, maxTier: 1,
  lift: [0.3, 0.8], shape: 'disc', radius: [0.2, 1], axis: 'up', cone: [4, 60], speed: [30, 70],
  drag: [1.2, 1.8], grav: 9.8, life: [0.8, 1.6], size0: [0.18, 0.28], size1: [0.14, 0.2],
  aux: [0.06, 0.1], color0: [PAL.earthDark, PAL.clod, PAL.earthBrown], alpha: [1, 1], fadeOut: 2, land: true,
};

/** A shaped, short fireball: white-orange core glowing through the roots of the fingers. */
const FIREBALL: StageSpec = {
  name: 'fireball', pool: 'fire', count: [5, 8], scaleRange: [0.22, 9], scale: { count: 0.4 },
  lift: [1, 2.5], shape: 'sphere', radius: [0.5, 1.5], axis: 'up', cone: [0, 70], speed: [6, 14], drag: [5, 6],
  grav: -2, life: [0.16, 0.26], size0: [2.6, 3.6], size1: [5.5, 7], grow: 2.5, spin: [0.5, 2],
  color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.22, alpha: [0.95, 1], fadeOut: 0.8, variant: 0, add: 0.45,
};

/** Orange tongues shot up between the fingers. */
const TONGUES: StageSpec = {
  name: 'tongues', pool: 'fire', count: [8, 12], scaleRange: [0.4, 9], scale: { count: 0.5 }, farCount: 0.3,
  lift: [0.8, 1.6], shape: 'disc', radius: [0.3, 1.2], axis: 'up', cone: [8, 50], speed: [25, 42], drag: [6, 8],
  life: [0.15, 0.26], size0: [2, 3], size1: [3.5, 5], grow: 1.6, spin: [0.5, 1.5],
  color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.2, alpha: [0.9, 1], fadeOut: 1, variant: 1, add: 0.6,
};

/** The fireball collapses into a dark sooty core in the plume's root. */
const SOOT_CORE: StageSpec = {
  name: 'sootCore', pool: 'smoke', count: [2, 3], scaleRange: [0.22, 9], scale: { count: 0.3 },
  delay: [0.12, 0.22], lift: [2, 4], shape: 'sphere', radius: [0.3, 1], axis: 'up', cone: [0, 40], speed: [2, 5], drag: [1.4, 2],
  grav: -0.6, wind: 0.4, turb: [0.5, 1], life: [2.5, 4], size0: [5, 6], size1: [10, 13], grow: 2, spin: [0.2, 0.6],
  color0: [PAL.soot], alpha: [0.8, 0.92], fadeIn: 0.12, fadeOut: 1.4, variant: 1, heat: 0.4,
};

/** A central column that rises up the middle of the fingers. */
const PLUME: StageSpec = {
  name: 'plume', pool: 'smoke', count: [6, 9], scale: { count: 0.6 },
  delay: [0.05, 0.25], shape: 'disc', radius: [0.4, 1.8], lift: [2.5, 5], axis: 'up', cone: [0, 18], speed: [10, 22],
  drag: [1.5, 2.2], grav: 2.5, wind: 0.3, turb: [0.6, 1.4], life: [3, 5], size0: [6, 7.5], size1: [12, 16], grow: 2.2,
  spin: [0.2, 0.7], color0: [PAL.burstBrown, PAL.earthBrown, PAL.earthDark], jitter: 0.12, alpha: [0.92, 1],
  fadeIn: 0.05, fadeOut: 1.4, variant: 1, heat: 0.2,
};

/** Dense roots of the column, on the ground for the first seconds (the plume never floats). */
const ROOT: StageSpec = {
  name: 'root', pool: 'smoke', count: [5, 7], scale: { count: 0.5 },
  delay: [0.04, 0.4], shape: 'disc', radius: [0, 2.5], lift: [2, 4.5], axis: 'up', cone: [0, 30], speed: [1, 4],
  drag: [1.5, 2], grav: 0.2, wind: 0.3, turb: [0.5, 1], life: [2.6, 4.2], size0: [7, 9], size1: [12, 16], grow: 1.8,
  spin: [0.1, 0.4], color0: [PAL.earthBrown, PAL.burstBrown, PAL.earthDark], jitter: 0.1, alpha: [0.95, 1],
  fadeIn: 0.05, fadeOut: 1.3, variant: 1,
};

/** A low, wide skirt of dust rolling outward from the base. */
const SKIRT: StageSpec = {
  name: 'skirt', pool: 'smoke', count: [12, 16], scale: { count: 0.5 },
  delay: [0.04, 0.2], shape: 'ring', radius: [1, 2.5], lift: [1.6, 2.4], axis: 'radial', cone: [0, 8], speed: [8, 15],
  drag: [1.8, 2.4], wind: 0.5, turb: [0.5, 1.2], life: [3, 5], size0: [5, 7], size1: [11, 15], grow: 1.8,
  spin: [0.1, 0.4], color0: [PAL.burstBrown, PAL.earthTan, PAL.earthBrown], jitter: 0.1, alpha: [0.8, 0.92],
  fadeIn: 0.05, fadeOut: 1.4, variant: 1,
};

const CLODS: StageSpec = {
  name: 'clods', pool: 'debris', count: [14, 20], farCount: 0.3, minPx: 0.8, maxTier: 1,
  lift: [0.4, 1], axis: 'up', cone: [8, 62], speed: [11, 28], drag: [0.2, 0.4], grav: 9.8,
  life: [12, 14], size0: [0.35, 0.75], size1: [0.3, 0.6], aux: [0.25, 0.45], spin: [4, 12],
  color0: [PAL.clod, PAL.clodDark, PAL.earthDark], jitter: 0.15, alpha: [1, 1], land: true,
  onLand: {
    name: 'landDust', pool: 'smoke', count: [0.6, 0.8], scale: { count: 0 }, minPx: 2, maxTier: 0,
    lift: [0.2, 0.4], speed: [0.5, 1.2], drag: [2, 2], wind: 0.4, life: [1.1, 1.8], size0: [0.6, 0.9], size1: [1.8, 2.6],
    grow: 2.5, color0: [PAL.dust], alpha: [0.5, 0.6], fadeOut: 1.4, variant: 0,
  },
};

/** Many small clods that stay scattered around the crater. */
const SMALL_CLODS: StageSpec = {
  ...CLODS, name: 'smallClods', count: [24, 32], farCount: 0.2, minPx: 1, cone: [10, 70], speed: [8, 24],
  size0: [0.18, 0.32], size1: [0.15, 0.28], aux: [0.12, 0.2], onLand: undefined,
};

const STICKS: StageSpec = {
  name: 'sticks', pool: 'debris', count: [3, 5], scaleRange: [0.55, 9], farCount: 0, minPx: 1, maxTier: 1,
  lift: [0.5, 1], axis: 'up', cone: [10, 55], speed: [12, 24], drag: [0.3, 0.5], grav: 9.8,
  life: [12, 14], size0: [1, 1.6], size1: [0.12, 0.2], aux: [0.06, 0.1], spin: [5, 14],
  color0: [PAL.wood], jitter: 0.2, alpha: [1, 1], land: true,
};

/** Small flecks of earth that patter down around the crater and lie there a while. */
const FLECKS: StageSpec = {
  name: 'flecks', pool: 'streak', count: [30, 45], farCount: 0.15, minPx: 0.5, maxTier: 1,
  lift: [0.3, 1], axis: 'up', cone: [10, 70], speed: [12, 32], drag: [0.4, 0.8], grav: 9.8,
  life: [6, 10], size0: [0.12, 0.2], size1: [0.12, 0.2], aux: [0.02, 0.03],
  color0: [PAL.clod, PAL.earthDark, PAL.earthBrown], alpha: [1, 1], fadeOut: 4, land: true,
};

/** Fast, thin dust racing out along the ground. */
const DUST_RING: StageSpec = {
  name: 'dustRing', pool: 'smoke', count: [10, 14], scale: { count: 0.4 },
  delay: [0.03, 0.12], shape: 'ring', radius: [1, 1.8], lift: [0.8, 1.2], axis: 'radial', cone: [0, 6], speed: [16, 26],
  drag: [2.8, 3.5], wind: 0.4, turb: [0.3, 0.8], life: [2.6, 4.2], size0: [2.5, 3.5], size1: [8, 11], grow: 2,
  spin: [0.1, 0.4], color0: [PAL.burstBrown, PAL.earthTan], alpha: [0.35, 0.5], fadeIn: 0.06, fadeOut: 1.4, variant: 0,
};

/** Dust settling and thinning over the crater, clearly visible for 8-12 s, drifting downwind. */
const SETTLE: StageSpec = {
  name: 'settle', pool: 'smoke', count: [6, 8], scaleRange: [0.3, 9], scale: { count: 0.5, life: 0.4 }, smoky: true,
  delay: [1.2, 2.6], shape: 'disc', radius: [2, 7], lift: [3, 10], axis: 'up', cone: [0, 30], speed: [0.3, 1],
  drag: [0.8, 0.8], grav: -0.15, wind: 0.85, turb: [2, 4], life: [9, 13], size0: [10, 13], size1: [18, 24], grow: 1.4,
  spin: [0.03, 0.12], color0: [PAL.burstBrown, PAL.burstGrey, PAL.earthBrown], alpha: [0.42, 0.52], fadeIn: 0.8, fadeOut: 1.3, variant: 0,
};

/** Faint grey-brown haze that stays 25-30 s and drifts downwind (long band). */
const LINGER: StageSpec = {
  name: 'linger', pool: 'smoke', count: [3, 4], scaleRange: [0.35, 9], scale: { count: 0.5, life: 0.4 }, smoky: true,
  delay: [2, 3.5], shape: 'disc', radius: [2, 6], lift: [4, 10], axis: 'up', cone: [0, 30], speed: [0.3, 1],
  drag: [0.6, 0.9], grav: -0.2, wind: 0.9, turb: [3, 5], life: [25, 32], size0: [14, 18], size1: [26, 34], grow: 1.4,
  spin: [0.02, 0.08], color0: [PAL.burstGrey, PAL.lingerGrey], alpha: [0.25, 0.32], fadeIn: 2, fadeOut: 1.2, variant: 0,
};

export const IMPACT_GROUND: Recipe = {
  id: 'impact.ground',
  stages: [
    FLASH, GROUND_GLOW, SPARKS, FINGERS, PEBBLES, FIREBALL, TONGUES, SOOT_CORE, PLUME, ROOT, SKIRT,
    CLODS, SMALL_CLODS, STICKS, FLECKS, DUST_RING, SETTLE, LINGER,
  ],
};

/**
 * A ballistic missile: a ball of fire as high as a church, a wall of dust that runs out over the ground to the edge of what it destroys,
 * and a dark column with a head on it that stands over the place for the better part of a minute. (In metres: its scale is 1.)
 */
export const IMPACT_MISSILE: Recipe = {
  id: 'impact.missile',
  stages: [
    { ...FLASH, life: [0.35, 0.45], size0: [70, 80], size1: [110, 125], lift: [8, 12] },
    { ...SPARKS, count: [90, 120], speed: [60, 130], size0: [0.5, 0.8], size1: [0.2, 0.3], life: [0.6, 1.4] },
    {
      ...FIREBALL, name: 'ball', count: [26, 32], lift: [4, 14], radius: [2, 12], speed: [16, 34], drag: [2.6, 3.4], life: [0.9, 1.7], size0: [12, 17], size1: [24, 34],
      grow: 2, colT: 0.45, grav: -5,
    },
    { ...TONGUES, count: [26, 34], speed: [60, 110], radius: [2, 8], life: [0.5, 1], size0: [6, 9], size1: [12, 17], drag: [3, 4] },
    {
      ...FINGERS, count: [40, 52], radius: [2, 8], speed: [70, 120], cone: [6, 55], drag: [1.5, 2], life: [6, 9], size0: [6, 8], size1: [20, 27],
    },
    {
      ...SKIRT, name: 'wall', count: [54, 66], radius: [6, 12], lift: [3, 6], speed: [70, 100], drag: [1.1, 1.4], life: [9, 15], size0: [9, 13], size1: [24, 34], turb: [1, 2.5],
    },
    {
      ...PLUME, name: 'column', count: [30, 38], delay: [0.2, 1.8], radius: [0, 9], lift: [6, 18], speed: [22, 42], cone: [0, 14], drag: [0.6, 0.9], grav: -0.4, life: [18, 30],
      size0: [14, 18], size1: [30, 42], color0: [PAL.soot, PAL.burstBrown, PAL.oilGrey], heat: 0.8, wind: 0.5, turb: [2, 4],
    },
    {
      ...PLUME, name: 'head', count: [26, 32], delay: [0.8, 2.4], shape: 'sphere', radius: [2, 14], lift: [40, 62], speed: [6, 14], cone: [0, 90], drag: [0.7, 1], grav: -0.7, life: [20, 32],
      size0: [16, 22], size1: [38, 52], color0: [PAL.soot, PAL.oilGrey, PAL.burstBrown], heat: 1.2, wind: 0.5, turb: [2, 4],
    },
    { ...CLODS, count: [40, 54], speed: [20, 55], size0: [0.7, 1.6], size1: [0.6, 1.3], onLand: undefined },
    { ...SETTLE, count: [18, 24], radius: [8, 60], lift: [4, 16], size0: [18, 24], size1: [34, 46], life: [16, 26] },
    { ...LINGER, count: [8, 11], radius: [10, 50], lift: [8, 24], size0: [26, 34], size1: [46, 60], life: [35, 48] },
  ],
};

/** Bullet into dirt: a puff, a few flecks. Scale ~0.08-0.15 (set by the router). */
export const IMPACT_SMALL: Recipe = {
  id: 'impact.small',
  stages: [
    {
      name: 'puff', pool: 'smoke', count: [1, 2], scale: { count: 0, size: 0.5, life: 0, speed: 0 }, minPx: 1.2,
      lift: [0.1, 0.3], axis: 'up', cone: [0, 30], speed: [1.5, 3], drag: [3, 3], wind: 0.3, life: [0.7, 1.1],
      size0: [0.3, 0.4], size1: [1.1, 1.5], grow: 2.5, color0: [PAL.dust, PAL.dustPale], alpha: [0.55, 0.7], fadeOut: 1.5, variant: 1,
    },
    {
      name: 'flecks', pool: 'streak', count: [2, 4], scale: { count: 0, size: 0.3, speed: 0 }, minPx: 1, maxTier: 1,
      axis: 'up', cone: [0, 35], speed: [5, 9], drag: [1, 1], grav: 9.8, life: [0.25, 0.4], size0: [0.08, 0.1], size1: [0.08, 0.1],
      aux: [0.03, 0.04], color0: [PAL.earthBrown, PAL.clod], alpha: [1, 1], land: true, fadeOut: 2,
    },
  ],
};

/** Small-arms round into water (5.0 water): a thin spout, a few drops and a ring of ripples. */
export const IMPACT_SPLASH: Recipe = {
  id: 'impact.splash',
  stages: [
    {
      name: 'spout', pool: 'smoke', count: [1, 2], scale: { count: 0, size: 0.5, life: 0, speed: 0 }, minPx: 1.2,
      lift: [0.05, 0.15], axis: 'up', cone: [0, 10], speed: [3, 5], drag: [2.5, 3], grav: 6, life: [0.5, 0.8],
      size0: [0.2, 0.3], size1: [0.6, 0.9], grow: 1.6, color0: [PAL.water], alpha: [0.6, 0.75], fadeOut: 1.5, variant: 1,
    },
    {
      name: 'drops', pool: 'streak', count: [3, 5], scale: { count: 0, size: 0.3, speed: 0 }, minPx: 1, maxTier: 1,
      axis: 'up', cone: [0, 25], speed: [3, 6], drag: [0.5, 0.5], grav: 9.8, life: [0.3, 0.5], size0: [0.05, 0.07], size1: [0.05, 0.07],
      aux: [0.02, 0.03], color0: [PAL.water], alpha: [1, 1], land: true, fadeOut: 2,
    },
    {
      name: 'ring', pool: 'smoke', count: [3, 4], shape: 'ring', radius: [0.1, 0.2], lift: [0.03, 0.05], axis: 'radial', cone: [0, 3],
      speed: [0.8, 1.4], drag: [2.5, 3], life: [0.8, 1.2], size0: [0.25, 0.35], size1: [0.6, 0.8], grow: 1.5, color0: [PAL.foam],
      alpha: [0.3, 0.4], fadeOut: 1.4, variant: 0,
    },
  ],
};

/** A round airburst or a shell on a slope edge: dark ragged puff with a flash. */
export const IMPACT_AIR: Recipe = {
  id: 'impact.air',
  stages: [
    FLASH, SPARKS, FIREBALL,
    {
      name: 'airPuff', pool: 'smoke', count: [5, 7], shape: 'sphere', radius: [0.5, 1.5], axis: 'up', cone: [0, 180], speed: [3, 7],
      drag: [1.5, 2], grav: -0.2, wind: 0.8, turb: [1, 2], life: [6, 10], size0: [2.5, 3.5], size1: [8, 11], grow: 2,
      color0: [PAL.oilGrey, PAL.burstGrey], alpha: [0.7, 0.85], fadeIn: 0.05, fadeOut: 1.3, variant: 1, heat: 1.5,
    },
  ],
};

/** Round into water: a white column, droplets, a foam ring and drifting mist. */
export const IMPACT_WATER: Recipe = {
  id: 'impact.water',
  stages: [
    { ...FLASH, color0: [HOT.flashWarm], alpha: [0.5, 0.5] },
    {
      // A spray column: chained white puffs thrown up and falling back (the same finger idea as earth).
      name: 'spray', pool: 'smoke', count: [12, 16], farCount: 0.3, scale: { count: 0.5 }, axis: 'up', cone: [0, 18], speed: [22, 38],
      chain: { links: 6, rootSpeed: 0.35, tipSize: 0.8, tipColor: [PAL.foam] },
      drag: [1.2, 1.6], grav: 9.8, life: [1.6, 2.4], size0: [1.5, 2], size1: [4, 6], grow: 1.8, spin: [0.1, 0.4],
      color0: [PAL.water], alpha: [0.85, 0.95], fadeIn: 0.03, fadeOut: 1.6, variant: 1,
    },
    {
      name: 'droplets', pool: 'streak', count: [20, 30], farCount: 0.2, minPx: 0.5, maxTier: 1, axis: 'up', cone: [15, 60], speed: [8, 20],
      drag: [0.3, 0.5], grav: 9.8, life: [0.8, 1.4], size0: [0.12, 0.2], size1: [0.12, 0.2], aux: [0.03, 0.05],
      color0: [PAL.water], alpha: [1, 1], land: true, fadeOut: 2,
    },
    {
      name: 'foam', pool: 'smoke', count: [8, 12], shape: 'ring', radius: [0.8, 1.4], lift: [0.2, 0.3], axis: 'radial', cone: [0, 4],
      speed: [6, 11], drag: [2.5, 3], life: [2.2, 3.4], size0: [1.4, 2], size1: [4, 5.5], grow: 2, color0: [PAL.foam], alpha: [0.35, 0.5],
      fadeOut: 1.4, variant: 0,
    },
    {
      name: 'mist', pool: 'smoke', count: [2, 3], smoky: true, delay: [0.3, 0.6], lift: [2, 5], speed: [0.5, 1], drag: [1, 1], wind: 0.8,
      turb: [1, 2], life: [5, 8], size0: [4, 5], size1: [9, 12], grow: 1.5, color0: [PAL.foam], alpha: [0.3, 0.4], fadeIn: 0.3,
      fadeOut: 1.2, variant: 0,
    },
  ],
};

/** Penetrating hit on armour: white flash, a fan of sparks and spall, a small dark puff, metal bits. */
export const IMPACT_ARMOUR: Recipe = {
  id: 'impact.armour',
  stages: [
    { ...FLASH, size0: [2.5, 3], size1: [4, 5], life: [0.05, 0.07] },
    { ...SPARKS, name: 'spall', count: [24, 32], cone: [0, 95], speed: [18, 45], life: [0.25, 0.5], scale: { count: 0, speed: 0 } },
    {
      name: 'hitPuff', pool: 'smoke', count: [2, 3], scale: { count: 0 }, lift: [0.3, 0.8], axis: 'up', cone: [0, 50], speed: [1.5, 3],
      drag: [2, 2], grav: -0.6, wind: 0.6, turb: [0.3, 0.6], life: [2, 3.2], size0: [1, 1.4], size1: [3, 4.2], grow: 2,
      color0: [PAL.oilGrey], alpha: [0.6, 0.75], fadeOut: 1.3, variant: 1, heat: 1.2,
    },
    {
      name: 'metal', pool: 'debris', count: [3, 5], scale: { count: 0 }, farCount: 0, maxTier: 1, axis: 'up', cone: [10, 70], speed: [6, 14],
      drag: [0.3, 0.3], grav: 9.8, life: [5, 8], size0: [0.25, 0.45], size1: [0.2, 0.35], aux: [0.04, 0.07], spin: [6, 14],
      color0: [PAL.metal], alpha: [1, 1], land: true,
    },
  ],
};

/** Glancing hit on armour: a hard white flash and a fan of sparks, no fireball. */
export const IMPACT_RICOCHET: Recipe = {
  id: 'impact.ricochet',
  stages: [
    { ...FLASH, size0: [1.5, 2], size1: [2.5, 3], life: [0.04, 0.06], lift: [0, 0], scale: { count: 0, size: 0 } },
    { ...SPARKS, name: 'fan', count: [10, 16], cone: [20, 85], speed: [15, 40], life: [0.2, 0.45], scale: { count: 0, speed: 0, size: 0 } },
  ],
};

/** 6.1 an anti-aircraft shell bursting in the air: a spark of fire and a dark ball of smoke that hangs and thins. */
export const IMPACT_FLAK: Recipe = {
  id: 'impact.flak',
  stages: [
    { ...FLASH, size0: [2.2, 3], size1: [3.5, 4.5], life: [0.05, 0.08], lift: [0, 0], scale: { count: 0, size: 0 } },
    {
      name: 'ball', pool: 'smoke', count: [4, 6], farCount: 0.6, scale: { count: 0, size: 0 }, lift: [0, 0], shape: 'sphere', radius: [0.2, 0.8], axis: 'up', cone: [0, 180],
      speed: [1.5, 4], drag: [2.5, 3], grav: -0.1, wind: 0.8, turb: [0.2, 0.5], life: [2.2, 3.6], size0: [1.6, 2.2], size1: [4, 5.5], grow: 2,
      color0: [PAL.oilGrey], alpha: [0.75, 0.9], fadeOut: 1.4, variant: 1, heat: 0.4,
    },
  ],
};
