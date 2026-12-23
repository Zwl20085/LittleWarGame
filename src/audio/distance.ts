/**
 * Distance model of the battle sound (pure, unit-tested). The listener is an ear hanging
 * above the camera target at a height proportional to the visible ground half-height, so
 * zooming out moves every sound away together:
 * - close zoom (half-height ~10–40 m): dry, bright, loud, single reports;
 * - mid zoom (~40–350 m): blended, some air absorption and outdoor reverb;
 * - far zoom (> ~350 m): low-passed, reverberant rumble that arrives late (sound travels at
 *   343 m/s, capped so a far boom still lands within a few seconds: the thunder effect).
 * Stereo pan follows the screen position across the view.
 */

export const DISTANCE = {
  /** Ear height above the target, as a fraction of the visible half-height. */
  earHeight: 1.1,
  /** Reference distance (m): at or inside it a sound plays at full level. */
  refM: 35,
  /** Level falls as (ref / d) ^ rolloff (softer than 1/d so a far battle is still present). */
  rolloff: 0.75,
  /** Air absorption: cutoff = 20 kHz · exp(-d / absorbM), floored. */
  absorbM: 420,
  minCutoff: 240,
  /** Travel delay starts beyond this distance (m) and is capped (s). */
  delayFromM: 120,
  maxDelay: 2.5,
  soundSpeed: 343,
  /** Reverb share 0 → 1 between these distances (m). */
  wetFromM: 40,
  wetSpanM: 700,
  panMax: 0.85,
  /** Zoom bands by visible half-height (m). */
  closeH: 45,
  farH: 350,
} as const;

/** The camera ear for one frame. */
export interface Ear {
  x: number;
  z: number;
  /** Unit vector pointing to screen right on the ground plane. */
  rightX: number;
  rightZ: number;
  /** Visible ground half-height (m) and viewport aspect. */
  halfH: number;
  aspect: number;
  /** Visible ground half-depth over half-height (1 / sin of the camera elevation). */
  depth: number;
}

/** What the ear hears of a source (filled into a caller-owned scratch object). */
export interface Heard {
  gain: number;
  cutoff: number;
  delay: number;
  pan: number;
  wet: number;
  /** Effective distance ear → source (m). */
  dist: number;
}

export type ZoomBand = 'close' | 'mid' | 'far';

export const newHeard = (): Heard => ({ gain: 0, cutoff: 20000, delay: 0, pan: 0, wet: 0, dist: 0 });

export const newEar = (): Ear => ({ x: 0, z: 0, rightX: 1, rightZ: 0, halfH: 100, aspect: 16 / 9, depth: Math.SQRT2 });

/** Level at an effective distance (m). */
export function levelAt(d: number): number {
  return d <= DISTANCE.refM ? 1 : Math.pow(DISTANCE.refM / d, DISTANCE.rolloff);
}

/** Lowpass cutoff (Hz) for air absorption at an effective distance (m). */
export function cutoffAt(d: number): number {
  return Math.max(DISTANCE.minCutoff, 20000 * Math.exp(-d / DISTANCE.absorbM));
}

/** Travel delay (s) at an effective distance (m). */
export function delayAt(d: number): number {
  return Math.min(DISTANCE.maxDelay, Math.max(0, d - DISTANCE.delayFromM) / DISTANCE.soundSpeed);
}

/** Hear a source at ground position (x, z). Writes into and returns `out`. */
export function hear(ear: Ear, x: number, z: number, out: Heard): Heard {
  const dx = x - ear.x;
  const dz = z - ear.z;
  const h = ear.halfH * DISTANCE.earHeight;
  const d = Math.sqrt(dx * dx + dz * dz + h * h);
  out.dist = d;
  out.gain = levelAt(d);
  out.cutoff = cutoffAt(d);
  out.delay = delayAt(d);
  out.wet = Math.min(1, Math.max(0, (d - DISTANCE.wetFromM) / DISTANCE.wetSpanM));
  const lateral = (dx * ear.rightX + dz * ear.rightZ) / Math.max(1, ear.halfH * ear.aspect);
  out.pan = Math.max(-DISTANCE.panMax, Math.min(DISTANCE.panMax, lateral * DISTANCE.panMax));
  return out;
}

/** Which detail level the current zoom calls for. */
export function zoomBand(halfH: number): ZoomBand {
  return halfH < DISTANCE.closeH ? 'close' : halfH > DISTANCE.farH ? 'far' : 'mid';
}

/** 0 at close zoom … 1 at far zoom (log scale between the bands): drives the battle bed. */
export function farness(halfH: number): number {
  const a = Math.log(DISTANCE.closeH);
  const b = Math.log(DISTANCE.farH);
  return Math.min(1, Math.max(0, (Math.log(Math.max(1, halfH)) - a) / (b - a)));
}
