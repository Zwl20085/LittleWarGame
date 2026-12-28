/**
 * Effect recipes as data. A recipe is a list of emitter stages; one event (a shell landing, a
 * gun firing) expands into every stage's particles at once, with per-particle spawn delays, so
 * an impact is a staged sequence (flash, ejecta, fireball, plume, debris, dust, lingering smoke)
 * without any per-frame CPU work. Ranges are [min, max], drawn uniformly per particle.
 */

export type Range = readonly [number, number];
export type Rgb = readonly [number, number, number];

/** GPU pool a stage writes into. */
export type PoolId = 'smoke' | 'fire' | 'streak' | 'debris';

/** Lifetime band of the pool (ringPool.ts): long-lived smoke cannot be recycled by sparks. */
export type BandId = 'short' | 'long';

/** Where particles start, relative to the event point (metres, scaled by `scale.pos`). */
export type Shape = 'point' | 'sphere' | 'hemisphere' | 'disc' | 'ring';

/** Initial direction: around world up, around the event's forward axis, or radial from the centre. */
export type Axis = 'up' | 'dir' | 'radial';

/**
 * How a stage's values grow with the ordnance scale s (1 = a field-gun HE shell): each listed
 * quantity is multiplied by s^exponent.
 */
export interface ScaleExp {
  readonly pos?: number;
  readonly speed?: number;
  readonly size?: number;
  readonly life?: number;
  readonly count?: number;
}

export interface StageSpec {
  /** Name, for tests and the lab readout. */
  readonly name: string;
  readonly pool: PoolId;
  /** Lifetime band; default 'long' when the longest life exceeds `LONG_LIFE_S`, else 'short'. */
  readonly band?: BandId;
  /** Particles at scale 1. */
  readonly count: Range;
  /** Fraction of the count kept at the overview (detail 0); 1 = always the full count. */
  readonly farCount?: number;
  /** Skip below this many screen pixels per metre × size (sparks at the overview). */
  readonly minPx?: number;
  /** Only for ordnance scales in [min, max]. */
  readonly scaleRange?: Range;
  /** Highest quality tier index that still spawns it (0 high, 1 medium, 2 low; default 2). */
  readonly maxTier?: number;
  /** Smoke: count and opacity follow the player's smoke setting, none at 0. */
  readonly smoky?: boolean;
  /** Spawn delay (s): a range spreads the particles over time (a short stream). */
  readonly delay?: Range;
  readonly shape?: Shape;
  /** Spawn radius (m). */
  readonly radius?: Range;
  /** Vertical offset of the spawn point (m). */
  readonly lift?: Range;
  /** Offset along the event's forward axis (m). */
  readonly ahead?: Range;
  readonly axis?: Axis;
  /** Half-angle of the direction cone (deg) around the axis; radial: elevation range (deg). */
  readonly cone?: Range;
  readonly speed: Range;
  readonly life: Range;
  readonly size0: Range;
  readonly size1: Range;
  /** Growth exponent (1 = linear, higher = puffs open fast and then slow). */
  readonly grow?: number;
  readonly drag?: Range;
  /** m/s² (negative = rises). */
  readonly grav?: number;
  /** Wind coupling 0..1. */
  readonly wind?: number;
  /** Turbulent wander (m). */
  readonly turb?: Range;
  /** Spin (rad/s), sign random. */
  readonly spin?: Range;
  /** Colour at birth (linear, HDR allowed); one of the list per particle. */
  readonly color0: readonly Rgb[];
  /** Colour reached after `colT` s (default = color0). */
  readonly color1?: readonly Rgb[];
  readonly colT?: number;
  /** Brightness jitter (±fraction). */
  readonly jitter?: number;
  readonly alpha: Range;
  readonly fadeIn?: number;
  readonly fadeOut?: number;
  /** Flipbook: variant index of the pool's atlas and playback rate (0 = once over the life). */
  readonly variant?: number;
  readonly fps?: number;
  /**
   * Smoke only: play just this part of the variant's flipbook (fractions of its frames) once over the
   * life, instead of all of it (the first frames are a small dense ball: columns start mid-way).
   */
  readonly frames?: Range;
  /**
   * Smoke only: not enlarged at the overview (the shader's far boost for lasting smoke); it fades
   * out by size like short smoke. Written as a negative growth exponent in the record.
   */
  readonly nearOnly?: boolean;
  /** Smoke: how brightly its picture burns at birth (the hot parts of the flipbook glow and go out), and for how long (s, default 1). */
  readonly heat?: number;
  readonly heatS?: number;
  /** Stands upright in the view, its foot on the ground (`lift` = where its middle is): a jet of earth, a flame. Else it lies as it falls. */
  readonly upright?: boolean;
  /** Streak length per m/s (s), or debris thickness (m). */
  readonly aux?: Range;
  /** 0 alpha-blended … 1 additive. */
  readonly add?: number;
  /** Stop on the ground (debris, falling clods). */
  readonly land?: boolean;
  /** Spawned where each landing particle comes down, at its landing time (dust puff). */
  readonly onLand?: StageSpec;
  readonly scale?: ScaleExp;
  /**
   * Fingers: each counted particle becomes a chain of `links` particles thrown along the same
   * direction at falling speeds (tip fastest), so they string out into a finger of earth that
   * slows, swells and billows. Link 0 is the tip.
   */
  readonly chain?: ChainSpec;
}

export interface ChainSpec {
  readonly links: number;
  /** Speed of the root link as a fraction of the tip's. */
  readonly rootSpeed: number;
  /** Size of the tip relative to the root (roots are the fattest). */
  readonly tipSize: number;
  /** Tip colours (the root uses `color0`); links blend between them. */
  readonly tipColor: readonly Rgb[];
  /** Extra spawn delay per link from the tip (s). */
  readonly linkDelay?: number;
}

export interface Recipe {
  readonly id: string;
  readonly stages: readonly StageSpec[];
}

/** Stages whose longest life exceeds this (s) go to the long band by default. */
export const LONG_LIFE_S = 6;

/** Default scaling exponents (radius-like positions, sizes; slower speeds, lives and counts). */
export const DEFAULT_SCALE: Required<ScaleExp> = { pos: 1, speed: 0.5, size: 1, life: 0.3, count: 0.5 };
