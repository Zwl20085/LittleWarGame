/**
 * 5.1 FIELDWORKS tunables: trench line tracing, trench slots and their protection, labour
 * detachments and the engineer job priority. One table so balance can be read in one place.
 *
 * Protection (coordinator, 5.1 cover round): a squad standing in a trench slot takes at most
 * ~35 % less damage from small arms and ~45 % less from shell splash; a direct hit by a gun or a
 * shell is not reduced; a squad merely near a trench gets nothing from it.
 */

import { FORMATION } from './formationTable';
import type { MoraleState } from './types';

export type TrenchTier = 'scrape' | 'fire' | 'system';

export interface TrenchProtection {
  /** Damage multiplier on small-arms hits (penetration <= COMBAT.smallArmsPenCutoff). */
  readonly smallArms: number;
  /** Damage multiplier on HE splash (blast of a burst that did not hit the squad itself). */
  readonly splash: number;
  /** Damage multiplier on direct hits by guns / shells (penetration above the small-arms cutoff). */
  readonly directHit: number;
  /** Suppression multiplier (any source) while in the slot. */
  readonly suppression: number;
}

export const FIELDWORKS_TABLE = {
  /** Infantry interval along a defended line (m): MOVEMENT's formation table. */
  slotSpacingM: FORMATION.infantry.lateralM,
  /** One trench bay (one slot) is about this long (m): half the infantry interval. */
  bayM: FORMATION.infantry.lateralM / 2,
  /**
   * A stopped squad within this of a bay's axis is in the trench (m). Above movement's 2.5 m
   * arrival radius: a squad sent to a post on the axis halts up to 2.5 m short of it (r4 staged
   * front: squads stood 1.8-2.5 m off the axis, half of them counted out at 2.5).
   */
  inTrenchM: 3.5,
  /**
   * Who mans a front's bays: these unit types first (line riflemen), then other foot squads; never
   * the `bayNever` types (engineers are digging and building, the commander keeps his post).
   */
  bayFirst: ['infantry', 'motor_inf'] as readonly string[],
  bayNever: ['engineer', 'commander'] as readonly string[],
  /** A trench being dug shelters as a scrape once this share is dug. */
  scrapeFrom: 0.35,
  protection: {
    scrape: { smallArms: 1, splash: 0.75, directHit: 1, suppression: 0.8 },
    fire: { smallArms: 0.75, splash: 0.65, directHit: 1, suppression: 0.65 },
    system: { smallArms: 0.65, splash: 0.55, directHit: 1, suppression: 0.55 },
  } satisfies Record<TrenchTier, TrenchProtection>,
  /** 5.2 trench levels 3 and 4 (beltTable.ts; level 1 = `fire`, 2 = `system`): deeper, roofed, then concrete. */
  levelProtection: [
    { smallArms: 0.55, splash: 0.45, directHit: 0.9, suppression: 0.45 },
    { smallArms: 0.45, splash: 0.35, directHit: 0.75, suppression: 0.35 },
  ] as readonly TrenchProtection[],
  /** A burst this close to a squad in a trench is a direct hit (`directHit`, not `splash`) (m). */
  directHitM: 2.5,
  /** A captured trench (fought from the parados) keeps this share of the protection. */
  capturedShare: 0.6,
  /** A communication trench (axis within this of the facing) gives no fire slot, splash cover only. */
  commAxisCos: 0.7,
  trace: {
    /** Samples along the line (m). */
    sampleM: 4,
    /** Siting: the trace may move this far forward / back of the ordered line, in steps (m). */
    shiftM: 12,
    shiftStepM: 4,
    /** Score weights: distance from the ordered line, change between samples, ground rising in front. */
    wShift: 0.15,
    wBend: 0.6,
    wRise: 1.2,
    /** Ground ahead is read this far out (m); a rise of more than `riseFreeM` hides the approach. */
    lookM: 40,
    riseFreeM: 1.5,
    /** Traverse: bays alternate this far either side of the trace (m); reads as a zig-zag at mid zoom. */
    traverseM: 2.4,
    /** Runs shorter than this are dropped (m). */
    minRunM: 20,
    /** A run end looks this far outward for a wood, village, building or river to tie into (m). */
    anchorReachM: 60,
    /** Clear distance kept from road / rail centrelines and building footprints (m). */
    roadClearM: 7,
    railClearM: 7,
    buildingClearM: 5,
    maxSlopeDeg: 14,
    /** Mask raster cell (m). */
    cellM: 4,
  },
  /**
   * Fronts dig in: a front with a dig line (fortplans.digLineOf: an ordered defend / fortify line,
   * or any front holding by posture / mode, whatever its order) whose line has not moved more than `stillM`
   * for `afterS` gets a traced fire trench along its line (its engineers, rank `front`); the
   * support line follows `support.afterS` later. A defended line longer than `maxLenM` is dug
   * over its middle `maxLenM`.
   */
  digIn: {
    /**
     * Pace (owner: "visibly dug in within a few minutes"): a 320 m line is ~21 bays of ~15.8 m,
     * each 40 × 15.8/46 ≈ 13.7 rifleman-seconds (engineers 2×): ~290 rifleman-s in all. Starting
     * `startsPerThink` bays per 5 s HQ think with `maxOpen` open (2 diggers each) has every bay
     * started within ~35 s; 2 engineers + 6-8 riflemen (~10-12 rifleman-equivalents) dig it in
     * ~30 s of work plus walking along the line (~60-90 s): finished ~150-200 s after `afterS`,
     * i.e. ~210-260 s of holding.
     */
    maxOpen: 6,
    startsPerThink: 3,
    afterS: 60,
    stillM: 40,
    maxLenM: 600,
    /**
     * A front holding by its state (fortplans.frontHolding; AI fronts mostly carry `attack` orders)
     * without an ordered line digs a line this long across its facing through its battle line.
     */
    autoLenM: 320,
    /**
     * 5.1 (coordinator: dig where the squads stand): that line runs through the front's own front row
     * of rifle slots (frontslots.slotLine): slots within `slotRowM` of the row's median depth, at
     * least `slotMinSquads` of them, `slotMinLenM`..autoLenM long.
     */
    slotRowM: 40,
    slotMinSquads: 2,
    slotMinLenM: 32,
    /**
     * 5.1 soak (no AI front ever finished a trench: ~99 P a bay at scale 36, ~2,000 P a 320 m line
     * against 35-370 P in stock): a front's own dig-in bays cost this share of a bay (zone and
     * capital lines pay in full) …
     */
    costShare: 0.3,
    /** … and are started and worked with no known armed enemy within this (m; other works: STRUCT.noBuildEnemyM 150). */
    noBuildEnemyM: 70,
    /**
     * Riflemen dig where they stand (lead, soak round): a line squad takes only a dig-in bay whose
     * centre is within `slotReachBays` × `bayM` of its own line slot (≈ 22 m), once it stands within
     * `slotArriveM` of that slot, and keeps to it; only engineers roam along the line.
     */
    slotReachBays: 1.5,
    slotArriveM: 6,
  },
  /**
   * Digging rate by the digger's morale state (5.1 soak: suppressed diggers held the job at 0 %).
   * A pinned digger adds nothing and drops the job (structures.underFire), as does a routing one.
   */
  digMorale: { normal: 1, suppressed: 0.5, pinned: 0 } satisfies Record<MoraleState, number>,
  /** Fortified zones that stood this long grow a support line and communication trenches. */
  support: {
    afterS: 480,
    backM: 70,
    commEveryM: 160,
  },
  /** Trench bays are paid and dug in proportion to their length (WORKS.trench is per 46 m piece). */
  bayCostShare: 12.5 / 46,
  /** Labour detachments: rear sites with no known enemy within `safeM` are built without units. */
  labour: {
    safeM: 600,
    /** Rear sites within the capital's works radius plus this are labour's (m). */
    rearPadM: 140,
    /** Work rate per site, in engineer-equivalents (a labour gang is slower than combat engineers). */
    rate: 0.5,
    /** Sites a faction's labour works at once (works), and economic-zone sites besides. */
    maxSites: 2,
    maxZoneSites: 2,
    /** Longest gap credited between two HQ thinks (s). */
    maxDtS: 10,
  },
  /**
   * Engineer job priority (lower first). A planner may take an engineer off a job of a worse rank.
   * front: fortified-zone trench and buildings; obstacle: minefields and wire; bridge: pontoons and
   * repairs at the front; upgrade: works tiers away from the capital; rear: anything else.
   */
  engineerRank: { front: 0, obstacle: 1, bridge: 2, upgrade: 3, rear: 4 },
  /** An engineer this suppressed drops its job and takes cover (behaviour decides what next). */
  engineerSuppressedDrop: 35,
} as const;

export type EngineerJobClass = keyof typeof FIELDWORKS_TABLE.engineerRank;
