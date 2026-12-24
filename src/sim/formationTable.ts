import type { Unit } from './types';

/**
 * 5.1 movement round: how far apart units stand and move. One row per formation kind.
 * Owner's complaint: "units are always very crowded" (4.0 had squads 16 m apart on a line and
 * 32-wide blocks). Values are for the reduced 5.1 unit counts (55-65 % of 5.0).
 */
export type FormationKind = 'infantry' | 'gun' | 'tank' | 'truck' | 'light';

export interface FormationRow {
  /** Interval between neighbours on one line (m). */
  readonly lateralM: number;
  /** No two slots closer than this (m): the larger of the two units' values applies. */
  readonly minGapM: number;
  /** Distance from one echelon to the next behind it (m). */
  readonly echelonDepthM: number;
  /** Interval kept behind a friendly unit moving the same way (m): columns on roads and bridges. */
  readonly columnGapM: number;
}

export const FORMATION: Readonly<Record<FormationKind, FormationRow>> = {
  /** Rifle, motorised, engineer and MG squads: tens of metres apart on a line. 5.1 crowding round 4 (C3): column gap 14 -> 22 m (a drawn squad covers 12-18 m). */
  infantry: { lateralM: 30, minGapM: 22, echelonDepthM: 45, columnGapM: 22 },
  /** Towed guns and mortars: battery spacing. */
  gun: { lateralM: 36, minGapM: 26, echelonDepthM: 50, columnGapM: 18 },
  /** Tanks: platoon intervals. */
  tank: { lateralM: 42, minGapM: 30, echelonDepthM: 60, columnGapM: 24 },
  /** Supply trucks. */
  truck: { lateralM: 30, minGapM: 20, echelonDepthM: 40, columnGapM: 22 },
  /** Recon teams and commanders. */
  light: { lateralM: 24, minGapM: 16, echelonDepthM: 40, columnGapM: 12 },
};

/** Line dispersal search (formation.ts disperseSlots). */
export const DISPERSE = {
  /** Lateral tries on each side of a taken slot before the next echelon (× lateralM). */
  lateralTries: 3,
  /** Echelons tried behind the line; the last one is the reserve and takes everything left. */
  echelons: 3,
  /** A slot within this of a friendly finished work, or inside a building, is a manning post: kept as is. */
  postM: 4,
  /** In a town (streets, yards) the gaps shrink to this share: infantry 11 m, tanks 15 m (the floor). */
  townGapShare: 0.5,
} as const;

/** Column following (movement.ts): a moving unit slows behind a friendly mover ahead of it. */
export const COLUMN = {
  /** Half-angle of the cone ahead in which a friendly mover counts as "ahead" (rad). */
  coneRad: 0.5,
  /**
   * Lane: only a mover within this share of the gap sideways is in the same column (open ground: units
   * a few metres apart side by side march abreast). Beside and just ahead (outside the cone) it counts
   * only for the higher id of the two, so two units merging take turns instead of squeezing in together.
   */
  laneShare: 0.3,
  /**
   * Within mergeM (+ half the deck) of a bridge centre, or on a ford, the lane is crossingLaneShare of
   * the closed-up gap: the deck is one lane and everyone merges there, not earlier (abreast on the
   * approach, so the queue in front of the deck stays short).
   */
  mergeM: 40,
  crossingLaneShare: 1,
  /** The two must head within this of each other (rad) to be one column. */
  headingRad: 0.8,
  /**
   * 6.0 stage E: in the foot lanes of a deck or its approach the one ahead in the same lane counts up to this (rad): a
   * squad turning off at the deck's end (its heading already 60 deg round) was not "one column" with the squad behind
   * it, which walked into it at full pace (2.9 m apart at the end of a 61 m deck). Short of an about-turn: oncoming
   * traffic is the lanes' business (deckTraffic.ts).
   */
  deckHeadingRad: 1.9,
  /** Behind such a one (heading between headingRad and deckHeadingRad off) the follower only keeps clear: stopped at this (m along), full pace at deckTurnFullM. The full column gap behind every squad turning off cost a 108-squad column 9 % (lab stretch-foot-120: 248 -> 270 s). */
  deckTurnStopM: 5.5,
  deckTurnFullM: 8,
  /** Held up: standing, or its own column share below this. */
  deckTurnHeldMul: 0.5,
  /**
   * 6.0 stage E: on a deck's approach (crossing state 1) a foot squad stops behind one of the other file when the two
   * would stand nearer than this (m, straight line); full pace `approachStaggerEaseM` farther back. On the deck itself
   * the stagger stays footStaggerStopM along the way. Before: 6 m along at 3.5-6 m sideways, so the files closing on the
   * two lanes waited 6.5-9 m apart (tests/bridgeLanes51 asks 10 m).
   */
  approachStaggerM: 10.5,
  approachStaggerEaseM: 1.25,
  /** At or below this share of the gap the follower stops; it is at full speed at fullShare x the gap. */
  stopShare: 0.55,
  /**
   * 5.1 march round: full speed only beyond this share of the gap (off crossings), so a column of
   * equal-speed units settles between 1 and 1.15 x the gap instead of just inside it.
   */
  fullShare: 1.15,
  /** Ticks between column checks per unit (spatial query). */
  checkTicks: 4,
  /**
   * Bridge approach and deck, fords: the queue closes up there so the crossing keeps its throughput.
   * A unit within crossingM (+ half the deck) of a bridge centre, or on a ford, runs at full speed at
   * crossingGapShare × the gap and stops at crossingStopShare of that.
   */
  crossingM: 120,
  crossingGapShare: 0.55,
  crossingStopShare: 0.9,
  /** Foot on a crossing: the queue closes up only to this share (infantry 17.6 m, stop 15.8 m, per lane). */
  crossingFootGapShare: 0.8,
  /**
   * 5.1 crowding round 5: foot crosses a deck / ford in two lanes (files.ts puts the files at +-footLaneM),
   * vehicles single file. A foot mover within footLaneSameM sideways is in the same lane (closed-up gap
   * above); one in the other lane (up to footLaneReachM sideways) only keeps a stagger along the way:
   * stopped at footStaggerStopM, full speed at footStaggerFullM (6 m apart sideways, 6 m along = 8.5 m).
   * Before: one lane for all, a deck passed one squad per 7.8 s (tests/bridgeLanes51.test.ts).
   */
  footLaneM: 3,
  footLaneSameM: 3.5,
  footLaneReachM: 10,
  footStaggerStopM: 6,
  footStaggerFullM: 8,
  /**
   * Foot on a bridge approach (crossing state 1, outside the merge zone): the march gap (no close-up), held
   * at this share of it, so the waiting queue stands in its march files back along the road (round 4: the
   * closed-up approach packed the waiting crowd at 11 m by the bridgehead).
   */
  approachFootStopShare: 0.9,
  /** Past the deck's far end the crossing close-up ends this far beyond it (m; crossingM before round 5). */
  exitM: 80,
  /**
   * A stopped leader on a route counts for the column only while it made headway or was itself held
   * within this (s) (movement.ts movedAt): round 4's wider gaps made chains behind dead-stopped heads long
   * enough to show as "stuck" in the soaks (150-236 episodes, were 31-66).
   */
  leaderStaleS: 5,
} as const;

/**
 * 5.1 march files (files.ts): a group of foot units on a long route walks in a few stable parallel
 * files beside the route (group-relative: the unit's rank by id among the group mates round it),
 * each file a column at FORMATION.columnGapM. Diagnosis: a group follows one shared flow field (goals
 * snap to a 128 m lattice), so everyone walked the same waypoints 2-3 abreast at the 7 m separation.
 */
export const MARCH_FILES = {
  /** Group mates (same owner, formation kind, front or goal) within this of the unit count (m). */
  groupR: 48,
  /** A mate on another front counts when its goal is within this of the unit's goal (m); a held file is kept while the goal stays within it. */
  goalR: 200,
  /** Group size from which 2 / 3 files are used (fewer: one file, the column rule alone). */
  twoFiles: 4,
  threeFiles: 8,
  /** Interval between files (x the kind's lateralM): infantry 20 m, guns 24 m (5.1 crowding round 4, C3: 0.5 -> 2/3). */
  spacingShare: 2 / 3,
  /** On a road: at most one file per side (two files), this far from the road's centre line (m; C3: 5 -> 8, the edges of the 16 m road band). */
  roadSideM: 8,
  /** Within this of the destination the unit leaves the file straight for its own slot (m). */
  arrivalM: 150,
  /** Within this (+ half the deck) of a bridge centre the files merge into the deck's two foot lanes (COLUMN.footLaneM). */
  bridgeM: 60,
  /** Sample step of the clearance test of an offset leg (m). */
  checkStepM: 2,
} as const;

/** Local separation radii (movement.ts separate): collision-level personal space, not formation. */
export const SEPARATION = {
  /** Personal radius (m) of a vehicle / a foot unit at army scale <= 20 / above 20. */
  vehicleR: 4,
  footR: 6,
  footR40: 4.2,
  /** What the other unit adds (m). */
  otherVehicleR: 3,
  otherFootR: 4,
  otherFootR40: 3.2,
  /**
   * 5.1: a moving foot unit keeps at least this from another foot unit (m) off town ground (the
   * radii above give 7.4 m at the shipped scale, which set the spacing of a group walking abreast).
   * Stopped units and town ground keep the radii above (posts in houses and trench bays).
   * 5.1 crowding round 4 (C3): 12 -> 16 m.
   */
  marchFootM: 16,
  /** Overlap below this share of the gap is ignored (no endless sub-metre nudging = no jitter). */
  deadband: 0.12,
} as const;

/**
 * March routing (march.ts / nav.ts): on the march nav grid, off-road cells cost at least this
 * many times a flat road cell (speed alone gives tracked 1 / 0.78 = 1.28 at the large army scales, too
 * small: a road at 45 degrees to the straight line was never taken). 2.2 takes a road that lies
 * up to about a quarter of the trip's length off the straight line.
 */
export const MARCH = {
  offRoadCost: 2.2,
  /**
   * Trucks (wheeled march grid): the most road-bound class. 5.1 soak: on their speed-only grid (open
   * 1.8 x road) only 43-58 % of their marching distance was on roads. Trucks march unless TACTICS sets
   * them deployed (no automatic contact switch: a truck never deploys to fight).
   */
  wheeledOffRoadCost: 3.2,
  /** Automatic posture: a known hostile this close (m) when the route is planned means deployed. */
  contactRadiusM: 600,
  /** 5.2 … and it stays deployed until none is left within this (m). */
  contactLeaveM: 800,
  /** A motorized squad mounts its trucks for a trip longer than this (m; movement.MOTOR.minTripM). */
  mountTripM: 180,
} as const;

/**
 * Finished trench bays on the nav grids (navWorks.ts): cells within bandM of a bay's line cost this
 * many times more for trucks and tanks (never impassable: nothing can be sealed in by a trench line).
 * Foot is unchanged. Road cells are never marked (trench lines break at roads).
 */
export const TRENCH_NAV = {
  wheeledCost: 8,
  trackedCost: 1.5,
  /** Half-width of the marked band (m): >= one nav cell, so a crossing always pays at least two cells. */
  bandM: 8,
  /** Seconds between syncs of the mask with the finished bays (sim per-second pass). */
  syncSeconds: 1,
} as const;

/** Formation kind of a unit (table row). */
export function formationKindOf(u: Unit): FormationKind {
  const id = u.def.id;
  if (id === 'supply_truck' || id === 'train') return 'truck';
  if (u.def.kind === 'vehicle') return 'tank';
  if (id === 'recon' || id === 'commander') return 'light';
  if (u.def.kind === 'crew' && id !== 'mg') return 'gun';
  return 'infantry';
}

/** Table row of a unit. */
export function formationOf(u: Unit): FormationRow {
  return FORMATION[formationKindOf(u)];
}

/**
 * 5.1 crowding round 4 (ringSlots.ts): slot rings round a shared target. Diagnosis (.probe/5.1/crowd):
 * every front of a faction on one capital got the identical siege / storm ring (it depended only on the
 * target and the own HQ), so 175 of 264 slots of faction 2's storm (seed 7, 1209 s) lay within 5 m of
 * another front's slot, and the storm ring itself was 25 m in radius.
 */
export const RINGS = {
  /** Interval along a ring and between rings on open ground (m): the infantry line interval and echelon depth. */
  openLateralM: 30,
  openDepthM: 45,
  /** The same on town ground (streets and yards: the town floor of the spacing table, 11 m, with room). */
  townLateralM: 16,
  townDepthM: 28,
  /**
   * Storm core: rings inside victory.command_radius_m are shared by every storming front (round-robin)
   * at the town floor (11 m) with room, so the HQ is taken by a dozen squads, not one per front
   * (soak s7_crowd: no elimination when each front's sub-arc held one slot inside 38 m).
   */
  coreLateralM: 12,
  coreDepthM: 13,
  /** Home defence: first ring radius round the own HQ (m; the 3.0 perimeter strongpoints stand at 210 m), arc half-width (rad). */
  homeR0M: 220,
  homeHalfArc: (100 * Math.PI) / 180,
  /** Home defence: a known enemy within this of the HQ sets the arc's bearing (else the city exit's). */
  homeThreatM: 1200,
  /** Home defence: finished own trenches within this of the HQ give bays as posts (m). */
  homeTrenchM: 450,
} as const;
