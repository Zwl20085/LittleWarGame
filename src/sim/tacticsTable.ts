/**
 * 5.1 unit tactics (owner: "the game unit AI seems not so clever"): the thresholds of every
 * small-unit reaction in tactics*.ts, in one table. Distances in metres, times in seconds.
 * See .probe/5.1/tactics/ASSESSMENT.md for what each rule replaces.
 */
/** A/B switch for headless comparisons (scripts and tests only): false = the pre-5.1 behaviour. */
export const TACTICS_AB = { on: true };

export const TACTICS = {
  // ---- contact sensing (tacticsSense.ts) ----
  /** Known enemies within this radius are considered (heavy tank gun 250 m + margin). */
  senseR: 270,
  /** No sensing query when the faction's enemy-distance grid says the nearest enemy ground is farther than senseR + this. */
  senseGridSlackM: 120,
  /** Shot at (suppression or damage) within this many seconds = under fire. */
  underFireS: 4,
  /** In contact when a known enemy's weapon reaches me: its range x this. */
  contactRangeK: 1.1,

  // ---- 1. use of ground (tacticsCover.ts) ----
  /** In contact and in the open: cover / concealment searched within this of the unit. */
  coverReachM: 60,
  /** Holding a line slot: the cover search stays within this of the slot, capped at half the formation gap (formationTable). */
  coverSlotLeashM: 35,
  /** A finished friendly trench / sandbag line within this is preferred (worth trenchBonusM metres). */
  trenchReachM: 70,
  trenchBonusM: 25,
  /** A cover spot nearer than this is "here" (stop and fire). */
  coverHereM: 4,
  /** A friend's cover choice keeps others a cover gap away for this long (s). */
  claimS: 15,
  /** A cached cover choice is re-searched after this long or when the unit moved coverMovedM. */
  coverRecheckS: 3,
  coverMovedM: 25,
  /** Bounding under fire: the next bound is a cover spot at most this far toward the slot. */
  boundM: 55,
  /** A bound must gain at least this much toward the slot. */
  boundGainM: 12,
  /** Halt-to-fire round: a squad with a target runs at most this far to cover when nobody shoots at it, and only to a spot within its range x coverKeepRangeK of the target. */
  coverFireReachM: 35,
  coverKeepRangeK: 0.95,

  // ---- 2. reaction to fire (tacticsFire.ts) ----
  /** Under fire with at least this much suppression: go to ground. */
  groundSuppression: 15,
  /** Gone to ground lasts this long after the last trigger. */
  groundHoldS: 5,
  /** Incoming direct fire hit chance on a unit gone to ground (and not moving). */
  groundHitMul: 0.6,
  /** Fire interval multiplier of a unit gone to ground. */
  groundIntervalMul: 1.3,
  /** Crawl to cover only when it is this close; otherwise stay flat. */
  crawlM: 22,
  /** Halt-to-fire round (fireHalt.ts): a suppressed squad in the open makes for cover within this (7 s at its pace), a pinned one within crawlPinnedM. */
  crawlOpenM: 45,
  crawlPinnedM: 12,
  /** Beaten zone: at least `beatenBursts` shell bursts within `beatenR` of a unit in `beatenS`. */
  beatenR: 45,
  beatenS: 12,
  beatenBursts: 2,
  /** Ring buffer of recent shell bursts per world. */
  burstRing: 256,
  /** Squads disperse this far out of the beaten zone (cover near that point preferred). */
  disperseM: 70,
  disperseCoverR: 30,
  /** Crews displace laterally after being shelled: MG / AT (inside crewai's hold radius) and guns. */
  displaceCrewM: 40,
  displaceGunM: 70,
  /** No second displacement within this long. */
  displaceCooldownS: 25,

  // ---- 3. threat-matched response (tacticsThreat.ts) ----
  /** A known enemy tank is a danger to foot troops within its gun range x this. */
  tankDangerK: 1.05,
  /** Foot troops with no cover in reach back off to the tank's range x this. */
  tankBackoffK: 1.15,
  /** AT guns hold fire on a tank beyond range x this unless the shot is on its flank or rear. */
  atHoldFireK: 0.7,
  /** Aspect off the target's hull front, in degrees, from which a shot counts as a flank shot. Read only with ARMOUR_FACING_AB off: the arcs are ARMOUR_FACING's (armourFacing.ts). */
  flankDeg: 55,
  /** MG post: lateral candidates either side of the wanted post, span and sample count. */
  mgPostSpanM: 36,
  mgPostSamples: 7,
  /** MG field of fire is sampled every this many metres out to the gun's range. */
  mgFieldStepM: 20,
  /** A tank does not drive into town / forest within this of enemy ground without foot troops ... */
  tankCloseGroundEnemyM: 320,
  /** ... meaning friendly foot within this of the tank or of its destination. */
  tankEscortM: 90,
  /** On a binding attack order riflemen do not wait for a tank when a friendly AT gun or tank is within this. */
  attackTankEscortM: 150,
  /** A tank halts to fire when it outranges the target by at least this. */
  standoffMarginM: 20,

  // ---- high ground (tacticsHeight.ts; VISION's heightAdvantageAt / bestObservationSpot) ----
  /** A spot is worth taking for observation from this advantage (m above the ground it looks over). */
  obsMinAdvantageM: 3,
  /** Howitzers / mortars may move this far from their post to a better observation spot (which must clear rules.vision.artillery.min_advantage_m over the optics ring). */
  gunObsLeashM: 60,
  /** Wide gun-post search (tacticsHeight.gunHeightPost): radius around the usual post and grid step. */
  gunWideR: 350,
  gunWideStepM: 25,
  /** A height post may be at most this much nearer enemy ground than the usual post. */
  gunCloserM: 30,
  /** The post keeps the front's enemy mass within range x this. */
  gunInRangeK: 0.95,
  /** Mortars (short range) search from a point this much nearer the enemy than the usual post. */
  mortarSearchFwdM: 80,
  /** A gun within this of its height post is on it (round 2: 15 -> 10; on a narrow crest 15 m off lost the height). */
  gunOnPostM: 10,
  /** A gun walks to its height post before setting up only when the post is at most this far. */
  gunWalkMaxM: 450,
  /** A gun already set up (no target) packs and walks to its height post only when it is at most this far. */
  gunSetWalkMaxM: 150,
  /** A "no height" answer is re-searched when the fight point moved this far; a post is dropped when enemy ground came half this nearer to it. */
  gunRepostM: 200,
  /** A "no height" answer is re-searched after this long (s). */
  gunRetryS: 20,
  /** A height post is kept this long (s) even if the jittery enemy mass drifts out of reach (it still observes for the batteries). */
  gunPostMinHoldS: 150,
  /** After the minimum hold a post is kept while the enemy mass is within its reach x this. */
  gunKeepRangeK: 1.1,
  /** Holding front (no fight): a height post may stand this much farther from the front point than the usual post. */
  gunHoldBackM: 60,
  /** Shoot-and-scoot / displacement from a height: the new spot is looked for this far (m) from the old one. */
  gunScootMinM: 35,
  gunScootMaxM: 80,
  /** Local height (tacticsHeight.gunLocalHeight): an engaged gun without optics looks this far (m, grid step) around itself; 1 m of advantage is worth this many metres of walk. */
  gunLocalR: 110,
  gunLocalStepM: 10,
  gunLocalWalkPerM: 40,
  /**
   * Round 3 nearer heights (owner decision; tacticsHeight GUN_NEAR_AB): these gun types may post on a
   * height nearer the enemy than the usual post - gunCloserM. The post stays at least gunNearGroundM
   * from enemy-held ground (MG 170 m + a margin: unseen enemies stand on their own ground) and, when
   * nearer than the round 2 floor, beyond range + gunNearMarginM of every known direct-fire enemy
   * (rifle 110, MG 170, AT gun 200, tank guns up to 250 m: gunDirectMaxM bounds the search). Any post of these types is left at once when a known
   * direct-fire enemy comes within its range + gunLeaveMarginM (less than the entry margin: no flicker).
   */
  gunNearUnits: ['howitzer'] as readonly string[],
  gunNearGroundM: 200,
  gunNearMarginM: 100,
  gunLeaveMarginM: 60,
  gunDirectMaxM: 250,
  /** Nearer-height score: 1 m of advantage is worth this many metres of coming nearer enemy ground; a reverse-slope spot scores this many metres extra. */
  gunNearPerM: 100,
  gunRevSlopeBonusM: 1.5,
  /** A spot at or above the optics curve's knee (rules.vision.artillery.optics_curve second point, 6 m: factor 1.24 vs 0.75 at 3 m) scores this many metres extra (GUN_NEAR_AB). */
  gunKneeBonusM: 3,
  /**
   * Round 3b (lead option b; tacticsHeight GUN_SETUP_AB): a packed gun of these types about to set up on
   * a target first walks to a spot within gunSetupR (grid step gunSetupStepM) that stands at or above the
   * optics knee (rules.vision.artillery.optics_curve second point, 6 m) and keeps the target within range
   * x gunInRangeK; never nearer than gunNearGroundM to enemy ground nor within range + gunNearMarginM of a
   * known direct-fire enemy. Searched at most once per gunRetryS per gun. gunSetupR: wider than gunLocalR
   * (110 m) because >= 6 m spots are sparse (probe: best within 110 m often 3-5 m); 180 m is ~140 s at
   * towed speed (0.7 x 1.8 m/s).
   */
  gunSetupUnits: ['howitzer'] as readonly string[],
  gunSetupR: 180,
  gunSetupStepM: 15,
  /** A front commander looks for a height within this of its post. */
  commanderObsR: 120,
  /** Reverse slope: a crest at least crestM above the spot within crestLookM toward the threat masks it; searched within reverseSlopeR. */
  reverseSlopeR: 50,
  crestLookM: 60,
  crestM: 2,

  // ---- 4. target choice (tacticsTarget.ts, hooked into combat.selectTarget) ----
  /** Committed fire is tallied over windows this long (double-buffered). */
  ledgerWindowS: 1.2,
  /** A new target already taking fire that kills it within this many seconds is over-kill. */
  overkillTtkS: 3,
  overkillPenalty: 0.3,
  /** Score bonus for a flank / rear shot of an anti-tank weapon on an armoured vehicle. */
  flankBonus: 0.15,
  /** Penetration from which a direct-fire weapon counts as anti-tank. */
  atPenetration: 60,
  /** Crew-served weapons that fired within this long have revealed themselves. */
  revealedS: 8,
  revealedBonus: 0.2,
  /** Indirect fire never lands within this of a friendly unit (aim point). */
  mortarSafeM: 45,
  howitzerSafeM: 70,

  // ---- 5. self-preservation (tacticsFallback.ts) ----
  /** Losing: local friendly / known enemy value below this ... */
  losingRatio: 0.5,
  /** ... while under fire and below this hp share, or pinned / wavering. */
  losingHp: 0.6,
  /** Friendly strength is counted within this of the unit. */
  friendR: 150,
  /** One fall-back bound, then a cover spot within fallbackCoverR of its end. */
  fallbackBoundM: 90,
  fallbackCoverR: 35,
  /** The fall-back stops this far from enemy ground. */
  fallbackSafeM: 220,
  /** A routing unit runs to a rally point this far behind its position, at least routSafeM from enemy ground. */
  routRearM: 260,
  routSafeM: 300,
  /** The rally point is recomputed this often while routing. */
  routRecheckS: 10,
} as const;
