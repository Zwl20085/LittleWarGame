/**
 * 6.0 THE GRAND ENVELOPMENT (docs/V6_DESIGN.md 3.5; logic: envelop.ts). An operation class of its own, beside the
 * single axis and the pincer: with great superiority the HQ does not take the next village, it cuts off the body of
 * the enemy that stands opposite it. Two arms break through far apart, run round behind the enemy's stretch and meet
 * at a junction deep in his rear; standing parties hold the ring, the arms turn inward and reduce the pocket.
 *
 * Every size here is a SHARE or a RATIO (squads will be 12 men later: no unit numbers), except the few floors that
 * say "this is not an arm at all". No imports: the table is read from both sides of the sectorAxis / envelop cycle.
 */
export const ENVELOP = {
  on: true,
  /** Own population present against the strongest enemy's (hqOps.BOLD's figure): from here an envelopment is planned. Never at parity. */
  atTotal: 1.8,
  /** Each arm takes this share of the attack force; an arm is at least `armMinShare` of the side's fit attack force and `armMin` units. */
  armShare: 0.4,
  armMinShare: 0.2,
  armMin: 8,
  /** The entries: sectors `minApartM` .. `maxApartM` apart with at least `minBetween` sectors between them; each arm is worth `superiority` x the enemy known opposite its entry. */
  minApartM: 700,
  maxApartM: 6000,
  minBetween: 2,
  superiority: 1.5,
  /** What it must cut off: at least this share of the enemy value known opposite the whole line stands between the entries. */
  insideShare: 0.35,
  /** The breakthrough point of an arm: this far beyond its entry's stand line (m). */
  breakM: 260,
  /** The junction: `depthShare` of the distance between the entries behind the middle of the stretch, between depthMinM and depthMaxM; snapped to an enemy-held place within snapM that lies at least `snapDeep` of that depth behind the line (not a capital's ring), else the open ground there. */
  depthShare: 0.45,
  depthMinM: 450,
  depthMaxM: 2600,
  snapM: 450,
  snapDeep: 0.8,
  /**
   * THE RING IS AS WIDE AS THE ARMS CAN RUN: the slower arm's march over both legs (the contract's figure, no fighting)
   * is at most this (s); pairs whose straight-line estimate at the force's slowest pace is longer are not looked at.
   * Lab envelop-wide-25: with the entries at the two ends of 3 km of line (junction 1,300 m deep, 2,100 m a way) one
   * arm of foot was 120 m short of the junction after 480 s and the other still at its breakthrough.
   */
  marchMaxS: 330,
  /** The best `contractTop` candidate pairs are contracted (leg by leg: tail - breakthrough - junction, each leg within AXES.arriveMaxS). */
  contractTop: 3,
  /** Asked by the force plan (decision points only): as many of the rated pairs have their real ways looked for; the first that stands is taken. */
  contractTopRated: 8,
  /** Asked by the force plan: our line holds whom its holding attacks reach: this far beyond the range of his own weapon (FORCE.pinM, the depth of a holding attack). */
  pinReachM: 300,
  /** Labs only (scripts/lab/trace/wings.ts --pair): the two entries to use, the pair nearest to them, whatever its rating. Null: the rating chooses. */
  only: null as null | readonly [{ x: number; z: number }, { x: number; z: number }],
  /** Both arms start when both are assembled, at the latest after formMaxS. */
  formMaxS: 120,
  /** junction: both heads within closingM of it; sealed: the heads within linkM of each other, or of the junction. The head: the fifth of an arm nearest the junction. */
  closingM: 550,
  linkM: 300,
  /** An arm blocked this long (after the axis's own stall time) is given up. No new envelopment for restS after one failed. */
  armStallS: 150,
  restS: 180,
  /** THE RING. On sealing each arm leaves a standing party of `postShare` of its foot (at least postMin units, else none) at the middle of its run, facing the pocket; the second arm leaves `outerShare` more at the junction, facing outward against relief. The rest turn inward. */
  postShare: 0.2,
  postMin: 3,
  outerShare: 0.25,
  /** REDUCTION: the inner arms are aimed at the middle of what is trapped (again when it moved reaimM). Over when at most `doneShare` of the trapped (or `doneUnits`) are left inside; given up when the number has not fallen for `stallS`. No other time limit. */
  reaimM: 150,
  doneShare: 0.12,
  doneUnits: 2,
  stallS: 300,
  /** The threat ladder recalls an envelopment under way only for a threat worth this share of what the side can bring there (defenceTable.pressLevel; the ordinary operations: DEFENCE.pressMinShare). */
  recallMinShare: 0.5,
  /** … and that stands outside the ring grown by this (m): what is inside, at the junction or at a breakthrough point is what the arms are going for (envelop.envelopRecalled). */
  recallClearM: 300,
  /** The ordinary fronts wait (also the finish offensive) while an envelopment forms, breaks through and runs; from `sealed` they attack. */
  frontsWait: true,
};

export type EnvelopPhase = 'forming' | 'breakthrough' | 'run' | 'junction' | 'sealed' | 'reduction' | 'standDown';
