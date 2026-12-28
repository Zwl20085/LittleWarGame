import type { Recipe, StageSpec } from '../recipeTypes';
import { HOT, PAL } from './palette';

/**
 * Muzzle blasts. The event's forward axis is the barrel (elevated for mortars and howitzers).
 * Big guns: a white-hot flash, a flame tongue, a dense white-grey puff stretched along the
 * barrel and side puffs; the ground dust kicked under the muzzle is a separate recipe placed at
 * ground level (MUZZLE_DUST). Small arms: a small flash and a thin wisp.
 */

const flash = (size: number, life: number, k = 1): StageSpec => ({
  name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0 }, ahead: [0.4, 0.6], speed: [0, 0],
  life: [life * 0.8, life], size0: [size * 0.7, size * 0.8], size1: [size, size * 1.15], grow: 0.5,
  color0: [[HOT.flash[0] * k, HOT.flash[1] * k, HOT.flash[2] * k]], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
});

const tongue = (len: number): StageSpec => ({
  name: 'tongue', pool: 'fire', count: [3, 4], scale: { count: 0 }, ahead: [0.3, 0.8], axis: 'dir', cone: [0, 7], speed: [len * 6, len * 10],
  drag: [9, 12], life: [0.07, 0.12], size0: [len * 0.25, len * 0.35], size1: [len * 0.55, len * 0.7], grow: 1.5,
  color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.12, alpha: [0.9, 1], variant: 0, add: 0.8,
});

const gunSparks = (n: number): StageSpec => ({
  name: 'gunSparks', pool: 'streak', count: [n * 0.7, n], scale: { count: 0 }, farCount: 0.2, minPx: 0.5, maxTier: 1,
  ahead: [0.5, 1], axis: 'dir', cone: [0, 16], speed: [40, 75], drag: [2, 3], grav: 9.8, life: [0.1, 0.22],
  size0: [0.1, 0.14], size1: [0.06, 0.08], aux: [0.025, 0.035], color0: [HOT.spark], color1: [HOT.sparkCool], colT: 0.2,
  alpha: [1, 1], add: 1,
});

/**
 * Dense white-grey blast cloud stretched along the barrel: a few chains of puffs thrown down the
 * line of fire at falling speeds, so the cloud is long and dense, not a ball.
 */
const blast = (n: number, speed: number, size: number, life: number): StageSpec => ({
  name: 'blast', pool: 'smoke', count: [Math.max(1, n * 0.3), Math.max(1, n * 0.4)], scale: { count: 0 }, smoky: true, ahead: [0.5, 1.5],
  axis: 'dir', cone: [0, 10], chain: { links: 5, rootSpeed: 0.15, tipSize: 0.8, tipColor: [PAL.gunGrey] },
  speed: [speed * 0.8, speed * 1.1], drag: [2.6, 3.4], grav: -0.25, wind: 0.6, turb: [0.3, 0.8], life: [life * 0.7, life],
  size0: [size * 0.3, size * 0.4], size1: [size * 0.85, size * 1.05], grow: 2.4, spin: [0.1, 0.5],
  color0: [PAL.gunWhite, PAL.gunGrey], jitter: 0.06, alpha: [0.8, 0.92], fadeIn: 0.03, fadeOut: 1.3, variant: 1, heat: 0.8,
});

/** Puffs blown sideways off the muzzle (the blast opens square to the barrel). */
const sidePuffs = (n: number, speed: number, size: number, life: number): StageSpec => ({
  ...blast(n, speed, size, life), name: 'side', chain: undefined, count: [n * 0.8, n], cone: [55, 95], speed: [speed * 0.5, speed],
  size1: [size * 0.6, size * 0.8], alpha: [0.6, 0.75],
});

export const MUZZLE_TANK: Recipe = {
  id: 'muzzle.tank',
  stages: [flash(4.6, 0.08), tongue(4.5), gunSparks(12), blast(9, 26, 10, 6), sidePuffs(6, 9, 6.5, 4.5)],
};

export const MUZZLE_GUN: Recipe = {
  id: 'muzzle.gun',
  stages: [flash(4, 0.07), tongue(3.6), gunSparks(10), blast(8, 22, 8, 5), sidePuffs(5, 8, 5.5, 4)],
};

export const MUZZLE_MORTAR: Recipe = {
  id: 'muzzle.mortar',
  stages: [flash(3, 0.07), tongue(2.5), blast(6, 10, 4, 3.5)],
};

export const MUZZLE_HOWITZER: Recipe = {
  id: 'muzzle.howitzer',
  stages: [flash(8, 0.12, 1.2), tongue(7), gunSparks(14), blast(12, 22, 9, 6), sidePuffs(8, 8, 7, 5)],
};

/** A rocket leaving its tube: no blast ahead, but its flame and a long bank of smoke thrown back over the launcher. */
export const MUZZLE_SALVO: Recipe = {
  id: 'muzzle.salvo',
  stages: [flash(5, 0.14, 0.9), { ...tongue(5), name: 'tail', ahead: [-3.5, -2.5], speed: [-34, -22] }, { ...blast(9, -20, 9, 7), name: 'back', ahead: [-4, -2.5] }, sidePuffs(3, 6, 6, 6)],
};

/** A ballistic missile lifts off its truck: a burst of fire on the ground, and a bank of white smoke that rolls out from it on all sides and hangs. */
export const MUZZLE_MISSILE: Recipe = {
  id: 'muzzle.missile',
  stages: [
    { ...flash(17, 0.5, 1.1), life: [0.6, 0.8], lift: [1.5, 2.5] },
    {
      name: 'fire', pool: 'fire', count: [14, 18], scale: { count: 0 }, delay: [0, 1.6], shape: 'disc', radius: [0, 2], lift: [0.5, 2], axis: 'radial', cone: [0, 20], speed: [10, 22],
      drag: [4, 6], life: [0.3, 0.6], size0: [3, 4.5], size1: [6, 9], grow: 1.6, spin: [0.5, 2], color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.3, alpha: [0.9, 1], fadeOut: 1, variant: 0, add: 0.6,
    },
    {
      name: 'roll', pool: 'smoke', count: [46, 60], scale: { count: 0 }, delay: [0, 2.4], shape: 'ring', radius: [1, 3], lift: [1, 2.6], axis: 'radial', cone: [0, 9], speed: [16, 34],
      drag: [1.1, 1.7], wind: 0.35, turb: [0.6, 1.6], life: [7, 13], size0: [4, 6], size1: [15, 22], grow: 2.1, spin: [0.1, 0.4], color0: [PAL.gunWhite, PAL.gunGrey, PAL.dustPale], jitter: 0.06,
      alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.3, variant: 1, heat: 0.5,
    },
    {
      name: 'stem', pool: 'smoke', count: [12, 16], scale: { count: 0 }, delay: [0.2, 2], shape: 'disc', radius: [0, 2], lift: [2, 7], axis: 'up', cone: [0, 20], speed: [3, 9],
      drag: [1, 1.6], grav: -0.3, wind: 0.4, turb: [0.6, 1.4], life: [7, 12], size0: [5, 7], size1: [13, 18], grow: 1.9, spin: [0.1, 0.4], color0: [PAL.gunWhite, PAL.gunGrey], jitter: 0.06,
      alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.3, variant: 1, heat: 0.6,
    },
  ],
};

/** Dust kicked off the ground by a big gun's blast (placed at ground level under the muzzle). */
export const MUZZLE_DUST: Recipe = {
  id: 'muzzle.dust',
  stages: [{
    name: 'kick', pool: 'smoke', count: [6, 9], ahead: [1.5, 3], lift: [0.3, 0.5], shape: 'disc', radius: [0.5, 1.5], axis: 'radial',
    cone: [0, 10], speed: [5, 11], drag: [2.6, 3.2], wind: 0.4, life: [1.6, 2.6], size0: [1.2, 1.6], size1: [3.5, 5], grow: 2,
    color0: [PAL.dustPale, PAL.dust], alpha: [0.45, 0.6], fadeOut: 1.4, variant: 0,
  }],
};

export const MUZZLE_RIFLE: Recipe = {
  id: 'muzzle.rifle',
  stages: [
    { ...flash(0.6, 0.04, 0.6), minPx: 1, ahead: [0.1, 0.2] },
    {
      name: 'wisp', pool: 'smoke', count: [0.3, 0.5], scale: { count: 0 }, smoky: true, maxTier: 1, minPx: 2, farCount: 0,
      axis: 'dir', cone: [0, 25], speed: [1, 2], drag: [2, 2], wind: 0.6, life: [0.9, 1.4], size0: [0.2, 0.3], size1: [0.7, 1],
      grow: 2, color0: [PAL.gunGrey], alpha: [0.15, 0.22], fadeOut: 1.4, variant: 0,
    },
  ],
};

export const MUZZLE_MG: Recipe = {
  id: 'muzzle.mg',
  stages: [
    { ...flash(1.2, 0.05, 0.8), minPx: 1, ahead: [0.1, 0.3] },
    { ...gunSparks(2), minPx: 1, speed: [20, 35] },
    {
      name: 'wisp', pool: 'smoke', count: [0.4, 0.6], scale: { count: 0 }, smoky: true, maxTier: 1, minPx: 2, farCount: 0,
      axis: 'dir', cone: [0, 25], speed: [1.5, 3], drag: [2, 2], wind: 0.6, life: [1, 1.6], size0: [0.3, 0.45], size1: [1.3, 1.9],
      grow: 2, color0: [PAL.gunWhite, PAL.gunGrey], alpha: [0.25, 0.35], fadeOut: 1.4, variant: 0,
    },
  ],
};
