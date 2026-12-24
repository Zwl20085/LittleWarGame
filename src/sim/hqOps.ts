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
  restToReserve: true,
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
  /** A main effort still assembling is made up only this long after it was ordered (later squads would keep it at its tail). */
  formTopUpS: 30,
  /**
   * The duel's trailer (directive `contract`, warFocus.ts) still strikes locally while it is not clearly the weaker:
   * with at least `contractRatio` x its enemy's population present and no threat that holds the axes, ONE operation
   * (no pincer) on a place within `contractReachM` of its own line.
   */
  contractCounter: true,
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
