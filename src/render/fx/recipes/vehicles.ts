import type { Recipe } from '../recipeTypes';
import { HOT, PAL } from './palette';

/**
 * Vehicle kill and the burning wreck. The kill is a one-off burst (cook-off fireball, sparks,
 * black smoke, metal bits); the wreck is a stream (streams.ts) that runs these per-tick recipes
 * at a rate that falls with the fire's intensity: a standing flame, black rolling smoke drifting
 * downwind for a long time, embers, and now and then a cook-off pop. `scale` carries intensity.
 */

export const VEHICLE_KILL: Recipe = {
  id: 'vehicle.kill',
  stages: [
    {
      name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0, size: 0 }, lift: [1.5, 2], speed: [0, 0], life: [0.08, 0.11],
      size0: [8, 9], size1: [12, 14], grow: 0.6, color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.4, variant: 3, add: 1,
    },
    {
      name: 'cookOff', pool: 'fire', count: [9, 12], scale: { count: 0, size: 0 }, lift: [1.5, 3.5], shape: 'sphere', radius: [0.5, 2],
      axis: 'up', cone: [0, 45], speed: [6, 16], drag: [2.5, 3.5], grav: -4, life: [0.55, 0.95], size0: [5, 7], size1: [11, 15],
      grow: 2, spin: [0.5, 1.5], color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.6, alpha: [0.95, 1], fadeOut: 0.9,
      variant: 0, add: 0.5,
    },
    {
      name: 'sparks', pool: 'streak', count: [55, 70], scale: { count: 0, speed: 0 }, farCount: 0.2, minPx: 0.4, lift: [1, 3],
      axis: 'up', cone: [0, 85], speed: [15, 50], drag: [0.9, 1.4], grav: 9.8, life: [0.5, 1.1], size0: [0.22, 0.32], size1: [0.1, 0.14],
      aux: [0.03, 0.045], color0: [HOT.spark], color1: [HOT.sparkCool], colT: 0.6, alpha: [1, 1], add: 1,
    },
    {
      name: 'blackBurst', pool: 'smoke', count: [7, 9], scale: { count: 0, size: 0, life: 0 }, lift: [2, 3.5], shape: 'sphere',
      radius: [0.5, 1.5], axis: 'up', cone: [0, 50], speed: [3, 8], drag: [1, 1.4], grav: -1.4, wind: 0.6, turb: [0.8, 1.6],
      life: [6, 9], size0: [3, 4], size1: [9, 12], grow: 2, spin: [0.2, 0.6], color0: [PAL.oilBlack, PAL.soot],
      color1: [PAL.oilGrey], colT: 6, alpha: [0.85, 0.95], fadeIn: 0.08, fadeOut: 1.3, variant: 1, heat: 3,
    },
    {
      name: 'metal', pool: 'debris', count: [8, 12], scale: { count: 0, size: 0, speed: 0 }, farCount: 0.3, maxTier: 1, lift: [1.5, 2.5],
      axis: 'up', cone: [5, 70], speed: [8, 20], drag: [0.2, 0.3], grav: 9.8, life: [12, 15], size0: [0.3, 0.8], size1: [0.25, 0.6],
      aux: [0.05, 0.1], spin: [5, 14], color0: [PAL.metal, PAL.metalHot], alpha: [1, 1], land: true,
    },
    {
      name: 'plate', pool: 'debris', count: [2, 3], scale: { count: 0, size: 0, speed: 0 }, farCount: 0.5, maxTier: 1, lift: [3, 4],
      axis: 'up', cone: [5, 35], speed: [15, 22], drag: [0.3, 0.3], grav: 9.8, life: [14, 18], size0: [1.8, 2.4], size1: [1.3, 1.8],
      aux: [0.1, 0.14], spin: [3, 7], color0: [PAL.metal, PAL.metalHot], alpha: [1, 1], land: true,
    },
    {
      // Pressure ring: a short, fast skirt of dust thrown off the ground around the hull.
      name: 'pressureRing', pool: 'smoke', count: [14, 18], scale: { count: 0, size: 0, speed: 0 }, lift: [-0.6, -0.2], shape: 'ring',
      radius: [2.5, 3.5], axis: 'radial', cone: [0, 5], speed: [18, 28], drag: [3, 3.8], wind: 0.4, life: [1.6, 2.6],
      size0: [2.5, 3.5], size1: [8, 10], grow: 2, color0: [PAL.dust, PAL.burstBrown], alpha: [0.45, 0.6], fadeOut: 1.5, variant: 0,
    },
  ],
};

/** One tick of a burning wreck's flame (several per second; `scale` = intensity 0..1). */
export const WRECK_FLAME: Recipe = {
  id: 'wreck.flame',
  stages: [
    {
      name: 'flame', pool: 'fire', count: [1, 1], scale: { count: 0, size: 0.6, life: 0.3, speed: 0.3 }, shape: 'disc', radius: [0, 0.8],
      lift: [0, 0.8], axis: 'up', cone: [0, 12], speed: [1.5, 3], drag: [1, 1.5], grav: -2.5, wind: 0.25, life: [0.55, 0.9],
      size0: [5, 6.2], size1: [7, 8.5], grow: 1.2, spin: [0, 0.15], color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.8,
      alpha: [0.85, 1], fadeIn: 0.08, fadeOut: 1.2, variant: 2, fps: 20, add: 0.65,
    },
    {
      // Licking tongues: smaller flames thrown up off the main jet.
      name: 'lick', pool: 'fire', count: [0.5, 0.8], scale: { count: 0, size: 0.6, life: 0.3, speed: 0.3 }, farCount: 0, shape: 'disc', radius: [0.3, 1.5],
      lift: [0.5, 1.5], axis: 'up', cone: [0, 25], speed: [3, 6], drag: [1.5, 2], grav: -3, wind: 0.4, life: [0.35, 0.6],
      size0: [2, 2.8], size1: [3, 4], grow: 1.5, spin: [0.2, 0.6], color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.5,
      alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.4, variant: 2, fps: 24, add: 0.7,
    },
    {
      name: 'embers', pool: 'streak', count: [0.6, 1.2], scale: { count: 0.5, size: 0, speed: 0.3 }, farCount: 0, minPx: 0.3, maxTier: 1,
      shape: 'disc', radius: [0, 1], axis: 'up', cone: [0, 25], speed: [2, 5], drag: [1, 1.4], grav: -1.2, wind: 0.6, turb: [0.8, 1.6],
      life: [1.6, 3], size0: [0.07, 0.1], size1: [0.04, 0.06], aux: [0.04, 0.06], color0: [HOT.ember], color1: [HOT.emberCool], colT: 2,
      alpha: [1, 1], fadeOut: 0.7, add: 1,
    },
  ],
};

/**
 * The first 8-15 s of a wreck fire: a roiling column of flame 1.5-2.5 hull heights tall from the
 * hatches and engine deck (several ticks a second; `scale` = intensity).
 */
export const WRECK_BLAZE: Recipe = {
  id: 'wreck.blaze',
  stages: [{
    name: 'blaze', pool: 'fire', count: [2, 3], scale: { count: 0, size: 0.4, life: 0.3, speed: 0.3 }, shape: 'disc', radius: [0, 1.4],
    lift: [-0.5, 4.5], axis: 'up', cone: [0, 10], speed: [5, 9], drag: [1, 1.4], grav: -3, wind: 0.3, turb: [0.3, 0.8], life: [0.5, 0.85],
    size0: [4, 5.2], size1: [6.5, 8.5], grow: 1.3, spin: [0, 0.3], color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.7,
    alpha: [0.85, 1], fadeIn: 0.06, fadeOut: 1.2, variant: 2, fps: 22, add: 0.6,
  }],
};

/** One tick of the wreck's black smoke column (long band; `scale` = intensity). */
export const WRECK_SMOKE: Recipe = {
  id: 'wreck.smoke',
  stages: [{
    name: 'column', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.4, life: 0.2, speed: 0.4 }, smoky: true, band: 'long',
    shape: 'disc', radius: [0, 0.8], lift: [1, 2], axis: 'up', cone: [0, 15], speed: [4, 6], drag: [0.45, 0.6], grav: -0.7, wind: 0.95,
    turb: [3, 6], life: [24, 34], size0: [5, 6.5], size1: [30, 40], grow: 2.2, spin: [0.3, 0.9],
    color0: [PAL.oilBlack, PAL.soot], color1: [PAL.oilGrey, PAL.burstGrey], colT: 14, jitter: 0.1, alpha: [0.8, 0.9],
    fadeIn: 0.25, fadeOut: 1.5, variant: 1, heat: 4,
  }],
};

/** A late, thin smoulder (grey) once the fire is mostly out. */
export const WRECK_SMOULDER: Recipe = {
  id: 'wreck.smoulder',
  stages: [{
    ...WRECK_SMOKE.stages[0], name: 'smoulder', color0: [PAL.oilGrey, PAL.burstGrey], color1: [PAL.lingerGrey], alpha: [0.45, 0.6],
    size1: [9, 13], speed: [1.5, 3], heat: 0,
  }],
};

/** A cook-off pop inside the burning hull. */
export const WRECK_POP: Recipe = {
  id: 'wreck.pop',
  stages: [
    { ...VEHICLE_KILL.stages[0], name: 'popFlash', size0: [3, 4], size1: [5, 6], life: [0.06, 0.08] },
    { ...VEHICLE_KILL.stages[1], name: 'popFire', count: [2, 3], size0: [1.5, 2], size1: [3, 4], life: [0.3, 0.5] },
    { ...VEHICLE_KILL.stages[2], name: 'popSparks', count: [12, 18], speed: [10, 28] },
  ],
};
