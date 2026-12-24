/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1). Every number of sectors.ts / sectorLine.ts in one
 * table (AI_DESIGN axiom 8); the numbers lab may write to it.
 */

/** A/B switches. `on` off = 5.2: no sectors are cut, nobody is dealt to one, nothing is dug or reported. */
export const SECTOR_AB = {
  on: true,
  /** Squads that stood on their sector post dig a level-1 bay there for nothing. */
  digIn: true,
  /** The HQ mounts its attacks as attack-axis tasks from the attack force (sectorAxis.ts). */
  axes: true,
  /** … and, with force for two arms and a junction to close on, as a pincer. */
  pincer: true,
  /**
   * 6.0 P1 ONE attack machine: while the HQ has an operation under way, its fronts neither choose an objective of their
   * own nor push for one; their free force waits in depth (sectorAxis.frontMayAttack). Off: the fronts attack beside
   * the HQ's operations as before.
   */
  oneChooser: true,
  /** The attacker's shoulders on the walls of each arm's corridor, and the halt of an arm whose neck cannot be kept open (sectorAxis.shoulders, neck.ts). */
  shoulders: true,
  /** A threatened town a manned sector holds gets no garrison of its own (sectors.sectorHolds). */
  ownsPlaces: true,
  /** Operations of the third group (sectorAxis.ts): the pinning attack on a salient's face, the inner / outer ring of a closed pincer, the exploitation of a taken objective. */
  pin: true,
  rings: true,
  exploit: true,
  /** A sealed pocket of ours stands in all-round defence and breaks out toward relief (pocketCommand.ts). */
  pockets: true,
  /**
   * The HQ's operations budget (hqOps.ts): more than one operation (main effort + holding attacks), the main effort
   * massed to superiority from the whole free force with economy of force on the quiet sectors, probes when no sector
   * offers superiority, the operational reserve taking the rest, shoulders sized by pressure, the relief of a pocket.
   * Off: one axis from what stands within AXES.pickWithinM of its tail, as before.
   */
  ops: true,
  /** The force of an HQ axis is a party planned by the front planner (drawnAxis.ts). (No off state is kept: the phase-line machine is gone.) */
};

/**
 * Squads on a sector, and those of them that are a sector's screen: no other planner draws a screen squad. Written by
 * sectors.ts only, rebuilt at every look; kept here (no imports) so that any planner can ask without an import cycle.
 */
export const sectorHeld = new WeakSet<object>();
export const sectorScreen = new WeakSet<object>();
/** Units of an operational reserve that is held with no threat to answer (defence.ts writes it): the HQ's operations may draw on them (sectors.attackForce). */
export const reserveLent = new WeakSet<object>();
export const onSector = (u: object): boolean => SECTOR_AB.on && sectorHeld.has(u);
export const onScreen = (u: object): boolean => SECTOR_AB.on && sectorScreen.has(u);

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
  /** Vertices of a sector's polyline are about this far apart (m). */
  vertexM: 32,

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
  /** A sector changes its owning front only for one nearer by this much (m). */
  ownerSwitchM: 250,

  // ---- garrison
  /** The screen: squads a sector must have. */
  screenSquads: 1,
  /** Unit types dealt to sectors. */
  screenKinds: ['infantry', 'motor_inf'] as readonly string[],
  /** A squad below this share of its strength is not newly dealt to a sector. */
  dealMinHp: 0.4,
  /** A sector along water with no crossing needs this share of a screen (a thin watch: 0.5 = one squad per two sectors). */
  riverWatchMul: 0.5,
  /** … but only while the screens are stretched: with squads enough (every sector its own), a river sector gets a whole screen. */
  riverThinOnlyStretched: true,
  /** A sector with a crossing needs this many squads more. */
  crossingExtra: 1,
  /** Water this far ahead of (or under) a sector's middle makes it a river sector (m); a crossing within this of it (m). */
  riverLookM: 140,
  crossingNearM: 180,
  /** When squads are short one squad covers up to this many sectors' worth of screen (picket). */
  maxCoverSectors: 3,
  /** The screens take at most this share of the squads that can be dealt before coverage is widened; a finisher's share. */
  screenShareMax: 0.5,
  finishShareMax: 0.35,
  /** Squads called back from the HQ's occupation detachments per look while a screen stands empty (the rear's own parties and garrisons are left). */
  reclaimPerThink: 2,
  /** … but never fewer than this many squads (a small army still pickets its line). */
  minScreenSquads: 2,
  /** Coverage narrows again only with this many squads to spare. */
  narrowSpare: 2,
  /** Coverage per squad changes only after the need for it has stood this long (s); the first deal is at once. */
  coverHoldS: 30,
  /** A squad stays on its sector at least this long (s) before the budget may move it to another or release it as surplus (events still strike it: a manual order, a rout, the sector gone). */
  minStayS: 90,
  /** The screens' share of the screen-kind squads while the capital is under threat (homeThreat.active). */
  homeShareMax: 0.35,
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
  /** … a move forward at least this, and at most one every fwdEveryS per sector (the line follows an advance in bounds, not at a creep). */
  fwdStepM: 120,
  fwdEveryS: 30,
  backSlackM: 120,
  /** Adjacent sectors' stand lines differ by at most this (m): the neighbours of a sector that falls back bend back. */
  bendM: 150,
  /** Threatened (the block's reserve comes): known enemy opposite above this x the value of our troops round the sector. */
  threatRatio: 1.2,
  /** Outmatched (0: never): above this x, with the enemy within fallTriggerM of the line: the sector falls back one step (the one with own trench bays, else the middle one), at most every fallEveryS, and does not go forward again for fallHoldS. */
  outmatchRatio: 2.5,
  fallTriggerM: 250,
  fallBackStepsM: [200, 250, 300],
  fallEveryS: 30,
  fallHoldS: 90,
  /** A sector that falls back leaves one squad standing for this long as its rearguard (s; 0: none). */
  rearguardS: 20,
  // ---- depth: local reserves
  /** One reserve per block of this many adjacent sectors; at most reserveMaxPerBlock squads, reserveShareMax of the screen-kind squads in all. */
  reserveSpan: 3,
  reserveMaxPerBlock: 2,
  reserveShareMax: 0.2,
  /** Where a reserve stands: this far behind the middle of its block; this far behind a threatened sector; squads this far apart (m). */
  /** Support weapons of a manned sector (sectors.support): direct-fire crews close behind the stand line, indirect ones in depth; taken within supportReachM. */
  supportLine: 2,
  supportDeep: 1,
  supportBackM: 18,
  supportDeepM: 150,
  supportGapM: 40,
  supportReachM: 1200,
  reserveBackM: 220,
  reserveCloseM: 50,
  reserveGapM: 50,
  /** While the HQ runs an operation a front's free force waits this far behind the middle of its sectors (m). */
  depthBackM: 260,
  /** A place within this of a manned sector's stand line is held by that sector: no garrison for it (m). */
  holdsPlaceM: 220,
  /** A reserve that went to a threatened sector stays behind it this long after the threat is gone (s). */
  reserveHoldS: 45,
  /** Desired strength of a sector: this × the enemy strength known opposite, in squads, at most `maxSquads` … */
  desiredRatio: 0.5,
  /** … lowered only when the estimate falls this share of a squad below the next lower number. */
  desiredDownMargin: 0.5,
  maxSquads: 3,
  /** … read within `oppositeM` of the point `oppositeAheadM` ahead of the sector's middle. */
  oppositeAheadM: 150,
  oppositeM: 320,
  /** Screens and reinforcements together take at most this share of the squads that can be dealt. */
  defenceShareMax: 0.6,
  /** A squad of another front counts this much farther away than one of the sector's own front (m). */
  transferPenaltyM: 300,
  /** A sector whose post nobody could reach is not dealt anybody for this long (s). */
  unreachableRestS: 120,

  // ---- posts
  /** Posts stand this far behind the line (m). */
  leanM: 20,
  /** … and this far behind it along water (the line runs down the middle of the river: the bank, not the water's edge). */
  riverLeanM: 60,
  /** The reachability service may move a post this far (m); else the post is tried farther back in these steps (m). */
  postWithinM: 70,
  backStepsM: [60, 120] as readonly number[],
  /** A squad keeps its post while it is within this of where it would stand now (m). */
  postKeepM: 70,
  /** Candidates round the ideal post: along the line and in depth (m), scored by cover, height and an own bay. */
  searchAlongM: [0, -24, 24] as readonly number[],
  searchDepthM: [0, -16, 14] as readonly number[],
  wCover: 1,
  wHeightPerM: 0.15,
  wShiftPerM: 0.02,
  /** An own finished trench bay within this of the ideal post is the post (m). */
  bayReachM: 30,

  // ---- dig-in
  /** A squad that stood within `standM` of its post for `digAfterS` digs in. */
  digAfterS: 45,
  standM: 30,
  /** The dug line is this long (m), costs this much production (WORKS.trench.costP is the paid price). */
  digLenM: 32,
  autoDigCostP: 0,
  /** New dig-ins per faction and front think. */
  digStartsPerThink: 2,
  /** No dig-in with a known armed enemy this near (m). */
  digEnemyM: 120,

  // ---- reports
  /** A friendly combat unit within this of a piece of line covers it (m): half a sector. */
  // (half a squad's frontage and the gap its rifles cover)
  coverRadiusM: FRONTAGE.frontageM / 2 + FRONTAGE.coverGapM,
  /** A sector within this of a player-drawn or ordered defence line is that line's (m). */
  coverLineM: 150,
  /** … and a player-drawn line to man snaps the sectors within this of it (m). */
  drawnSnapM: 400,
} as const;

/** Lab / test counters: why squads left sectors and how many joined (reset by the caller). */
export const SECTOR_COUNT: Record<string, number> = {};
export const countSector = (k: string): void => { SECTOR_COUNT[k] = (SECTOR_COUNT[k] ?? 0) + 1; };
