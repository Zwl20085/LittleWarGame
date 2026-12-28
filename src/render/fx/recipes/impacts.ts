import type { Recipe } from '../recipeTypes';
import { HOT, PAL } from './palette';

/** The smallest hits, which need none of the template of the bursts (blast.ts): bullets into earth and water, a round turned away by a plate, a shell of the flak. */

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

/** Glancing hit on armour: a hard white flash and a fan of sparks, no fireball. */
export const IMPACT_RICOCHET: Recipe = {
  id: 'impact.ricochet',
  stages: [
    {
      name: 'flash', pool: 'fire', count: [1, 1], speed: [0, 0], grow: 0.6, color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
      size0: [1.5, 2], size1: [2.5, 3], life: [0.04, 0.06], lift: [0, 0], scale: { count: 0, size: 0 } },
    {
      name: 'fan', pool: 'streak', count: [10, 16], farCount: 0.2, minPx: 0.4, maxTier: 1, scale: { count: 0, speed: 0, size: 0 }, lift: [0.5, 1], axis: 'up', cone: [20, 85], speed: [15, 40], drag: [1.2, 1.8], grav: 9.8,
      life: [0.2, 0.45], size0: [0.16, 0.22], size1: [0.08, 0.1], aux: [0.03, 0.045], color0: [HOT.spark], color1: [HOT.sparkCool], colT: 0.35, alpha: [1, 1], fadeOut: 0.8, add: 1,
    },
  ],
};

/** 6.1 an anti-aircraft shell bursting in the air: a spark of fire and a dark ball of smoke that hangs and thins. */
export const IMPACT_FLAK: Recipe = {
  id: 'impact.flak',
  stages: [
    {
      name: 'flash', pool: 'fire', count: [1, 1], speed: [0, 0], grow: 0.6, color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
      size0: [2.2, 3], size1: [3.5, 4.5], life: [0.05, 0.08], lift: [0, 0], scale: { count: 0, size: 0 } },
    {
      name: 'ball', pool: 'smoke', count: [4, 6], farCount: 0.6, scale: { count: 0, size: 0 }, lift: [0, 0], shape: 'sphere', radius: [0.2, 0.8], axis: 'up', cone: [0, 180],
      speed: [1.5, 4], drag: [2.5, 3], grav: -0.1, wind: 0.8, turb: [0.2, 0.5], life: [2.2, 3.6], size0: [1.6, 2.2], size1: [4, 5.5], grow: 2,
      color0: [PAL.oilGrey], alpha: [0.75, 0.9], fadeOut: 1.4, variant: 1, heat: 0.4,
    },
  ],
};
