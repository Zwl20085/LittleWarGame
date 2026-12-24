/**
 * 5.2 movement contracts (docs/AI_DESIGN.md section 5): where a unit may stand (standPoint.ts) and what became of its
 * goal (goalState.ts). Distances in m, times in sim seconds.
 */
export const STAND = {
  /** A stand point keeps out of the side's own wire and minefields: half the depth of a belt (m) and the margin round it. */
  obstacleHalfM: 5,
  obstaclePadM: 3,
  /** A goal moved farther than this from the wanted point is out of tolerance, when the caller names no `withinM`. */
  withinM: 96,
  /** Own ground is looked for this far round the wanted point … */
  searchM: 200,
  /** … then in these steps on the straight line back to the unit. */
  backStepM: 8,
  /** Nearest open ground for a point in a house. */
  houseM: 40,
  /** Less connected ground than this (8 m cells) round the unit = it squeezed in there: its goal is not held to it. */
  minCells: 400,
  /** A foot slot in a house or a work is a manning post: kept while own ground lies within this of it (the way in). */
  postReachM: 16,
} as const;

/** Why a goal is where it is (goalState `reason`). */
export type WaitCause = 'gate' | 'column' | 'halt' | 'setup' | 'queue' | 'stall';

export const GOAL = {
  /** The same order: the wanted point drifted less than this since it was given (group slots shift a little). */
  sameM: 25,
  /** At the goal: this near the stand point with no route left; left again only beyond `leaveM`. */
  arriveM: 12,
  leaveM: 30,
  /** Ticks between checks per unit. */
  checkTicks: 10,
  /** Getting this far from where it stood is headway: every wait clock starts afresh. */
  headwayM: 8,
  /**
   * No headway for this long (s), by what holds the unit now: the goal is 'blocked'. Gate: 60 squads of a storm wave are over
   * a deck in 162 s (stormGate.ts), so a squad staged longer than this is not being served and is let through.
   */
  waitS: { gate: 180, column: 60, halt: 90, setup: 60, queue: 30, stall: 45 } satisfies Record<WaitCause, number>,
  /** A wait shorter than this (s) is not named in the status. */
  showWaitS: 5,
  /** The stand point of an unchanged goal is looked up again after this (terrain changes: a bridge, an earthwork). */
  recheckS: 5,
  /** A failed goal asked for again unchanged is planned again only after this. */
  retryS: 8,
} as const;

/** A/B switches (scripts and tests): `stand` off = the separate 5.1 snaps in moveTo; `goal` off = no goal status, waits never end; `slots` off = foot and crew slots on any ground. */
export const MOVE_CONTRACT_AB = { stand: true, goal: true, slots: true };
