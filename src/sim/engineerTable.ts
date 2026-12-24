/**
 * 6.0 stage C: the tables of the engineers' map-changing work (docs/V6_DESIGN.md 4.5; AI_DESIGN.md axiom 8: numbers
 * in tables, mechanisms behind switches). No imports: every engineering module, the UI and the tests read it.
 *  - DEMOLITION: preparing and blowing a bridge, the wreck a fallen span leaves, the HQ's rule for blowing one.
 *  - PONTOON_ORDER: where a pontoon may be ordered, and what a hit pontoon does (its price, time and hit points are
 *    engineering.ts PONTOON; what its deck passes is crossingTable.ts CROSSING.pontoon).
 *  - WIRE: the wire belt as a work of its own.
 *  - BREACH: engineers with an attack.
 *  - ENGINEER_JOBS: the one priority order of engineer work.
 * All numbers are first values for the numbers lab.
 */

/** Switches (tests, labs): each mechanism can be turned off on its own. */
export const ENGINEER_AB = {
  /** Bridge demolition orders (prepare / blow) and the HQ's rule. */
  demolition: true,
  /** The HQ blows bridges by its own rule (off: only on an order). */
  demolitionAi: true,
  /** A fallen span leaves a wreck that is cleared before the rebuild. */
  wreck: true,
  /** Ordered pontoons (player tool, axis tasks) and their loss to damage. */
  pontoon: true,
  /** The HQ orders pontoons for its attack axes. */
  pontoonAi: true,
  /** Wire belts: the work, its effect, wire in front of the HQ's trench lines. */
  wire: true,
  wireAi: true,
  /** Engineers of an attack clear wire and mines and open crossings. */
  breach: true,
  /** Idle engineers take the most valuable open job. */
  dispatch: true,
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
    /** The capital counts as threatened with a known enemy this near it (m): then even the only supply route goes. */
    capitalM: 900,
    /** After a blow the HQ leaves the site alone for this long (s; repairs wait bridgeRepair.delayS besides). */
    cooldownS: 180,
  },
} as const;

export const PONTOON_ORDER = {
  /** The tool's point snaps to the river within this (m). */
  snapM: 60,
  /** Banks are searched this far to each side of the river's line (m), in steps of `stepM`. */
  reachM: 80,
  stepM: 2,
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

export const WIRE = {
  /** One section of wire (m along the line); price (labour, parts) and one engineer's work (s) per section. */
  sectionM: 16,
  costP: 2,
  costM: 1,
  workSeconds: 14,
  hp: 260,
  /** The belt is this deep (m, across the line). */
  depthM: 7,
  /** Speed of what is in it: foot, foot under fire (suppressed or pinned), wheeled vehicles, tanks. */
  footMul: 0.3,
  footUnderFireMul: 0.12,
  wheelMul: 0.5,
  tankMul: 0.85,
  /** A tracked vehicle in a section crushes it: the section is gone (a gap of `sectionM`). */
  tankCrushes: true,
  /** Hostile engineers within `clearPadM` of a section cut it at this rate (hp/s each). */
  clearHpPerS: 26,
  clearPadM: 5,
  /** The slowdown lasts this long past the last sweep (s; sweeps are 1 s apart). */
  holdS: 1.4,
  /** HQ wire: this far ahead of a trench line of at least `aiMinLevel`, at most `aiPerThink` sections started per think. */
  aiAheadM: 16,
  aiMinLevel: 2,
  aiPerThink: 2,
  /** No new wire with a known enemy this near (m). */
  noBuildEnemyM: 180,
} as const;

export const BREACH = {
  /** Obstacles (hostile wire, mines) within this of the axis line ahead of the force are the engineers' (m). */
  corridorM: 70,
  /** ... and no farther ahead of the force's leading squad than this (m). */
  aheadM: 260,
  /** Engineers of an axis: those in its force, else the nearest free ones within this of the force (m), at most `max`. */
  poolM: 500,
  max: 3,
  /** The engineer stands this near the obstacle's centre line (m). */
  standM: 3,
} as const;

/**
 * The one priority order of engineer work (lower first). `fort` classes are those of fieldworksTable.engineerRank
 * (what the works planners assign with); the dispatcher (engineerJobs.ts) hands an idle engineer the open job of the
 * lowest rank, the nearest among equals.
 */
export const ENGINEER_JOBS = {
  rank: { repair: 0, pontoon: 1, breach: 2, demolition: 3, drawn: 4, front: 5, wire: 6, upgrade: 7, rear: 8 },
  /** An idle engineer takes a job within this (m). */
  reachM: 3000,
  /** The job list of a faction is rebuilt this often (s). */
  thinkS: 2,
  /** Jobs listed in the panel. */
  listMax: 12,
} as const;

export type EngineerJobKind = keyof typeof ENGINEER_JOBS.rank;
