import { POT_HOUSE, POT_STACK, STACK_RADIUS } from '../buildings/chimneys';
import { vegSeasonFromSearch, type Season } from '../vegetation/manifest';
import { positionAt, type Vec3 } from './motion';
import { lin } from './recipes/palette';
import type { Range, Rgb } from './recipeTypes';

/**
 * The look of chimney smoke (chimneySmoke.ts): one wisp recipe per pot kind, and how the layer
 * scales with the zoom. Plain data, so the look can be tuned in one place.
 */

/** Pot kinds in the 4th float of BuildingArt.chimneyTops(). */
export const POT_KIND = { house: POT_HOUSE, stack: POT_STACK } as const;

export interface WispLook {
  /** Seconds between wisps of one chimney (per chimney in this range). */
  readonly period: Range;
  /** Wisp life (s). */
  readonly life: Range;
  /** Opacity at birth at density 1. */
  readonly alpha: Range;
  /** Exit speed (m/s), linear drag (1/s), buoyancy (m/s², negative rises), wind coupling, wander (m). */
  readonly speed: Range;
  readonly drag: Range;
  readonly grav: Range;
  readonly wind: Range;
  readonly turb: Range;
  /** Size at the pot and at the end of life (m), growth exponent. */
  readonly size0: Range;
  readonly size1: Range;
  readonly grow: number;
  /** Spawn jitter round the pot (m). */
  readonly spread: number;
  /** Colours at birth (one per wisp) and the colour reached at the end of life. */
  readonly color0: readonly Rgb[];
  readonly color1: Rgb;
  readonly fadeIn: number;
  /** Fade-out exponent on (1 - age / life): higher keeps the base dense and thins the top. */
  readonly fadeOut: number;
  /**
   * Part of the smoke flipbook (variant 0, fractions of its frames) played over the life: the
   * atlas's first frames are a small dense ball, so wisps start on the open middle frames.
   */
  readonly frames: Range;
}

/**
 * Width of the visible puff as a fraction of its sprite quad: the atlas's variant-0 frames cover
 * 0.17-0.21 of the quad from its middle frames on (measured, .probe/fx/atlas-density.mjs), a disc
 * about 0.45-0.5 of the quad wide. Sizes below are quad sizes.
 */
export const PUFF_CORE = 0.45;

/** Radius (m) the stack plume starts at: a little inside the stack's outer lip radius (0.83 m). */
export const STACK_PLUME_R = STACK_RADIUS * 0.78;

/**
 * House pot: a thin, neutral grey, see-through streak. Faint puffs leave the pot close together
 * (each moves less than half its visible size before the next) and fade in within the first metre,
 * so the column is continuous from the pot with no single puff showing; it leans with the wind,
 * widens a little and thins, and is gone after about 10 m of path (rises 4-5 m, drifts 8-9 m in
 * the default wind). Grey darker than the lit plaster walls, so it never reads as white cotton.
 */
export const HOUSE_WISP: WispLook = {
  period: [0.15, 0.18],
  life: [8, 9.5],
  alpha: [0.18, 0.22],
  speed: [0.6, 0.8],
  drag: [0.45, 0.6],
  grav: [-0.24, -0.16],
  wind: [0.5, 0.62],
  turb: [0.3, 0.7],
  // Thin: the visible puff (PUFF_CORE of the quad) is 0.3-0.4 m at the pot and about 1.2 m at the end.
  size0: [0.7, 0.9],
  size1: [2.2, 3],
  grow: 1,
  spread: 0.06,
  color0: [lin('#8e8b86'), lin('#96938e'), lin('#8a8782')],
  color1: lin('#aaa7a2'),
  fadeIn: 0.8,
  // Held along the path (the puffs thin by widening): readable for 5-6 m of the 10 m, gone at the end.
  fadeOut: 0.2,
  // The dense open middle of the flipbook only: the puff shape holds over the whole life.
  frames: [0.4, 0.75],
};

/**
 * Factory stack: always smoking; one long leaning trail, dark grey at the stack and paling
 * downwind, rising about 40 m and shearing about 45 m downwind over its 22-28 s; the one clear
 * plume of the town at mid zoom.
 */
export const STACK_WISP: WispLook = {
  period: [0.12, 0.15],
  life: [22, 28],
  // Dense at the lip (darker than the sunlit side can whiten), well above any house wisp for 25 m.
  alpha: [0.42, 0.5],
  // A slower exit than before: successive puffs overlap more near the lip (same puff count).
  speed: [1, 1.3],
  drag: [0.3, 0.4],
  // Weak buoyancy: the trail shears downwind as a ribbon (rises about 20 m, drifts about 45 m).
  grav: [-0.3, -0.22],
  wind: [0.8, 0.9],
  turb: [1, 2.2],
  size0: [(STACK_PLUME_R * 2) / PUFF_CORE, (STACK_PLUME_R * 2.6) / PUFF_CORE],
  // A ribbon, not a cloud: the visible width at the far end stays within 3x the stack lip per 20 m.
  size1: [8, 11],
  // Below 1: slow growth early (a column leaving the lip), widening later.
  grow: 0.6,
  spread: STACK_PLUME_R * 0.4,
  // Darker than before so the lit side stays grey (the layer has no per-look light cap).
  color0: [lin('#38342f'), lin('#3e3a35'), lin('#34312d')],
  color1: lin('#a3a3a1'),
  fadeIn: 0.5,
  // Held long along the path, then gone by the end of the life (about 45 m).
  fadeOut: 0.35,
  frames: [0.4, 0.75],
};

/** A pair of looks the emitter draws with (house pot, factory stack). */
export interface ChimneyLooks {
  readonly house: WispLook;
  readonly stack: WispLook;
}

/** The current look. */
export const CHIMNEY_LOOKS: ChimneyLooks = { house: HOUSE_WISP, stack: STACK_WISP };

/**
 * The stage-4 round-2 look (large opaque puffs; read as beige balls), kept only for the
 * same-session cost A/B against the current look (`effects.chimneys.smoke.looks`).
 */
export const CHIMNEY_LOOKS_V2: ChimneyLooks = {
  house: {
    period: [0.8, 1.3], life: [12, 15], alpha: [0.4, 0.52], speed: [0.9, 1.4], drag: [0.45, 0.6], grav: [-0.34, -0.24],
    wind: [0.82, 0.95], turb: [0.6, 1.3], size0: [0.9, 1.2], size1: [10, 13], grow: 1.25, spread: 0.1,
    color0: [lin('#a99d8e'), lin('#b2a798'), lin('#a0968a')], color1: lin('#d9d6cf'), fadeIn: 0.5, fadeOut: 1.7, frames: [0, 0.97],
  },
  stack: {
    period: [0.55, 0.8], life: [24, 30], alpha: [0.5, 0.62], speed: [2.2, 3], drag: [0.35, 0.45], grav: [-0.4, -0.3],
    wind: [0.85, 0.95], turb: [1.5, 3], size0: [STACK_PLUME_R * 2.2, STACK_PLUME_R * 2.8], size1: [34, 44], grow: 1.2,
    spread: STACK_PLUME_R * 0.5, color0: [lin('#5f5850'), lin('#6a6259'), lin('#575049')], color1: lin('#a9a39a'),
    fadeIn: 0.6, fadeOut: 1.5, frames: [0, 0.97],
  },
};

/** The round-3 look (accepted for cost; read as white dots at street-close), kept for the round-4 cost A/B. */
export const CHIMNEY_LOOKS_R3: ChimneyLooks = {
  house: {
    ...HOUSE_WISP, period: [0.16, 0.2], life: [6, 8], alpha: [0.13, 0.17], size0: [0.8, 1], size1: [2.5, 3.5], spread: 0.08,
    color0: [lin('#c8c4bd'), lin('#c2beb7'), lin('#cdc9c2')], color1: lin('#e2e0dc'), fadeIn: 3, fadeOut: 0.5, frames: [0.35, 0.95],
  },
  stack: {
    ...STACK_WISP, life: [18, 24], alpha: [0.18, 0.24], color0: [lin('#58524b'), lin('#625b53'), lin('#4f4943')], color1: lin('#a29c93'),
    fadeIn: 4, fadeOut: 1.2, frames: [0.3, 0.95],
  },
};
/** Share of house chimneys that smoke, by season (more fires lit in winter). */
export function smokeShare(season: Season): number {
  return season === 'winter' ? 0.62 : season === 'summer' ? 0.4 : 0.5;
}

/** The page's season: the vegetation's `?season=` query (one source; summer outside a browser). */
export function pageSeason(): Season {
  return typeof location === 'undefined' ? 'summer' : vegSeasonFromSearch(location.search);
}

const _m = { drag: 0, grav: 0, wind: 0 };
const _p0: Vec3 = { x: 0, y: 0, z: 0 };
const _v0: Vec3 = { x: 0, y: 0, z: 0 };
const _p: Vec3 = { x: 0, y: 0, z: 0 };
const mid = (r: Range): number => (r[0] + r[1]) / 2;

/**
 * Where the middle of a plume of look `look` is after `age` s in `wind` (mean parameters): `rise`
 * above the pot, `lean` across the ground, `along` the cosine between the drift and the wind's
 * ground direction. Writes and returns `out`.
 */
export function plumeAt(look: WispLook, wind: Vec3, age: number, out: { rise: number; lean: number; along: number }): { rise: number; lean: number; along: number } {
  _m.drag = mid(look.drag);
  _m.grav = mid(look.grav);
  _m.wind = mid(look.wind);
  _v0.y = mid(look.speed);
  positionAt(_p0, _v0, _m, wind, age, _p);
  const lean = Math.hypot(_p.x, _p.z);
  const w = Math.hypot(wind.x, wind.z);
  out.rise = _p.y;
  out.lean = lean;
  out.along = lean > 0 && w > 0 ? (_p.x * wind.x + _p.z * wind.z) / (lean * w) : 0;
  return out;
}
/** The layer's zoom response: off at the overview, full from `ppmOn`, sprites grown below `ppmGrow`. */
export const CHIMNEY_ZOOM = {
  /** Emission stops (and the layer is cleared) below this (overview at 1600 and 2560 px wide is 0.7-1.1). */
  ppmOff: 1.2,
  /** Opacity ramps from 0 at ppmOff to 1 here. */
  ppmOn: 1.8,
  /** Below this, sprites grow by (ppmGrow / ppm)^growExp, at most maxSize; opacity by sizeAlpha per unit of growth. */
  ppmGrow: 3.2,
  growExp: 0.8,
  maxSize: 2.2,
  sizeAlpha: 0.35,
} as const;

/** Size and opacity multipliers of the whole layer at a zoom (px per metre). */
export function layerZoom(ppm: number, out: { size: number; alpha: number }): { size: number; alpha: number } {
  const Z = CHIMNEY_ZOOM;
  const p = Number.isFinite(ppm) ? ppm : Z.ppmGrow;
  const t = Math.min(1, Math.max(0, (p - Z.ppmOff) / (Z.ppmOn - Z.ppmOff)));
  const size = Math.min(Z.maxSize, Math.max(1, (Z.ppmGrow / Math.max(1e-3, p)) ** Z.growExp));
  out.size = size;
  out.alpha = Math.min(1.35, t * t * (3 - 2 * t) * (1 + (size - 1) * Z.sizeAlpha));
  return out;
}
