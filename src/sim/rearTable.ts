import { DEG } from './vec';

/**
 * 5.2 SECURE-REAR and capture contracts (docs/AI_DESIGN.md section 3): every tunable of the HQ task list,
 * the rear set, its force, the capture stand points and the flank goals, in one table.
 */

/** A/B switches (scripts and tests). All off = the 5.1 behaviour, bit for bit. */
export const TASK_AB = {
  /** The HQ task list: SECURE-REAR with its own force, and occupations as persistent tasks. */
  tasks: true,
  /** Capture stand points inside the radius, one per squad, and the front slot rule. */
  capture: true,
  /** A sighting near a place raises the force of its task instead of cancelling it. */
  graded: true,
  /** Flank goals are validated, kept, and dropped when unreachable. */
  flank: true,
};

/** Which places lie behind the own front line (rearSet.ts). */
export const REAR_SET = {
  /** A front's line covers this far to each side of its bearing from the capital (rad). */
  coverRad: 40 * DEG,
  /** Behind a front: this far short of its line to enter the set; it leaves this far beyond it (m). */
  enterShortM: 100,
  leaveBeyondM: 60,
  /** Where no front stands (back and flanks): out to this from the capital; it leaves `openSlackM` later (m). */
  openReachM: 1700,
  openSlackM: 150,
  /** Nearer to our capital than this × its distance to any hostile capital (enter / leave). */
  enterShare: 0.8,
  leaveShare: 0.95,
  /** A place we do not face an owner for needs this much room to hostile ground (enter / leave, m). */
  enterEnemyM: 200,
  leaveEnemyM: 100,
} as const;

/** Capture tasks (captureTask.ts): size, progress and failure. Times in sim seconds. */
export const CAPTURE_TASK = {
  /** Squads for a place with no known enemy near, by kind. */
  baseSquads: { point: 2, village: 2, town: 2, city: 3 },
  /** Known enemies within this of a place count against it (m). */
  threatM: 340,
  /** Our value sent per value of theirs. */
  overmatch: 1.5,
  /** More squads than this: not sent (a front's job); squads out are called off at `abortNeed`. */
  maxNeed: 8,
  abortNeed: 12,
  /** Tanks sent along per this much enemy value, at most `maxSupport`. */
  supportPerValue: 500,
  maxSupport: 2,
  /** Getting this much nearer is progress (m); none for `stallS` = stalled; a new route gets `graceS` before it is judged. */
  progressM: 25,
  stallS: 75,
  graceS: 20,
  /** Other stand points tried before the task fails. */
  reroutes: 1,
  /** A failed place is left alone this long; an outmatched one is looked at again sooner. */
  retryS: 240,
  outmatchedRetryS: 90,
  /** Fired or hit this lately = fighting, not stalled. */
  contactS: 15,
} as const;

/** SECURE-REAR's own force (rearTask.ts). */
export const REAR_FORCE = {
  /** Places worked at once: this share of the open ones, 1 … maxParties. */
  partiesShare: 0.8,
  maxParties: 10,
  /** Squads: at least the floor, at most this share of the side's foot squads. */
  floorSquads: 2,
  maxShare: 0.12,
  /** Draw cost of a squad = its distance to the place (m) less / plus these. */
  freshBonusM: 500,
  keepBonusM: 600,
  engineerCostM: 2000,
  /** No squad is drawn from farther than this (m). */
  maxDrawM: 3000,
  /** Squads looked at beyond the number wanted, for ones that cannot get there. */
  extraLooks: 6,
  minHpShare: 0.6,
  minAmmo: 0.5,
  /** Order of places: distance from the capital over (1 + this × value / the dearest open place's value). */
  valueWeight: 1,
  /** A party squad with at least this far to go may take a lift truck (m). */
  rideMinTripM: 900,
} as const;

/** Where a squad stands to take a place (captureStand.ts). */
export const CAPTURE_STAND = {
  /** Kept inside the capture circle (movement counts a goal reached within 12 m). */
  insetM: 12,
  minRadiusM: 6,
  /** Points looked at inside the circle, and on the ring outside it for squads beyond its room. */
  inner: 24,
  outer: 16,
  outerNearM: 15,
  outerFarM: 55,
  /** A foot squad this near its point stands (m). */
  arriveM: 10,
  /** How far the reachability service may move a point and still serve (m). */
  slackM: 8,
} as const;

/** A front whose objective is not ours puts squads into its circle (frontCapture.ts). */
export const FRONT_CAPTURE = {
  squads: 2,
  /** In contact: the pushed line has come this near the edge of the circle (m) … */
  lineNearM: 160,
  /** … or known enemies within `clearM` of the place are worth less than this share of our foot within `mineM`. */
  clearM: 150,
  mineM: 400,
  clearShare: 0.5,
} as const;

/** Strength of known units and works at a place (strength.ts). */
export const STRENGTH = {
  /** Units with a finished hostile trench within the radius count this much more. */
  trenchMul: 1.5,
  pillbox: 300,
  bunker: 550,
  /** A fixed strongpoint's hit points (value is scaled by hp). */
  fixedHp: 1400,
} as const;

/** Flank goals (flankGoal.ts). */
export const FLANK_GOAL = {
  /** The service may move the waypoint this far (m). */
  withinM: 120,
  /** A route longer than this × the straight way plus `detourPadM` is no flank move. */
  detourMul: 1.8,
  detourPadM: 200,
  /** A committed waypoint is worked out again only when the anchor moved this far (m), at most every `recheckS`. */
  anchorMovedM: 250,
  recheckS: 20,
  /** This share of the group cannot get there: the operation is dropped, and none is tried for `blockS`. */
  lostShare: 0.5,
  blockS: 240,
} as const;
