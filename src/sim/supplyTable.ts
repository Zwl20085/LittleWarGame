import { NECK } from './neck';

/**
 * 6.0 stage D: every number and switch of the supply network (docs/SUPPLY_DESIGN.md sections 5 and 7; axiom 8:
 * numbers in tables, mechanisms behind switches). The numbers lab sweeps these keys (`SUPPLY_NET.x`, `SUPPLY_FEED.x`).
 * No sim imports but neck.ts (the one table width of a corridor).
 */

/**
 * Switches (A/B in the lab: `--ab SUPPLY_AB.trace=off`). With all of them off the sim behaves as before stage D.
 *   field        the denial field and the trace are computed at all (off: every query answers "open", no pockets)
 *   inSupply     sim.inSupply (income, stock intake, belts, the capital's cut-off ring) is a case of the trace
 *   network      supplyLines.ts answers from the network (off: stage C's one road route from the capital)
 *   byMission    convoy need is keyed by mission (front, sector group, party, reserve) and the supply point is
 *                walked back along the mission's feed route (off: per Front, on the straight line home)
 *   dumps        forward dumps at intervals behind an advancing party
 *   consumption  the dispatch cap has a consumption-rate term (off: proportional to the deficit only)
 *   handover     a truck's hand-over is not throttled by the crowd of takers beyond what the area cap allows
 *   interdiction trucks refuse cut links and may refuse or be turned back on interdicted ones
 */
export const SUPPLY_AB = { field: true, inSupply: true, network: true, byMission: true, dumps: true, consumption: true, handover: true, interdiction: true };

export const SUPPLY_NET = {
  /** The field of a faction is rebuilt every this many seconds; factions are staggered over the ticks between. */
  periodS: 2,
  /** A field of an ENEMY as a side knows it (enemy feed, enemy pockets) is rebuilt on demand, at most this often (s). */
  enemyPeriodS: 6,

  // ---- denial field (per known hostile armed unit, by its weapon's range)
  /** Denied ground: within range x denyShare of it, at least denyMinM, at most denyMaxM (m). */
  denyShare: 0.5,
  denyMinM: 48,
  denyMaxM: 110,
  /** Under fire: within range x fireShare (direct-fire weapons only), at most fireMaxM (m). */
  fireShare: 0.8,
  fireMaxM: 260,
  /** A unit without a round for its weapon denies nothing (false: it still does). */
  dryDeniesNothing: true,
  /** Own armed units keep the ground within this of them passable for their side whatever stands near (m). */
  ownHoldM: 36,
  /** The capital's own streets are held within this (m). */
  capitalHoldM: 90,

  // ---- ground trace
  /** Clearance to denied ground is measured up to this (m). */
  clearCapM: 400,
  /** THE TABLE WIDTH (neck.ts NECK.minWidthM): a trace whose neck is narrower is interdicted (m). */
  openNeckM: NECK.minWidthM as number,
  /** An area reads the neck of the widest way to any ground within this of it (m): the fight at its own line is not its neck. */
  neckLookM: 160,

  // ---- truck trace (the same grid on the wheeled class)
  /** Cost of a metre off the road and of a metre under fire, in road metres. */
  offRoadCost: 3,
  fireCost: 4,
  /** A truck route with more than this under fire (m) is interdicted; the last neckLookM before the fed ground do not count. */
  fireOkM: 48,
  /** A place is a source of the truck trace with at least this share of a truck's load in stock. */
  depotMinLoads: 0.2,

  // ---- pockets
  /** A component without a way home is listed as a pocket from this many units on (smaller ones are still cut). */
  pocketMinUnits: 3,
  /** The search for the nearest friendly ground through a pocket's wall goes at most this far (m). */
  reliefSearchM: 640,

  // ---- network queries (supplyLines.ts)
  /** A crossing, a road junction or a place within this of the route is on it (m). */
  onRouteM: 45,
  placeOnRouteM: 90,
  /** Route points are thinned to about this spacing (m). */
  stepM: 40,
  /** Closing a point closes the truck grid within this of it (m). */
  closeM: 135,
  /** What is fed loses its trace when the best detour costs more than detourRatio x the route + detourSlackM (road metres). */
  detourRatio: 1.35,
  detourSlackM: 250,
  /** Alternatives: the cells of the routes found so far cost this many times more; one is kept when it shares less than altShare of its length with them and costs at most altMaxRatio x the best. */
  altPenalty: 6,
  altShare: 0.6,
  altMaxRatio: 3,
  altMax: 3,
  /** Link capacity under interdiction (share). */
  interdictedCapacity: 0.5,
  /** Duty factor of a force in contact (share of the time it fires), and truck speed on a route for the lift estimate (m/s; 0: the truck's own). */
  dutyInContact: 0.35,
  /** Seconds a truck spends loading and handing over per round trip. */
  turnaroundS: 45,
} as const;

/** Feeding by mission (convoy.ts; step 2). */
export const SUPPLY_FEED = {
  /** Neighbouring sectors of a front are fed as one group of this many. */
  sectorGroup: 2,
  /** A mission's supply point stands this far behind its rearmost units along its feed route (m), at most backMaxM behind its middle. */
  standoffM: 110,
  backMaxM: 420,
  /** It is not under fire and at least this far from the known enemy (m). */
  safeM: 170,
  /** It moves only when the new point is this far from the old one (m): no chasing a centroid. */
  moveM: 90,
  /** A mission smaller than this is fed with its home front (units). */
  minUnits: 3,
  /** A needy unit counts for its mission's middle only within this of it (m). */
  needyNearM: 600,
  /** The supply point is drawn toward the middle of the mission's needy units by half the way, this far at most (m). */
  needyPullM: 220,
  /** With no known enemy within quietEnemyM of the mission's middle the point stands quietStandoffM behind it (inside hand-over reach), not standoffM. */
  quietEnemyM: 500,
  quietStandoffM: 50,
  /** A party's supply point moves in steps of dumpEveryM / 2 and leaves a forward dump at each stand; a mission (and an empty dump nobody uses) is forgotten after dumpKeepS. */
  dumpEveryM: 300,
  dumpKeepS: 120,
  /** Consumption term: the cargo that may be out for a mission is raised by its use (mean over useWindowS) x (lookAheadS + the trucks' trip time), and its truck limit by the trucks that use keeps turning round. */
  useWindowS: 60,
  lookAheadS: 60,
} as const;
