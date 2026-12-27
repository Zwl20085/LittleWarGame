import { NEUTRAL_GRADE, type Grade } from './post/postSettings';

/**
 * Lighting presets (5.0 Phase 1): every light colour, intensity and sun angle of the day cycle,
 * the camera-side fill and the colour grade, in one data file. A preset's stops are sampled by
 * `daylightAt` (timeOfDay.ts) at the day phase (0 dawn, 0.5 noon, 1 dusk).
 */
export interface LightStop {
  readonly at: number;
  /** Sun azimuth on the ground plane (deg, atan2(z, x)) and elevation above the horizon (deg). */
  readonly az: number;
  readonly el: number;
  readonly sun: string;
  readonly sunI: number;
  readonly sky: string;
  readonly hemiI: number;
  readonly ground: string;
  readonly haze: string;
  /** Backdrop: centre and rim of the vignette, and the sky tint washed over its top. */
  readonly bgIn: string;
  readonly bgOut: string;
  readonly bgSky: string;
}

export interface LightPreset {
  readonly stops: readonly LightStop[];
  /** Shadowless fill from the default camera side (see LIGHT in atmosphere.ts). */
  readonly fillColor: string;
  readonly fillIntensity: number;
  /** Colour grade applied by the post chain (ignored with `?post=off`). */
  readonly grade: Grade;
}

export type LightPresetName = 'classic' | 'lowSun';

/**
 * 3.0-4.x light (Phase 1a look, `?post=off`): stop 0.78 reproduces the 2.x constants in
 * atmosphere.ts exactly.
 */
const CLASSIC: LightPreset = {
  stops: [
    { at: 0, az: -32, el: 21, sun: '#ffc79c', sunI: 2.0, sky: '#d5dbe4', hemiI: 0.98, ground: '#5e5446', haze: '#c9cbcc', bgIn: '#828189', bgOut: '#35363b', bgSky: '#b9c3d0' },
    { at: 0.5, az: -96, el: 58, sun: '#fff2dc', sunI: 2.45, sky: '#e5e8e6', hemiI: 1.04, ground: '#6b5c43', haze: '#d6d0c0', bgIn: '#8e897c', bgOut: '#3f3b34', bgSky: '#c9cdc8' },
    { at: 0.78, az: -147.65, el: 43.3, sun: '#ffe0b5', sunI: 2.35, sky: '#e2e4e0', hemiI: 1.0, ground: '#6b5a40', haze: '#d3c9b4', bgIn: '#8f8676', bgOut: '#3e3932', bgSky: '#c8bfae' },
    { at: 1, az: -166, el: 22, sun: '#ffb47c', sunI: 2.05, sky: '#dcd3cf', hemiI: 0.9, ground: '#6a5440', haze: '#d9c09f', bgIn: '#8b7564', bgOut: '#3a2e28', bgSky: '#d2b090' },
  ],
  fillColor: '#dfe6ee',
  fillIntensity: 0.55,
  grade: NEUTRAL_GRADE,
};

/**
 * Summer, low sun (Phase 1 default): the sun stays between about 18 and 30 degrees all day so
 * every tree, house and vehicle throws a long shadow; warm key, cool sky fill, cool bounce. The
 * key is stronger than in `classic` because a low sun puts less light on flat ground (irradiance
 * scales with sin(elevation)); the grade keeps the country's own greens and leaves fire as the warm accent.
 */
const LOW_SUN: LightPreset = {
  stops: [
    { at: 0, az: -32, el: 17, sun: '#ffbd8a', sunI: 3.0, sky: '#b4c3d6', hemiI: 1.0, ground: '#4f4c44', haze: '#b9c1c9', bgIn: '#7b7f88', bgOut: '#303338', bgSky: '#aebccd' },
    { at: 0.5, az: -96, el: 30, sun: '#ffeed6', sunI: 3.3, sky: '#c3cedb', hemiI: 1.06, ground: '#57513f', haze: '#c4c7c6', bgIn: '#858581', bgOut: '#36363a', bgSky: '#bcc5cc' },
    { at: 0.78, az: -147.65, el: 26, sun: '#ffd8a6', sunI: 3.35, sky: '#bfcad8', hemiI: 1.04, ground: '#58503e', haze: '#c6c2b8', bgIn: '#87827a', bgOut: '#37342f', bgSky: '#bcbcb6' },
    { at: 1, az: -166, el: 18, sun: '#ffac6e', sunI: 3.0, sky: '#b6bccc', hemiI: 0.94, ground: '#544a3e', haze: '#c9b89f', bgIn: '#847162', bgOut: '#352b27', bgSky: '#c6aa8e' },
  ],
  fillColor: '#d4def0',
  fillIntensity: 0.62,
  grade: {
    exposure: 1.25,
    whiteBalance: [0.975, 1.0, 1.035],
    saturation: 0.93,
    lift: [0.012, 0.016, 0.026],
    gamma: [1.0, 1.0, 0.985],
    gain: [1.02, 1.0, 0.985],
    vignette: 0.18,
  },
};

export const LIGHT_PRESETS: Readonly<Record<LightPresetName, LightPreset>> = { classic: CLASSIC, lowSun: LOW_SUN };

/** Preset for a run: `?light=classic|lowSun` overrides; otherwise Phase 1 on means the low sun. */
export function presetFromSearch(search: string, post: boolean): LightPresetName {
  const q = new URLSearchParams(search).get('light');
  if (q === 'classic' || q === 'lowSun') return q;
  return post ? 'lowSun' : 'classic';
}
