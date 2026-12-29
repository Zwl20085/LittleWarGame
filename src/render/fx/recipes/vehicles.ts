import type { Recipe } from '../recipeTypes';
import { blast } from './blast';
import { HOT } from './palette';

/**
 * The burning wreck (the explosion that starts it is a burst: blast.ts `vehicle`). A stream (streams.ts) runs these per-tick recipes
 * at a rate that falls with the fire's intensity: a standing flame, embers, now and then a cook-off pop; its smoke is a column
 * (columns.ts). `scale` carries intensity.
 */

/** One tick of a burning wreck's flame (several per second; `scale` = intensity 0..1). */
export const WRECK_FLAME: Recipe = {
  id: 'wreck.flame',
  stages: [
    {
      name: 'flame', pool: 'fire', count: [1, 1], scale: { count: 0, size: 0.6, life: 0.3, speed: 0.3 }, shape: 'disc', radius: [0, 0.8],
      lift: [0, 0.8], axis: 'up', cone: [0, 12], speed: [1.5, 3], drag: [1, 1.5], grav: -2.5, wind: 0.25, life: [0.55, 0.9],
      size0: [5, 6.2], size1: [7, 8.5], grow: 1.2, spin: [0, 0.15], color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.8,
      alpha: [0.85, 1], fadeIn: 0.08, fadeOut: 1.2, variant: 2, upright: true, fps: 20, add: 0.65,
    },
    {
      // Licking tongues: smaller flames thrown up off the main jet.
      name: 'lick', pool: 'fire', count: [0.5, 0.8], scale: { count: 0, size: 0.6, life: 0.3, speed: 0.3 }, farCount: 0, shape: 'disc', radius: [0.3, 1.5],
      lift: [0.5, 1.5], axis: 'up', cone: [0, 25], speed: [3, 6], drag: [1.5, 2], grav: -3, wind: 0.4, life: [0.35, 0.6],
      size0: [2, 2.8], size1: [3, 4], grow: 1.5, spin: [0.2, 0.6], color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.5,
      alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.4, variant: 2, upright: true, fps: 24, add: 0.7,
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
    alpha: [0.85, 1], fadeIn: 0.06, fadeOut: 1.2, variant: 2, upright: true, fps: 22, add: 0.6,
  }],
};

/** A cook-off pop inside the burning hull: a burst of the template, very small. */
export const WRECK_POP: Recipe = blast('wreck.pop', {
  flash: 6, flashS: 0.07, sparks: { n: 15, speed: 19, life: 0.7, size: 0.27, glow: false }, fire: { n: 3, size: 3.4, life: 0.4, out: 7 },
});
