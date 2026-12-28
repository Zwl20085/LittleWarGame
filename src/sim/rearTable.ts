
/**
 * 5.2 the numbers of capture and of the rear: which place counts as ours to hold, where a squad stands to take one,
 * in one table.
 */

/** Taking a place. Times in sim seconds. */
export const CAPTURE_TASK = {
  /** Fired or hit this lately = fighting, not stalled. */
  contactS: 15,
} as const;

/** Strength of known units and works at a place (strength.ts). */
export const STRENGTH = {
  pillbox: 300,
  /** A fixed strongpoint's hit points (value is scaled by hp). */
  fixedHp: 1400,
} as const;

/** Where a squad stands so that it surely counts for the capture (captureHold.captureRoom). */
export const CAPTURE_STAND = {
  /** Kept inside the capture circle (movement counts a goal reached within 12 m). */
  insetM: 12,
  minRadiusM: 6,
} as const;
