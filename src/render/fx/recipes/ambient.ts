import type { Recipe, StageSpec } from '../recipeTypes';
import { HOT, PAL } from './palette';

/**
 * Building hits and collapses, ground fires and smouldering craters, and the quiet ambient
 * effects (track dust, chimney and locomotive smoke, work sites, infantry falling, town fires,
 * the battlefield haze). Stream recipes run once per tick of their stream.
 */

const MASONRY_DUST: StageSpec = {
  name: 'masonryDust', pool: 'smoke', count: [18, 24], scale: { count: 0.4 },
  shape: 'sphere', radius: [1, 3], axis: 'radial', cone: [-40, 20], speed: [5, 11], drag: [1.4, 1.9], grav: 1.8, wind: 0.6,
  turb: [0.6, 1.2], life: [6, 10], size0: [4, 5], size1: [12, 16], grow: 2, spin: [0.1, 0.4],
  color0: [PAL.masonry, PAL.plaster, PAL.masonryDark], jitter: 0.08, alpha: [0.8, 0.92], fadeIn: 0.04, fadeOut: 1.3, variant: 1,
};

const MASONRY_CHUNKS: StageSpec = {
  name: 'chunks', pool: 'debris', count: [10, 14], farCount: 0.3, maxTier: 1, shape: 'sphere', radius: [0.2, 0.6],
  axis: 'radial', cone: [-10, 50], speed: [5, 13], drag: [0.2, 0.3], grav: 9.8, life: [12, 14], size0: [0.3, 0.7], size1: [0.25, 0.55],
  aux: [0.15, 0.3], spin: [4, 11], color0: [PAL.masonry, PAL.masonryDark, PAL.brick, PAL.rubble], jitter: 0.1, alpha: [1, 1], land: true,
  onLand: {
    name: 'chunkDust', pool: 'smoke', count: [0.5, 0.7], scale: { count: 0 }, minPx: 2, maxTier: 0, lift: [0.2, 0.3], speed: [0.5, 1],
    drag: [2, 2], life: [1, 1.6], size0: [0.5, 0.7], size1: [1.5, 2.2], grow: 2.5, color0: [PAL.masonry], alpha: [0.5, 0.6], fadeOut: 1.4, variant: 0,
  },
};

const CHIPS: StageSpec = {
  name: 'chips', pool: 'streak', count: [20, 30], farCount: 0.2, minPx: 0.5, maxTier: 1, axis: 'radial', cone: [-20, 60], speed: [10, 26],
  drag: [0.6, 1], grav: 9.8, life: [0.8, 1.6], size0: [0.1, 0.16], size1: [0.1, 0.16], aux: [0.02, 0.03],
  color0: [PAL.plaster, PAL.masonryDark, PAL.brick], alpha: [1, 1], land: true, fadeOut: 2,
};

/** Shell on a roof or wall: flash, a grey brick-and-plaster cloud rolling down the façade, chunks. */
export const IMPACT_BUILDING: Recipe = {
  id: 'impact.building',
  stages: [
    {
      name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0 }, speed: [0, 0], life: [0.06, 0.09], size0: [4, 5], size1: [6.5, 8],
      grow: 0.6, color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
    },
    {
      name: 'fire', pool: 'fire', count: [2, 3], scale: { count: 0 }, shape: 'sphere', radius: [0.2, 0.6], axis: 'radial', cone: [-20, 40],
      speed: [2, 5], drag: [4, 5], life: [0.2, 0.32], size0: [1.8, 2.4], size1: [4, 5], grow: 2, color0: [HOT.fireball],
      color1: [HOT.fireballCool], colT: 0.25, alpha: [0.95, 1], variant: 1, add: 0.55,
    },
    MASONRY_DUST, MASONRY_CHUNKS, CHIPS,
  ],
};

/** A building comes down: a big slow pale cloud rolling out, rubble, then a lingering column. */
export const COLLAPSE: Recipe = {
  id: 'collapse',
  stages: [
    { ...MASONRY_DUST, name: 'collapseDust', count: [20, 26], radius: [1, 4], speed: [2, 6], grav: 0.4, life: [10, 16], size0: [4, 5], size1: [13, 18] },
    {
      name: 'billow', pool: 'smoke', count: [12, 16], shape: 'ring', radius: [2, 4], lift: [-2, 0], axis: 'radial', cone: [0, 6], speed: [8, 14],
      drag: [2, 2.6], wind: 0.6, turb: [0.5, 1], life: [7, 10], size0: [3, 4], size1: [10, 13], grow: 2, color0: [PAL.plaster, PAL.masonry],
      alpha: [0.75, 0.85], fadeOut: 1.3, variant: 0,
    },
    { ...MASONRY_CHUNKS, name: 'rubble', count: [22, 30], speed: [6, 16] },
    {
      name: 'column', pool: 'smoke', count: [2, 3], smoky: true, band: 'long', lift: [4, 8], speed: [1, 2], drag: [0.5, 0.5], grav: -0.4, wind: 0.95,
      turb: [2, 3], life: [24, 34], size0: [6, 8], size1: [16, 22], grow: 1.5, color0: [PAL.lingerGrey], alpha: [0.4, 0.5], fadeIn: 1.5,
      fadeOut: 1.2, variant: 0,
    },
  ],
};

/** A patch of burning ground after a big hit (stream tick; `scale` = intensity). */
export const GROUND_FIRE: Recipe = {
  id: 'ground.fire',
  stages: [
    {
      name: 'flame', pool: 'fire', count: [1, 1], scale: { count: 0, size: 0.6, life: 0.3, speed: 0.3 }, shape: 'disc', radius: [0, 1.5],
      lift: [0.2, 0.4], axis: 'up', cone: [0, 10], speed: [0.8, 1.6], drag: [1, 1], grav: -1.5, wind: 0.3, life: [0.5, 0.8],
      size0: [0.8, 1.1], size1: [1.2, 1.7], grow: 1.2, color0: [HOT.flame], color1: [HOT.flameCool], colT: 0.6, alpha: [0.85, 1],
      fadeIn: 0.08, fadeOut: 1.2, variant: 2, fps: 22, add: 0.65,
    },
    {
      name: 'smoke', pool: 'smoke', count: [0.35, 0.5], scale: { count: 0, size: 0.5 }, smoky: true, shape: 'disc', radius: [0, 1.5], lift: [1, 1.5],
      speed: [1.2, 2], drag: [0.6, 0.8], grav: -0.5, wind: 0.95, turb: [1, 2], life: [8, 12], size0: [1.2, 1.6], size1: [5, 7], grow: 1.6,
      color0: [PAL.oilGrey, PAL.soot], color1: [PAL.burstGrey], colT: 6, alpha: [0.55, 0.7], fadeIn: 0.2, fadeOut: 1.4, variant: 1, heat: 1.5,
    },
  ],
};

/** Thin grey smoke rising from a hot crater (stream tick). */
export const SMOULDER: Recipe = {
  id: 'smoulder',
  stages: [{
    name: 'wisp', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.5 }, smoky: true, maxTier: 1, shape: 'disc', radius: [0, 1.5],
    lift: [0.3, 0.6], speed: [0.8, 1.4], drag: [0.6, 0.8], grav: -0.4, wind: 0.95, turb: [1, 2], life: [8, 12], size0: [1, 1.4],
    size1: [5, 7], grow: 1.6, color0: [PAL.lingerGrey, PAL.burstGrey], alpha: [0.3, 0.42], fadeIn: 0.5, fadeOut: 1.3, variant: 0,
  }],
};

/** Battlefield haze: one huge, faint, slow puff over a well-shelled area (merged from many hits). */
export const HAZE: Recipe = {
  id: 'haze',
  stages: [{
    name: 'haze', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.5, life: 0 }, smoky: true, band: 'long', lift: [5, 9],
    speed: [0.2, 0.4], drag: [0.5, 0.5], grav: -0.1, wind: 0.85, turb: [4, 8], life: [55, 80], size0: [26, 32], size1: [50, 64],
    grow: 1.3, spin: [0.01, 0.04], color0: [PAL.lingerGrey, PAL.burstGrey], alpha: [0.3, 0.38], fadeIn: 6, fadeOut: 1.3, variant: 0,
  }],
};

export const INFANTRY_DOWN: Recipe = {
  id: 'infantry.down',
  stages: [{
    name: 'dust', pool: 'smoke', count: [1, 2], scale: { count: 0 }, smoky: true, maxTier: 1, minPx: 2, shape: 'disc', radius: [0, 1],
    lift: [0.3, 0.5], axis: 'radial', cone: [0, 20], speed: [1, 2], drag: [2, 2], wind: 0.4, life: [1, 1.6], size0: [0.6, 0.8],
    size1: [1.8, 2.4], grow: 2, color0: [PAL.dust], alpha: [0.4, 0.5], fadeOut: 1.4, variant: 0,
  }],
};

export const TRACK_DUST: Recipe = {
  id: 'track.dust',
  stages: [{
    name: 'dust', pool: 'smoke', count: [1, 1], scale: { count: 0 }, smoky: true, minPx: 2, shape: 'disc', radius: [0, 1.2],
    lift: [0.3, 0.5], speed: [0.3, 0.8], drag: [1.5, 1.5], wind: 0.6, turb: [0.3, 0.8], life: [1.8, 2.8], size0: [1, 1.4],
    size1: [3.5, 5], grow: 1.8, color0: [PAL.dustPale], alpha: [0.28, 0.36], fadeIn: 0.15, fadeOut: 1.4, variant: 0,
  }],
};

export const CHIMNEY: Recipe = {
  id: 'chimney',
  stages: [{
    name: 'wisp', pool: 'smoke', count: [1, 1], scale: { count: 0 }, smoky: true, minPx: 2, shape: 'disc', radius: [0, 0.3],
    speed: [1.2, 1.8], drag: [0.4, 0.5], grav: -0.3, wind: 0.95, turb: [0.8, 1.5], life: [7, 10], size0: [1.2, 1.6], size1: [6, 8],
    grow: 1.5, color0: [PAL.gunGrey, PAL.lingerGrey], alpha: [0.25, 0.32], fadeIn: 0.3, fadeOut: 1.2, variant: 0,
  }],
};

export const WORK_SITE: Recipe = {
  id: 'work.site',
  stages: [{
    name: 'splash', pool: 'smoke', count: [1, 1], scale: { count: 0 }, minPx: 2, shape: 'disc', radius: [0, 2], axis: 'up', cone: [0, 30],
    speed: [2, 3], drag: [1, 1], grav: 6, life: [0.7, 1], size0: [0.5, 0.7], size1: [1.4, 1.8], grow: 2, color0: [PAL.foam, PAL.dustPale],
    alpha: [0.45, 0.55], fadeOut: 1.3, variant: 0,
  }],
};

/** Town fires (townFires.ts heat model): a wind-bent smoke column puff and flames at its base. */
export const TOWN_SMOKE: Recipe = {
  id: 'town.smoke',
  stages: [{
    name: 'column', pool: 'smoke', count: [1, 1], scale: { count: 0, size: 0.4 }, smoky: true, band: 'long', shape: 'disc', radius: [0, 1.5],
    speed: [2.5, 4], drag: [0.3, 0.4], grav: -0.4, wind: 0.95, turb: [2, 4], life: [18, 24], size0: [6, 8], size1: [22, 28], grow: 1.8,
    spin: [0.2, 0.6], color0: [PAL.oilGrey, PAL.soot], color1: [PAL.burstGrey, PAL.lingerGrey], colT: 10, alpha: [0.6, 0.75], fadeIn: 0.3, fadeOut: 1.3,
    variant: 1, heat: 1,
  }],
};

export const TOWN_FIRE: Recipe = {
  id: 'town.fire',
  stages: [{ ...GROUND_FIRE.stages[0], name: 'townFlame', size0: [1.8, 2.4], size1: [2.6, 3.4], radius: [0, 2] }],
};
