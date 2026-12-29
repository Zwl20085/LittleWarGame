import type { Recipe, Rgb, StageSpec } from '../recipeTypes';
import { HOT, PAL } from './palette';

/**
 * The one template of every muzzle: flash, tongue of flame, sparks, a cloud blown down the line of fire (or back, for a
 * rocket), puffs blown out to the sides, and what rolls out over the ground. A `MuzzleLook` says how much of each; a new gun
 * is a row of numbers (or an old row at another scale: arsenal.ts). The event's forward axis is the barrel. The dust kicked
 * up under the muzzle is a recipe of its own, placed on the ground (MUZZLE_DUST).
 */
export interface MuzzleLook {
  /** Width of the flash (m), its life (s) and brightness. */
  readonly flash: readonly [number, number, number?];
  /** Length of the tongue (m); below 0: out of the back. */
  readonly tongue?: number;
  readonly sparks?: number;
  /** The cloud: strings of puffs, speed (m/s; below 0: thrown back), width at the end (m), life (s). */
  readonly cloud?: readonly [number, number, number, number];
  /** Side puffs: the same four. */
  readonly side?: readonly [number, number, number, number];
  /** Fire and smoke that roll out from under a missile for `s` seconds: pictures, speed (m/s), size (m), life (s). */
  readonly roll?: { readonly n: number; readonly speed: number; readonly size: number; readonly life: number; readonly s: number };
  /** A small arm: only a wisp now and then (chance, size, opacity). */
  readonly wisp?: readonly [number, number, number];
}

const range = (v: number, k: number): readonly [number, number] => (v < 0 ? [v * (1 + k), v * (1 - k)] : [v * (1 - k), v * (1 + k)]);

function muzzle(id: string, m: MuzzleLook, smoke: readonly Rgb[]): Recipe {
  const [size, life, k = 1] = m.flash;
  const small = !!m.wisp;
  const s: StageSpec[] = [{
    name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0 }, ahead: small ? [0.1, 0.3] : [0.4, 0.6], speed: [0, 0], life: [life * 0.8, life], size0: [size * 0.7, size * 0.8], size1: [size, size * 1.15], grow: 0.5,
    color0: [[HOT.flash[0] * k, HOT.flash[1] * k, HOT.flash[2] * k]], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1, ...(small ? { minPx: 1 } : {}),
  }];
  if (m.tongue) {
    const len = Math.abs(m.tongue);
    s.push({
      name: 'tongue', pool: 'fire', count: [3, 4], scale: { count: 0 }, ahead: m.tongue < 0 ? [-3.5, -2.5] : [0.3, 0.8], axis: 'dir', cone: [0, 7], speed: range(m.tongue * 8, 0.25), drag: [9, 12], life: [0.07, 0.13],
      size0: range(len * 0.24, 0.15), size1: range(len * 0.5, 0.12), grow: 1.5, color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.12, alpha: [0.9, 1], variant: 0, add: 0.8,
    });
  }
  if (m.sparks) s.push({
    name: 'gunSparks', pool: 'streak', count: [m.sparks * 0.7, m.sparks], scale: { count: 0 }, farCount: 0.2, minPx: small ? 1 : 0.5, maxTier: 1, ahead: [0.5, 1], axis: 'dir', cone: [0, 16], speed: small ? [20, 35] : [40, 75], drag: [2, 3], grav: 9.8,
    life: [0.1, 0.22], size0: [0.1, 0.14], size1: [0.06, 0.08], aux: [0.025, 0.035], color0: [HOT.spark], color1: [HOT.sparkCool], colT: 0.2, alpha: [1, 1], add: 1,
  });
  const puff = (name: string, q: readonly [number, number, number, number], sideways: boolean): StageSpec => ({
    // (down the barrel: strings of puffs, the front one fastest, so that the cloud is long and dense and no ball)
    name, pool: 'smoke', count: range(q[0], 0.15), scale: { count: 0 }, smoky: true, ahead: q[1] < 0 ? [-4, -2.5] : [0.5, 1.5], axis: 'dir', cone: sideways ? [55, 95] : [0, 9],
    ...(sideways ? {} : { chain: { links: 3, rootSpeed: 0.2, tipSize: 0.75, tipColor: smoke } }), speed: sideways ? range(q[1] * 0.75, 0.33) : range(q[1] * 0.95, 0.15), drag: [2.6, 3.4], grav: -0.25, wind: 0.6, turb: [0.3, 0.8],
    life: range(q[3] * 0.85, 0.18), size0: range(q[2] * 0.36, 0.15), size1: range(q[2], 0.12), grow: 2.4, spin: [0.1, 0.5], color0: smoke, jitter: 0.06, alpha: sideways ? [0.55, 0.7] : [0.75, 0.88], fadeIn: 0.03, fadeOut: 1.3, variant: 0, heat: 1.4, heatS: 0.16,
  });
  if (m.cloud) s.push(puff('cloud', m.cloud, false));
  if (m.side) s.push(puff('side', m.side, true));
  if (m.roll) {
    const q = m.roll;
    s.push({
      name: 'burn', pool: 'fire', count: range(q.n * 0.35, 0.15), scale: { count: 0 }, delay: [0, q.s * 0.7], shape: 'disc', radius: [0, 2], lift: [0.5, 2], axis: 'radial', cone: [0, 20], speed: range(q.speed * 0.6, 0.35), drag: [4, 6],
      life: [0.3, 0.6], size0: range(q.size * 0.2, 0.2), size1: range(q.size * 0.4, 0.2), grow: 1.6, spin: [0.5, 2], color0: [HOT.fireball], color1: [HOT.fireballCool], colT: 0.3, alpha: [0.9, 1], fadeOut: 1, variant: 0, add: 0.6,
    }, {
      name: 'roll', pool: 'smoke', count: range(q.n, 0.12), scale: { count: 0 }, delay: [0, q.s], shape: 'ring', radius: [1, 3], lift: [1, 2.6], axis: 'radial', cone: [0, 9], speed: range(q.speed, 0.35), drag: [1.1, 1.7], wind: 0.35, turb: [0.6, 1.6],
      life: range(q.life, 0.28), size0: range(q.size * 0.3, 0.2), size1: range(q.size, 0.18), grow: 2.1, spin: [0.1, 0.4], color0: [PAL.gunWhite, PAL.gunGrey, PAL.dustPale], jitter: 0.06, alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.2, variant: 0, heat: 3, heatS: 0.5,
    }, {
      name: 'stem', pool: 'smoke', count: range(q.n * 0.3, 0.15), scale: { count: 0 }, delay: [0.2, q.s * 0.85], shape: 'disc', radius: [0, 2], lift: [2, 7], axis: 'up', cone: [0, 20], speed: [3, 9], drag: [1, 1.6], grav: -0.3, wind: 0.4, turb: [0.6, 1.4],
      life: range(q.life * 0.95, 0.25), size0: range(q.size * 0.32, 0.15), size1: range(q.size * 0.85, 0.15), grow: 1.9, spin: [0.1, 0.4], color0: [PAL.gunWhite, PAL.gunGrey], jitter: 0.06, alpha: [0.8, 0.95], fadeIn: 0.05, fadeOut: 1.2, variant: 0, heat: 3, heatS: 0.5,
    });
  }
  if (m.wisp) s.push({
    name: 'wisp', pool: 'smoke', count: [m.wisp[0] * 0.75, m.wisp[0] * 1.25], scale: { count: 0 }, smoky: true, maxTier: 1, minPx: 2, farCount: 0, axis: 'dir', cone: [0, 25], speed: [1, 2.6], drag: [2, 2], wind: 0.6, life: [0.9, 1.5],
    size0: range(m.wisp[1] * 0.25, 0.2), size1: range(m.wisp[1], 0.2), grow: 2, color0: smoke, alpha: range(m.wisp[2], 0.18), fadeOut: 1.4, variant: 2,
  });
  return { id, stages: s };
}

/** Every kind of muzzle (arsenal.ts gives each weapon one of them). */
export const MUZZLES = {
  tank: { flash: [4.6, 0.08], tongue: 4.5, sparks: 12, cloud: [3, 26, 14, 5.5], side: [5, 10, 11, 4.2] },
  gun: { flash: [4, 0.07], tongue: 3.6, sparks: 10, cloud: [2.6, 22, 11, 4.8], side: [4, 9, 9, 3.8] },
  mortar: { flash: [3, 0.07], tongue: 2.5, cloud: [2, 10, 6.5, 3.2] },
  howitzer: { flash: [8, 0.12, 1.2], tongue: 7, sparks: 14, cloud: [3.4, 26, 14, 5.5], side: [6, 11, 12, 4.8] },
  /** A railway gun: a ball of fire at the muzzle, a long bank of smoke down the line of fire and to both sides. */
  rail: { flash: [13, 0.3, 1.4], tongue: 13, sparks: 30, cloud: [6, 32, 22, 9], side: [11, 15, 19, 8] },
  // (no blast ahead: its flame, and a long bank of smoke thrown back over the launcher)
  rocket: { flash: [6, 0.16, 0.9], tongue: -5.5, sparks: 8, cloud: [2.6, -26, 15, 6.5], side: [3, 8, 12, 5.5] },
  missile: { flash: [17, 0.8, 1.1], roll: { n: 40, speed: 27, size: 30, life: 10, s: 2.4 } },
  rifle: { flash: [0.6, 0.04, 0.6], wisp: [0.4, 0.9, 0.2] },
  mg: { flash: [1.2, 0.05, 0.8], sparks: 2, wisp: [0.5, 1.7, 0.32] },
} as const satisfies Record<string, MuzzleLook>;
export type MuzzleId = keyof typeof MUZZLES;
export const muzzleRecipe = (id: MuzzleId): string => `muzzle.${id}`;

/** Dust kicked off the ground by a big gun's blast (placed at ground level under the muzzle). */
const MUZZLE_DUST: Recipe = {
  id: 'muzzle.dust',
  stages: [{
    name: 'kick', pool: 'smoke', count: [5, 7], ahead: [1.5, 3], lift: [0.4, 0.7], shape: 'disc', radius: [0.5, 1.5], axis: 'radial',
    cone: [0, 10], speed: [5, 11], drag: [2.6, 3.2], wind: 0.4, life: [1.8, 2.8], size0: [1.4, 1.9], size1: [4.5, 6], grow: 2,
    color0: [PAL.dustPale, PAL.dust], alpha: [0.5, 0.65], fadeOut: 1.3, variant: 0,
  }],
};

/** Summer: the smoke of the guns takes the colour of the dust; over snow it stays pale. */
export const muzzleRecipes = (winter: boolean): Recipe[] => [
  ...(Object.entries(MUZZLES) as [MuzzleId, MuzzleLook][]).map(([id, m]) => muzzle(muzzleRecipe(id), m, winter || m.wisp || id === 'rocket' ? [PAL.gunWhite, PAL.gunGrey] : [PAL.dustPale, PAL.dust])),
  MUZZLE_DUST,
];
