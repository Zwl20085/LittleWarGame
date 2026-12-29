import type { Rgb } from '../recipeTypes';

/** sRGB hex → linear RGB, times `k` (HDR emitters use k > 1). Pure (no three.js). */
export function lin(hex: string, k = 1): Rgb {
  const v = parseInt(hex.replace('#', ''), 16);
  const ch = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [ch((v >> 16) & 255) * k, ch((v >> 8) & 255) * k, ch(v & 255) * k];
}

/** Grey of strength k (fire tint: strength is temperature × brightness, see FIRE_FRAG). */
export const heat = (k: number, r = 1, g = 1, b = 1): Rgb => [k * r, k * g, k * b];

/**
 * The colour story: white-hot cores, orange fire, tan and brown earth, grey-to-black smoke,
 * white gun smoke. Albedos are linear (the smoke shader lights them); emitters are HDR.
 */
export const PAL = {
  // Earth thrown out of a crater: tan near the surface, dark brown below.
  earthTan: lin('#8f8068'),
  earthBrown: lin('#6a5a48'),
  earthDark: lin('#4a3f33'),
  earthPale: lin('#a09884'),
  earthTip: lin('#978d7a'),
  clod: lin('#3f3326'),
  clodDark: lin('#2c241c'),
  wood: lin('#6b5238'),
  // Smoke.
  gunWhite: lin('#ece8e0'),
  gunGrey: lin('#d2ccc2'),
  burstGrey: lin('#8f877b'),
  burstBrown: lin('#857560'),
  lingerGrey: lin('#9c958a'),
  // (neutral: no beige in smoke that stays)
  smokeLight: lin('#a7a6a3'),
  smokeGrey: lin('#8a8987'),
  smokeDark: lin('#5e5d5b'),
  soot: lin('#2a2723'),
  oilBlack: lin('#1a1816'),
  oilGrey: lin('#3e3a35'),
  dustPale: lin('#c2b496'),
  dust: lin('#b0a07f'),
  snow: lin('#dfe3e8'),
  snowDirty: lin('#b3afa8'),
  // Buildings.
  plaster: lin('#d0c7b6'),
  masonry: lin('#a99f8f'),
  masonryDark: lin('#7f766a'),
  brick: lin('#8a4a32'),
  rubble: lin('#5e564c'),
  // Metal and water.
  metal: lin('#3a3631'),
  metalHot: lin('#5a4a3c'),
  water: lin('#e9eeec'),
  foam: lin('#dfe6e2'),
} as const;

/** Emissive tints (HDR): strength in the max channel (FIRE_FRAG reads it as temperature × gain). */
export const HOT = {
  flash: heat(7, 1, 0.97, 0.9),
  flashWarm: heat(4, 1, 0.85, 0.65),
  fireball: heat(4.5, 1, 0.95, 0.85),
  fireballCool: heat(0.35, 1, 0.9, 0.8),
  flame: heat(2.6, 1, 0.78, 0.5),
  flameCool: heat(1, 1, 0.7, 0.45),
  groundGlow: heat(1.6, 1, 0.55, 0.25),
  // Sparks and tracers are coloured directly (streak shader).
  spark: [7, 4.6, 2.2] as Rgb,
  sparkCool: [2.6, 0.9, 0.25] as Rgb,
  ember: [5, 1.9, 0.45] as Rgb,
  emberCool: [1.4, 0.3, 0.05] as Rgb,
  tracerMg: [7, 3.4, 1.1] as Rgb,
  tracerAp: [8, 6, 3.5] as Rgb,
  tracerRifle: [2.5, 2.1, 1.5] as Rgb,
  shellHead: [9, 6.5, 3.5] as Rgb,
} as const;
