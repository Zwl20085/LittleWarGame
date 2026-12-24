import { DEG } from './vec';

/**
 * Numbers of the command layer that are read on both sides of the 6.0 command structure (docs/CUTOVER_6.md, section 2):
 * in a table of their own, so that who needs a number does not hold the module that used to own it. No code here, and no
 * import but the unit of angles: it can be read at the top level of any module. The old modules pass their own on.
 */

/** Storm of a capital (storm.ts; corridor.ts reads the arc). */
export const STORM = {
  /** Defence forecast: known hostile value within this radius of the capital… */
  defenceR: 320,
  /** …plus this much value per finished trench / sandbag line within `defenceR`. */
  trenchValue: 160,
  sandbagValue: 80,
  /** 2.0: finished pillbox / bunker value (the building; its garrison counts as units). */
  pillboxValue: 300,
  bunkerValue: 550,
  /** Our value within `massR` of the capital that counts as the storm mass. */
  massR: 500,
  /** Storm at mass ≥ massRatio × forecast; after `formMaxS` storm anyway at ≥ minRatio, else dig. */
  massRatio: 1.6,
  minRatio: 1.1,
  formMinS: 40,
  formMaxS: 150,
  /** A storm stalls when, after `stallS`, the forecast is still ≥ stallKeep × its value at the start and the mass < 1.5 × it. */
  stallS: 75,
  stallKeep: 0.8,
  /** Dig phase: storm again once the forecast has fallen to wornShare × its value when digging began (or mass ≥ massRatio ×), between digMinS and digMaxS. */
  wornShare: 0.7,
  digMinS: 60,
  digMaxS: 200,
  /** Whole capital siege gives up (timeout) after this long. */
  maxS: 1200,
  /** A group within this distance of an enemy capital it targets lays siege to it (instead of marching frontal). */
  engageM: 1800,
  /** Siege only when the forecast is at least this share of the group (an empty capital is simply taken). */
  minDefenceShare: 0.2,
  /** Storm: the whole line's slots close on the capital (innermost ring of this radius, ±stormArc toward our side; 5.1 crowding: 25 -> 20 m, inside victory.command_radius_m 38 m; rings outward from it). */
  stormRingM: 20,
  stormArc: 1.4,
  /**
   * 5.1 tempo (Lead decision, item 5c): our units holding encirclement settlements round the capital
   * (encircle.ts heldEncircling: flank / far side, 300-1800 m out), within encircleHoldR of one and
   * outside massR, count at this share toward the storm mass: the ring that cuts the capital off is part
   * of the siege. The cap of ENCIRCLE.maxAssaultFronts assaulting fronts is unchanged.
   */
  encircleMassShare: 0.5,
  encircleHoldR: 200,
} as const;

/** Battle doctrines (doctrine.ts; corridor.ts reads the arc of a siege). */
export const DOCTRINE = {
  /** Flank waypoint: angle off the front→target axis and distance factor. */
  flankAngle: 70 * DEG,
  flankReach: 0.75,
  /** Share of the group sent on the manoeuvre (flank / pincer). */
  maneuverShare: 0.45,
  minManeuver: 4,
  /** Infiltration teams: share of the group, cap. */
  infiltrateShare: 0.15,
  maxInfiltrators: 8,
  /** Forming up at the waypoint: fraction arrived, or give up waiting after this. */
  formRatio: 0.7,
  formTimeoutS: 110,
  assaultTimeoutS: 260,
  /** Siege ring: distance from the settlement edge, arc half-width, dig budget. */
  siegeStandoffM: 230,
  siegeArc: 75 * DEG,
  siegeMinS: 150,
  siegeMaxS: 360,
  siegeParty: 10,
  /** Siege only when the place is defended by at least this share of our group value. */
  siegeDefenceRatio: 0.45,
  rethinkS: 75,
} as const;

/** Encirclement of a capital (encircle.ts; capitalCutOff.ts reads the band). */
export const ENCIRCLE = {
  /** Fronts of one faction assaulting one capital at once. */
  maxAssaultFronts: 4,
  /** An assaulting front with fewer field units than this is spent: a fresh front takes its place. */
  spentUnits: 12,
  /** Encirclement targets: enemy-held settlements within this of its capital (m) … */
  reachM: 1800,
  /** … and at least this far from it (the capital's own ground is the assault's). */
  minFromCapitalM: 300,
  /** … at least this far round from the bearing toward our capital, seen from theirs (flank and far side). */
  minOffAxis: 60 * DEG,
} as const;

/** The neck of a corridor (neck.ts; supplyTable.ts reads the width). */
export const NECK = {
  /** Stations along the corridor are this far apart (m); a wall troop counts for the stations within this of it along the axis. */
  stepM: 60,
  bandM: 40,
  /** A wall farther out than this does not press on the corridor (m): the widest a corridor is counted. */
  openM: 400,
  /** THE TABLE WIDTH: a corridor narrower than this at its neck is in danger (m). A wall nearer than half of it wants a shoulder. */
  minWidthM: 240,
  /** A corridor shorter than this has no neck worth a shoulder (m). */
  minDepthM: 150,
  /** A shoulder post is this many units, stands this far out from the axis on its wall (m). */
  shoulderUnits: 3,
  shoulderOutM: 110,
} as const;

/** Defence of the capital (homeguard.ts; the works read its distances). */
export const HOME = {
  /** Known enemies inside this radius of the capital count fully (in contact). */
  contactM: 450,
  /** …inside this radius at `offAxisWeight` unless they head for the capital (then fully). */
  scanM: 900,
  offAxisWeight: 0.35,
  /** …or this if their group is not closing in (a front line standing near the capital kept the alarm on for good). */
  offAxisIdleWeight: 0.1,
  /** Enemies heading for the capital (spearhead / their group's target / destination) out to this range, weight falling linearly from scanM. */
  farM: 2400,
  /** …and only while that group's mean distance to the capital shrinks at ≥ this (m/s, smoothed). */
  closingMps: 0.25,
  /** Own value inside this radius = the capital's garrison. */
  garrisonM: 250,
  /** Threat level = forecast ÷ (forecast + garrison + levelPad). */
  levelPad: 150,
  /** Raise the alarm at level ≥ activeLevel with a forecast ≥ minThreat; stand down below releaseLevel after calmS (and ≥ minHoldS active). */
  activeLevel: 0.4,
  minThreat: 150,
  releaseLevel: 0.25,
  calmS: 30,
  minHoldS: 60,
  /** Recall until own strength at home ≥ overmatch × forecast. */
  overmatch: 1.2,
  /** A group is recalled only if it can march home (at `marchMps`) within the threat's ETA + `reachSlackS`. */
  marchMps: 1.6,
  reachSlackS: 360,
  /** A recalled group is released early once the rest outweighs the forecast by `surplus` × overmatch (after ≥ `minRecallS`). */
  surplus: 1.0,
  minRecallS: 60,
  /** All groups come home only if the forecast × overmatch is ≥ this share of the whole army; otherwise one keeps attacking. */
  allGroupsShare: 0.5,
  /** Hopeless: forecast ≥ this × our whole army → no group marches home early (only once the enemy is within `gatesEtaS`); guards and works still go in. */
  hopelessRatio: 1.5,
  /** Round 7: also hopeless when the main attacker's whole known army is ≥ this × ours (its storm front alone may be smaller than our home army). */
  hopelessArmyRatio: 2,
  gatesEtaS: 120,
  /** Occupation detachments within this range of the capital are the first home guards. */
  occupyRecallM: 600,
  /** Home-guard detachments: free units inside guardRadiusM, at most guardMax. */
  guardRadiusM: 1500,
  guardMax: 14,
  /** 6.0: units of a mission are guards only for an attack that is coming (alert / breach), after the free ones; at most crewShare of the side's MGs and AT guns stand at the capital; off: as before. */
  missionGuards: true,
  crewShare: 0.34,
  /**
   * 6.0: the forecast counts an enemy with a manned sector of ours between it and the capital at this weight (1: as
   * before). The line is the capital's defence while it holds; what is through it, or opposite an open sector, counts whole.
   */
  screenedWeight: 0,
  /** The guards go back to the line only when the alarm has been off this long (it came back within a minute and the same units were recalled). */
  guardReleaseS: 90,
  /** Fortify at level ≥ fortifyLevel, or when a superior force heads our way with ETA ≤ fortifyEtaS; never with an enemy inside noDigM. */
  fortifyLevel: 0.2,
  fortifyEtaS: 900,
  /** A fortify order stands at least this long (no flicker), and is announced at most every 2 × this. */
  fortifyHoldS: 60,
  noDigM: 150,
  /** Works on the approach axis: trench line `trenchR` out, sandbags at the town edge `sandbagR`; caps per capital. */
  trenchR: 160,
  sandbagR: 85,
  maxTrench: 3,
  maxSandbag: 4,
  worksRadiusM: 260,
  /** At most this many unfinished home works at a time; diggers wanted per open work; P kept back for production (× work cost). */
  maxOpen: 2,
  diggersPerWork: 2,
  reserveCostMul: 0.5,
  /** Towns / cities with a defend directive: one trench across the approach, `placeTrenchPad` m outside the place radius. */
  placeTrenchPad: 40,
  /**
   * Round 7 (challenge lab): `alert` counts only contact, groups aimed at us inside scanM, and aimed
   * closing groups whose ETA is ≤ alarmEtaS. The wide `active` state (on 85–98 % of a rush match:
   * AI fronts marching out on a capital axis 15 min away) stays the readiness / recall trigger —
   * gating the recall on `alert` lost 4 more capitals in the lab (rush 3 / 10 min, rush_micro).
   */
  alarmEtaS: 240,
  /** Garrison weight of own units that cannot hold the HQ point (crews, vehicles, fixed MGs); eligible infantry count fully. */
  holdOtherWeight: 0.5,
  /** Recall ETA: the nearest aimed enemy group with at least this value (else the value-weighted mean). */
  etaGroupMin: 150,
} as const;

/** A drawn axis (drawnAxis.ts; groups/playerOrders.ts and the drawing tools read it). */
export const AXIS = {
  /** Step cadence (s). */
  everyS: 1,
  /** A unit this near its assembly slot (m) is present; the body goes at this share present, or after `formMaxS`. */
  formR: 45,
  formShare: 0.7,
  formMaxS: 90,
  /**
   * ...or, for a task of the HQ (the player's arrow forms up as before), as soon as the body is GATHERED: `formBodyShare` of it within `formBodyR` of the tail. The party's block
   * (frontslots.partyBlock) deals each squad its place by where it stands, so the last 100 m to an exact assembly
   * slot are walked forward, in the block, not at the tail (a main effort of 30 squads stood 90 s at its tail with
   * 32 % of its squad-time on the slot: lab arm trace). 0: off.
   */
  formBodyR: 160,
  formBodyShare: 0.6,
  /** Done: this share of the force within `doneR` (+ a little per unit) of the objective, no known armed enemy within `clearR`. */
  doneShare: 0.5,
  doneR: 90,
  clearR: 150,
  /** Blocked after this long without the mean distance to the objective falling by `progressM`. */
  stallS: 120,
  progressM: 15,
  /** Failed (`lost`) when fewer than this share of the force it set out with is left. */
  lostShare: 0.25,
  /** No units named: the line units of the fronts within `tailFrontM` of the tail, the nearest `frontShare` of them. */
  tailFrontM: 450,
  frontShare: 0.5,
  /** A finished task stays on the board this long (the map shows how it ended), then is dropped. */
  keepS: 20,
  /** A party's unit is at its place within this (m). */
  slotR: 45,
  /** A party whose planner holds (outmatched at the contact line) this long is `blocked: outmatched` (s). */
  heldS: 60,
} as const;

/** The high command (command.ts; groups/doctrineInput.ts and groupWorks.ts read it). */
export const HQ = {
  everySeconds: 5,
  threatRadius: 340,
  /** Max share of the army's value tied down in garrisons. */
  garrisonShare: 0.2,
  /** Garrison wants this many × the known threat's value (and at least `minGarrison`). */
  overmatch: 1.3,
  minGarrison: 2,
  assignRadius: 1600,
  releaseCalmSeconds: 45,
  occupyMaxDetachments: 3,
  occupySize: 3,
  occupyRange: 1400,
  /** Enemy-held ground must be at least this far away for an unescorted occupation. */
  occupySafeDist: 220,
  directivesShown: 6,
} as const;
