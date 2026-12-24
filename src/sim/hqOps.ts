/**
 * 6.0 THE HQ'S OPERATIONS BUDGET (docs/V6_DESIGN.md section 3.5, "More than one operation"). One table (AI_DESIGN
 * axiom 8) and the pure rules that read it; sectorAxis.thinkAxes is the one chooser that opens what they allow.
 *
 * - HOW MANY: by the HQ's fit attack force (free + in its own operations): `maxByForce`. Of them `AXES.max` at most are
 *   MAIN EFFORTS (an axis or the two arms of a pincer); the others are HOLDING ATTACKS.
 * - THE MAIN EFFORT is sized to SUPERIORITY, not to what stands near: the known enemy opposite its entry sector and at
 *   its head x `massRatio`, drawn from the whole free force within `massWithinM` (nearest first), at most `mainShare`
 *   of the force. Short of `massMinRatio` even so, there is no main effort there.
 * - ECONOMY OF FORCE: while a main effort lives, the local reserves of the quiet blocks away from it go back to the
 *   attack force (sectors.ts budget, `SectorBoard.mainSector`); the screens stay.
 * - A HOLDING ATTACK is a small party that goes `holdingFwdM` forward of a sector and holds there in contact (it fixes
 *   by fire, it does not assault): it is opened when the main effort starts to form, so the enemy sees it first (the
 *   feint), and it ends `holdingS` later or with the main effort.
 * - A PROBE is the same party sent alone when no sector offers superiority: at the sector with the least KNOWN enemy
 *   opposite. What it sights is the sector's strength at the next pick (`Sector.enemy` reads known enemy only).
 */
import type { V2 } from './vec';

export const HQ_OPS = {
  /** Operations of the HQ's own at a time, by its fit attack force (units free + in its operations): [from units, operations]. */
  maxByForce: [[0, 1], [14, 2], [26, 3], [44, 4]] as readonly (readonly [number, number])[],
  /** The main effort: own value / known enemy value wanted (at its head and opposite its entry sector); accepted down to massMinRatio (it then feels its way). */
  massRatio: 1.5,
  massMinRatio: 1.0,
  /** … drawn from the free force within this of its tail (m), at most this share of the free force and this many units. */
  massWithinM: 2000,
  mainShare: 0.6,
  mainMaxUnits: 36,
  /**
   * CONCENTRATION (whole-war round 2). While the side is not clearly superior in total (boldness below `concBelowBold`)
   * the HQ makes ONE main effort instead of a pincer, sized to `concRatio` x EVERYTHING the defender can bring in time:
   * the known enemy within `concRadiusM` of the entry plus `concReserveShare` of what is known between that and
   * `concReachM` (his reserve and his neighbours' depth). It may take `concShare` of the free force, `concMaxUnits` at
   * most, fetched from `concWithinM`; below `concMinRatio` it is not made (a probe instead). The entry is the stretch
   * where that sum is least (pickAxis). The effort is `concBold` bold (wider block, echelon start, lower go ratio).
   * Evidence: the breakthrough drill (LABS.md): at 1 : 1 on 1,200 m no attack breaks a commanded defender with a
   * reserve, the player's arrow included (103 m, 0.25 places); at 2 : 1 the arrow, the ordered single effort and
   * the HQ's own choice all do (556 - 700 m, 1.75 - 2 places). In the war the HQ sent 2 x 30 at two places, or 36
   * sized at 1.5 x the enemy known on ONE sector. `concentrate: false`: as before.
   */
  concentrate: true,
  concBelowBold: 0.5,
  concRatio: 2.2,
  concMinRatio: 1.6,
  concRadiusM: 600,
  concReachM: 1200,
  concReserveShare: 0.5,
  concShare: 0.8,
  concMaxUnits: 90,
  concWithinM: 3000,
  concBold: 0.5,
  /** In the choice of the entry the stretch's sum counts at this share of a sector's known enemy (it is several sectors' worth). */
  concCostShare: 0.4,
  /** A holding attack: this share of the free force (min / max units), this far forward of its sector's stand line (m), for this long (s). */
  holdingShare: 0.12,
  holdingMin: 3,
  holdingMax: 6,
  holdingFwdM: 140,
  holdingS: 150,
  /** … at least this far along the line from a main effort's tail and from another holding attack (m). */
  holdingApartM: 380,
  /** A probe (no main effort possible): units, how far forward (m), how long (s), and the rest of a sector after one (s). */
  probeUnits: 3,
  probeFwdM: 200,
  probeS: 70,
  probeRestS: 120,
  /** A sector probed within probeFreshS that showed less than probeWeakRatio x the mean known enemy of the line: its entry counts this many metres nearer. */
  probeFreshS: 180,
  probeWeakRatio: 0.7,
  probeBonusM: 300,
  /** The pick: a head on the road that feeds the enemy opposite counts this many metres nearer; an entry sector with a ford or bridge this many. */
  feedBonusM: 250,
  flankBonusM: 150,
  /** Next look after something was opened (s; AXES.everyS after a refusal). */
  everyS: 12,
  /** THE OPERATIONAL RESERVE TAKES THE REST: a front's fit free units that no operation took stand in its reserve (defence.ts), up to this many; the HQ's operations draw on a reserve that is held. */
  /**
   * A HOME ALARM stops the HQ's operations (and recalls every axis) only for a breach of the capital or a forecast
   * attack worth this share of the side's army (DefenceBoard.army); 0: any alarm, as before. The home guard and the
   * recalled groups answer the alarm either way. The whole war of 2026-12-24 (scripts/lab/trace, seed 7): with the
   * threat ladder no longer in the way the alarm was the first reason for an idle HQ (141 of 329 idle looks of the
   * four sides in 200 - 640 s), raised by a forecast of 150 (two squads) against armies of 300 units.
   */
  homeAlarmShare: 0.1,
  restToReserve: true,
  /** … and whether it does (its front may not attack) is decided anew only after this long (s); 0: every look, as before. */
  restHoldS: 0,
  reserveMax: 40,
  /** A shoulder post grows with the known enemy on its wall: units for value x shoulderRatio (neck.ts NECK.shoulderUnits at least, shoulderMax at most), enemy counted within shoulderPressM. */
  shoulderRatio: 0.8,
  shoulderMax: 8,
  shoulderPressM: 220,
  /** A relief operation for a pocket of ours (pocketCommand.ts): at least / at most units, and the pocket must hold at least this many armed units. */
  reliefMin: 5,
  reliefMax: 20,
  reliefPocketMin: 4,
  /** … this share of the pocket's armed units, opened once the pocket has been sealed this long (s). */
  reliefShare: 0.8,
  reliefAfterS: 12,
  /**
   * THE WAR TAKES GROUND. (a) A main effort that took its objective GOES ON (`carryOn`): made up to its strength from
   * the free force and the lent reserve near it, it is sent on to the nearest enemy place beyond (AXES.exploitM, ahead
   * within 60 deg) where the known enemy is worth at most its own value / `carryRatio`, at most `carryMax` times;
   * else it ends and the sectors follow. (b) A main effort whose planner has held at the contact line for
   * `stuckS` (the enemy there outweighs it: both HQs massed on the same road) is first made up from the reserve
   * (`massRatio` x what stands at its contact line, mainMaxUnits at most); when that is not to be had it is RE-AIMED
   * (`redirect`) at the entry where its strength is `massRatio` x the known enemy, at most `redirectMax` times;
   * when there is none it stays where it is, facing his mass. Looked at every `stuckEveryS`.
   */
  /** Only main efforts and pincers make the ordinary fronts wait (sectorAxis.frontMayAttack); false: every axis task of the HQ does. */
  frontsWaitForMains: true,
  /** A reserve whose roll changes keeps the posts of the units that stay, and a committed one stays while the threat's place is within `reserveStayM` (moves every `reserveMoveS` at most, unless twice as far): defence.thinkReserves. */
  reserveKeepsPosts: true,
  reserveStayM: 220,
  reserveMoveS: 45,
  /** The corridor of an arm is measured to where its body has got to, not to the line its party plans (sectorAxis.bodyHead). */
  neckToBody: true,
  carryOn: true,
  carryRatio: 1.2,
  carryMax: 2,
  redirect: true,
  stuckS: 35,
  stuckEveryS: 25,
  redirectMax: 2,
  stuckR: 380,
  /** NOT HEAD ON: a main effort still assembling is re-aimed when a confirmed mass of at least `headOnUnits` known enemy units stands on its entry sector, from `headOnAfterS` after it was ordered. */
  headOn: true,
  headOnUnits: 12,
  headOnAfterS: 15,
  /**
   * WHAT FACES A MASS STAYS (`keepFacing`). While a confirmed mass of the enemy (headOnUnits known units) is worth
   * more than `keepRatio` x what we have round the sectors it stands on (ThreatRecord.own: without the reserves that
   * could come), the HQ opens no new operation and a main effort still assembling AWAY from those sectors is called
   * off: its squads are the free force and the reserve the ladder answers with. (Lab axis-river: the defender's HQ
   * massed 30 squads for an attack of its own while the scripted axis of 45 came over the river elsewhere.)
   */
  keepFacing: true,
  keepRatio: 1.3,
  /** … a mass covers at most this share of the side's sectors (3 at least); a wider record is his line (sectorAxis.isMass; 0: any width, as before). Not head on reads the same. */
  massMaxLineShare: 0.4,
  /** A main effort still assembling is made up only this long after it was ordered (later squads would keep it at its tail). */
  formTopUpS: 30,
  /**
   * The duel's trailer (directive `contract`, warFocus.ts) still strikes locally while it is not clearly the weaker:
   * with at least `contractRatio` x its enemy's population present and no threat that holds the axes, ONE operation
   * (no pincer) on a place within `contractReachM` of its own line.
   */
  // (OFF since the pace round: re-measured on line-equal-lines, 6 seeds, it took no place (0.00 / 0.00 against
  //  0.83 / 0.83 without it), 98 / 137 m deep against 266 / 269 m, at the same losses (16 / 14 against 12 / 17):
  //  the trailer's local attack keeps both sides fighting on the line and the leader's offensive never gets through.)
  contractCounter: false,
  contractRatio: 0.85,
  contractReachM: 700,
  /**
   * REOPEN THE ROUTE (sectorAxis.reopens; the supply layer's supplyState.feedThreats): where a line of communication
   * of ours is cut or under fire by an enemy the ladder has no threat record for, ONE party of the free force goes
   * there as an assault: `reopenRatio` x the enemy known at the hit (reopenMin..reopenMax units), from a tail
   * `reopenTailM` nearer home along the line. Outside the operations budget, as the relief is; it ends when the hit
   * is no more, or after AXES.blockedCancelS blocked (then that stretch rests PINCER.restS). A hit that only
   * interdicts and has fewer than `reopenUnits` of ours behind it is left to the convoys' detour.
   */
  reopen: true,
  reopenRatio: 1.3,
  reopenMin: 4,
  reopenMax: 16,
  reopenTailM: 260,
  reopenUnits: 6,
  reopenNearM: 260,
};

/**
 * BOLDNESS SCALES WITH SUPERIORITY. One figure, the side's population present against that of the enemy it attacks
 * (`total`; with several enemies: the strongest of them), read by everything that holds an assault back. It is 0 up
 * to `parity`, 1 from `full`, linear between (2 : 1 is 0.44). `flank`: a main effort whose own strength is
 * `flankRatio` x the enemy known on its stretch is at least `flankBold` bold while the side is not the weaker in total (a decided flank).
 * What it sets, each as [at parity, at full]:
 *   mainShare, mainMaxUnits, massWithinM   the size of the main effort and how far its force is fetched from
 *   extraOps, extraMains                    operations and main efforts above the table (hqOps.maxByForce, AXES.max)
 *   formMaxS                                the longest an arm assembles (drawnAxis)
 *   formShare                               x AXIS.formBodyShare: the share of the arm that must be gathered before it starts; the rest
 *                                           follows in echelons as it arrives (drawnAxis)
 *   cols                                    the widest block of a party, in columns (frontslots.partyBlock): a larger arm fights on a wider front
 *   goRatio                                 the local ratio at which a party goes in (frontslots.partyPush)
 *   lostShare                               the arm is given up when fewer than this share of its need are left (drawnAxis)
 *   targetMaxM, exploitM, carryMax          how deep the objective lies, and how often the effort carries on
 *   blockedCancelS                          how long a blocked arm is left before it is recalled
 *   quietAt                                 from this boldness the quiet blocks of the line keep no local reserve
 *   frontsGoAt                              from this boldness the ordinary fronts attack beside the operations
 * Off (`on` false) or at parity every reader has its old value.
 */
export const BOLD = {
  on: true,
  parity: 1.2,
  full: 3,
  flankRatio: 3,
  flankBold: 0.5,
  mainShare: [0.6, 0.9] as [number, number],
  mainMaxUnits: [36, 120] as [number, number],
  massWithinM: [2000, 4500] as [number, number],
  extraOps: [0, 2] as [number, number],
  extraMains: [0, 2] as [number, number],
  formMaxS: [90, 45] as [number, number],
  formShare: [1, 0.5] as [number, number],
  cols: [12, 24] as [number, number],
  goRatio: [1.1, 0.9] as [number, number],
  lostShare: [0.25, 0.1] as [number, number],
  targetMaxM: [1300, 3000] as [number, number],
  exploitM: [1000, 2500] as [number, number],
  carryMax: [2, 6] as [number, number],
  blockedCancelS: [60, 150] as [number, number],
  quietAt: 0.4,
  /**
   * From this boldness (2.5 : 1 is 0.72) THE WHOLE ARMY MOVES: the ordinary fronts attack beside the HQ's operations
   * instead of waiting in depth for them (sectorAxis.frontMayAttack; an envelopment still makes them wait until it
   * is sealed: envelopTable.ts). 9: never. Lab line-3to1-depth, 8 seeds: with the HQ's operations running and the
   * fronts waiting, West was 462 m deep at 180 s; with the HQ idle "for a threat" and its fronts attacking, 795 m.
   */
  frontsGoAt: 0.7,
};
export type BoldKey = 'mainShare' | 'mainMaxUnits' | 'massWithinM' | 'extraOps' | 'extraMains' | 'formMaxS' | 'formShare' | 'cols' | 'goRatio' | 'lostShare' | 'targetMaxM' | 'exploitM' | 'carryMax' | 'blockedCancelS';
/** Boldness 0..1 for the figure own / enemy. */
export function boldnessOf(total: number): number {
  if (!BOLD.on) return 0;
  return Math.max(0, Math.min(1, (total - BOLD.parity) / (BOLD.full - BOLD.parity)));
}
/** The value of `key` at boldness `b`. */
export const bold = (key: BoldKey, b: number): number => BOLD[key][0] + (BOLD[key][1] - BOLD[key][0]) * Math.max(0, Math.min(1, b));

/** How many operations the HQ may run with `units` fit units free or in its operations. */
export function opsAllowed(units: number): number {
  let n = 1;
  for (const [from, k] of HQ_OPS.maxByForce) if (units >= from) n = k;
  return n;
}

/** Units of mean value `unitV` for superiority over `enemyV`: null when even `cap` units fall short of massMinRatio. */
export function massFor(enemyV: number, unitV: number, cap: number, min: number): { units: number; ratio: number } | null {
  const want = Math.ceil((enemyV * HQ_OPS.massRatio) / Math.max(1, unitV));
  const units = Math.max(min, Math.min(cap, want));
  const ratio = enemyV > 0 ? (units * unitV) / enemyV : Infinity;
  return ratio >= HQ_OPS.massMinRatio ? { units, ratio } : null;
}

export const holdingUnits = (free: number): number => Math.max(HQ_OPS.holdingMin, Math.min(HQ_OPS.holdingMax, Math.round(free * HQ_OPS.holdingShare)));

/** What a probe saw opposite a sector, and when. */
export interface ProbeNote { at: number; enemy: number }
export interface OpsMarks { mainSector?: number; mainAt?: V2; probes?: Record<number, ProbeNote> }
