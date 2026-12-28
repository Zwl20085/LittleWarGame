/**
 * 6.0 stage C: the tables of the engineers' map-changing work (docs/V6_DESIGN.md 4.5; COMBAT_MOVEMENT.md axiom 8: numbers
 * in tables, mechanisms behind switches). No imports: every engineering module, the UI and the tests read it.
 *  - DEMOLITION: preparing and blowing a bridge, the wreck a fallen span leaves, the HQ's rule for blowing one.
 *  - PONTOON_ORDER: where a pontoon may be ordered, and what a hit pontoon does (its price, time and hit points are
 *    engineering.ts PONTOON; what its deck passes is crossingTable.ts CROSSING.pontoon).
 *  - ENGINEER_JOBS: the one priority order of engineer work.
 * All numbers are first values for the numbers lab.
 */

/** Switches (tests, labs): each mechanism can be turned off on its own. */
export const ENGINEER_AB = {
  /** The HQ blows bridges by its own rule (off: only on an order). */
  demolitionAi: true,
};

export const DEMOLITION = {
  /** Charges: machine parts (x army scale) and one engineer's work (s). */
  costM: 8,
  prepSeconds: 45,
  /** The engineer works within this of the span's own-bank end (m). */
  workM: 14,
  /** Engineers are called from this far (m). */
  workerM: 2200,
  /** The order is refused when the faction has no unit this near the bridge, or a known enemy stands on the span. */
  holdM: 260,
  /** Hostile foot alone at the span (none of the owner's within `guardM`) for this long removes the charges (s). */
  disarmS: 20,
  guardM: 90,
  /** Unit think period the work is credited per (s; as bridge repairs). */
  thinkS: 0.4,
  /** Wreck of a fallen span: one engineer clears it in this long (s) before the rebuild starts. */
  wreckSeconds: 30,
  /** Wreck and charge progress are sent as 0..255. */
  scale: 255,
  ai: {
    /** The HQ looks at its bridges this often (s). */
    thinkS: 5,
    /** A bridge is the HQ's to blow when one bank is its own ground and it has units within this of it (m). */
    bankM: 260,
    /** Strength is counted within this of each span end (m). */
    threatM: 420,
    /**
     * PREPARE when the known enemy within `threatM` of the far end is at least `prepareRatio` x the own strength at
     * the near end (and at least `minEnemy`); stand down (charges removed, price not returned) below `relaxRatio`.
     */
    prepareRatio: 1.2,
    relaxRatio: 0.6,
    minEnemy: 3,
    /** BLOW when the charges are ready and the ratio reaches `blowRatio`, or known enemies are within `blowM` of the span. */
    blowRatio: 2,
    blowM: 70,
    /** Never while an own attack (front posture or axis task) runs within this of the span (m). */
    attackM: 500,
    /** ... or the contracted route of a live axis passes within this of the span's ends (m). */
    routeM: 60,
    /** After a blow the HQ leaves the site alone for this long (s; repairs wait bridgeRepair.delayS besides). */
    cooldownS: 180,
  },
} as const;

export const PONTOON_ORDER = {
  /** The tool's point snaps to the river within this (m). */
  snapM: 60,
  /** No second crossing (bridge, ford deck, pontoon) within this of a new pontoon (m). */
  spacingM: 60,
  /** Enemy ground at the near bank is refused; a known enemy within this of the site refuses the order (m). */
  enemyM: 120,
  /** A pontoon spans a channel of at most this width (m): the narrow stretches (riverProfile.ts RIVER.narrowM is 45-60). */
  maxWidthM: 70,
  /** Only where foot troops can wade (false: any narrow stretch). */
  needFordable: false,
  /** The deck reaches this far onto each bank (m). */
  bankM: 4,
  /** Free engineers are called from this far (m), this many per site. */
  workerM: 2600,
  workers: 2,
  /** An axis task asks for a pontoon when no standing crossing is within this of where its axis meets the river (m). */
  axisDetourM: 260,
  /** The best narrow site is searched this far along the river from the axis (m), every `axisStepM`. */
  axisSearchM: 320,
  axisStepM: 20,
  /** One pontoon order per axis per this many seconds. */
  axisRetryS: 30,
} as const;

/**
 * The one priority order of engineer work (lower first): the job list (engineerJobs.ts), and engineerDuty.dealErrands deals in the same order.
 */
export const ENGINEER_JOBS = {
  rank: { repair: 0, pontoon: 1, demolition: 2, rail: 3, road: 4 },
  /** The job list of a faction is rebuilt this often (s). */
  thinkS: 2,
  /** Jobs listed in the panel. */
  listMax: 12,
} as const;

export type EngineerJobKind = keyof typeof ENGINEER_JOBS.rank;
