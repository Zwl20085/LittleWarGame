/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1). Every number of sectors.ts / sectorLine.ts in one
 * table (COMBAT_MOVEMENT axiom 8); the numbers lab may write to it.
 */

/**
 * 6.0 the defended frontage of one rifle squad: on its post it deploys in `teams` fire teams over `frontageM`
 * (squadFrontage.ts); a gap of `coverGapM` beyond its end men is still under its rifles. Sector length, cover radius
 * and the picket arithmetic derive from these two.
 */
export const FRONTAGE = {
  frontageM: 100,
  teams: 3,
  coverGapM: 75,
  /** Each team digs a bay this long at its place (m). */
  teamBayM: 24,
  /** A squad is deployed while within this of its post (m). */
  deployWithinM: 30,
} as const;

export const SECTORS = {
  // ---- the line
  /** Grid of the place-boundary map (m). */
  cellM: 32,
  /** The boundary between own and hostile holdings is front only where both sides' nearest place is within this (m): farther out is wilderness nobody holds. */
  maxPlaceDistM: 900,
  /** A capital counts as this much nearer than a settlement (m): its ground reaches farther. */
  capitalReachM: 150,
  /** Stretches of line shorter than this are not front (m). */
  minRunM: 96,

  // ---- sectors
  // (one squad's frontage and the gap its rifles cover on either side)
  lengthM: FRONTAGE.frontageM + 2 * FRONTAGE.coverGapM,
  /** Re-cut look every this many seconds … */
  recutEveryS: 10,
  /** … and a sector is cut again only when this share of its vertices lies farther than `recutMoveM` from the line. */
  recutMoveM: 80,
  recutOffShare: 0.3,
  /** A new sector takes over the id (owner, squads) of a dropped one whose middle is within this (m). */
  matchM: 800,

  // ---- garrison
  /** The screen: squads a sector must have. */
  screenSquads: 1,
  /** A sector along water with no crossing needs this share of a screen (a thin watch: 0.5 = one squad per two sectors). */
  riverWatchMul: 0.5,
  /** A sector with a crossing needs this many squads more. */
  crossingExtra: 1,
  /** Water this far ahead of (or under) a sector's middle makes it a river sector (m); a crossing within this of it (m). */
  riverLookM: 140,
  crossingNearM: 180,
  // ---- the line at contact and the fall-back line (sectorContact.ts)
  /** Contact is read (own and enemy strength, threat, where the line is stood) this often (s). */
  contactEveryS: 4,
  /** A unit counts for a sector when it is within half the sector + this of its middle, sideways (m). */
  laneSlackM: 20,
  /** The stand line follows our free troops forward: this far behind the second most forward of them, never nearer the nearest known enemy than standOffM, at most maxFwdM ahead of the cut line. */
  followM: 40,
  standOffM: 150,
  maxFwdM: 500,
  /** … and is never stood further behind the cut line than this (m). */
  maxBackM: 500,
  /** A move of the stand line is at least this (m); "nobody of ours is on the line" = nobody within this of it. */
  shiftStepM: 60,
  /** … a move forward at least this, so the line follows an advance in bounds, not at a creep. */
  fwdStepM: 120,
  backSlackM: 120,
  /** Adjacent sectors' stand lines differ by at most this (m): the neighbours of a sector that falls back bend back. */
  bendM: 150,
  /** Threatened (the block's reserve comes): known enemy opposite above this x the value of our troops round the sector. */
  threatRatio: 1.2,
  /** Outmatched (0: never): above this x, with the enemy within fallTriggerM of the line: the sector falls back one step (the one with own trench bays, else the middle one), at most every fallEveryS. fallHoldS: how long its squads count as falling back (sectors.ts). */
  outmatchRatio: 2.5,
  fallTriggerM: 250,
  // ---- depth: local reserves
  /** … read within `oppositeM` of the point `oppositeAheadM` ahead of the sector's middle. */
  oppositeAheadM: 150,
  oppositeM: 320,

  // ---- posts

  // ---- dig-in
  /** The dug line costs this much production (WORKS.trench.costP is the paid price). */
  autoDigCostP: 0,
  /** No dig-in with a known armed enemy this near (m). */
  digEnemyM: 120,

  // ---- reports
  /** A friendly combat unit within this of a piece of line covers it (m): half a sector. */
  // (half a squad's frontage and the gap its rifles cover)
  coverRadiusM: FRONTAGE.frontageM / 2 + FRONTAGE.coverGapM,
} as const;

/** Lab / test counters: why squads left sectors and how many joined (reset by the caller). */
export const SECTOR_COUNT: Record<string, number> = {};
export const countSector = (k: string): void => { SECTOR_COUNT[k] = (SECTOR_COUNT[k] ?? 0) + 1; };
