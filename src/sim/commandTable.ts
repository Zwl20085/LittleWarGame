
/**
 * Numbers of the command layer that several modules read, in a table of their own, so that who needs a number does not
 * hold a module. No code here: it can be read at the top level of any module.
 */

/** Encirclement of a capital (capitalCutOff.ts reads the band). */
export const ENCIRCLE = {
  /** Encirclement targets: enemy-held settlements within this of its capital (m) … */
  reachM: 1800,
  /** … and at least this far from it (the capital's own ground is the assault's). */
  minFromCapitalM: 300,
} as const;

/** The neck of a corridor (supplyTable.ts reads the width). */
export const NECK = {
  /** THE TABLE WIDTH: a corridor narrower than this at its neck is in danger (m). */
  minWidthM: 240,
} as const;

/** Fewer known enemy units than this are scouts, not a body: no alarm, no attack to meet, no arrival. */
export const BODY_UNITS = 4;

/** Defence of the capital (the works read its distances). */
export const HOME = {
  /** Round 7: also hopeless when the main attacker's whole known army is ≥ this × ours (its storm front alone may be smaller than our home army). */
  hopelessArmyRatio: 2,
  /** Works on the approach axis: trench line `trenchR` out, sandbags at the town edge `sandbagR`; caps per capital. */
  trenchR: 160,
  worksRadiusM: 260,
  reserveCostMul: 0.5,
} as const;

/** A drawn axis (drawnAxis.ts; groups/playerOrders.ts and the drawing tools read it). */
export const AXIS = {
  /** No units named: the line units of the fronts within `tailFrontM` of the tail, the nearest `frontShare` of them. */
  tailFrontM: 450,
  frontShare: 0.5,
} as const;

/** The high command (command.ts; groups/doctrineInput.ts and groupWorks.ts read it). */
export const HQ = {
  everySeconds: 5,
} as const;
