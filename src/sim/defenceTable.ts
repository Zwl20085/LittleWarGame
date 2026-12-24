import type { V2 } from './vec';

/**
 * 6.0 stage B, third round: THE DEFENDER'S LADDER (docs/V6_DESIGN.md section 3.1, "the defender's answer to an
 * axis"). Every number of defence.ts in one table (AI_DESIGN axiom 8), the switch, the plain data the ladder keeps on
 * the HQ (`HighCommand.defence`; travels in the snapshot) and the small read-only questions other planners ask. No
 * imports beyond types, so that any planner can ask without an import cycle.
 */
export const DEFENCE_AB = {
  /** Off = second round: desired strength, block reserves, fall-back with bend. Detection still runs (it only reports). */
  on: true,
};

export const DEFENCE = {
  // ---- 1. detect (from the KNOWN enemy only: world.knows)
  /** A sector's lane is read this far ahead of its cut line and this far behind it (m). */
  lookM: 900,
  lookBackM: 600,
  /** A concentration: known enemy in a lane worth at least this many rifle squads … */
  massMinSquads: 5,
  /** … and this x the median of the line's lanes (a line that is evenly faced has no concentration), or … */
  massRatio: 2,
  /** … this x what we have round that sector (strength.unitValue both sides), or … */
  overRatio: 2,
  /** … closing at this speed (m/s) with at least closeShare of the mass. */
  closeMps: 0.8,
  closeShare: 0.6,
  /** A lane stays part of a threat while it holds this share of what made it one. */
  keepShare: 0.5,
  /** Suspected -> confirmed after this long (s); a confirmed threat that is no longer seen is kept this long. */
  sustainS: 16,
  clearS: 45,
  /** A new concentration within this of a known threat's middle is that threat (m). */
  matchM: 450,
  /** Levels: 2 (serious) in contact or at this ratio (known enemy in its lanes : ours round them); 3 (beyond holding) in contact at tradeRatio against all we can bring. Down only after levelDownS. */
  seriousRatio: 1.5,
  tradeRatio: 3,
  levelDownS: 30,
  /** In contact: the enemy's lead within this of our stand line (m). */
  contactM: 260,

  // ---- 2a. thicken
  /** Squads above its screen a threatened sector gets on its line: lane strength x this in squads, at most thickenMax; its neighbour on each side gets thickenNeighbour. */
  thickenRatio: 0.35,
  thickenMax: 2,
  thickenNeighbour: 1,
  /** Screens, thickening and reserves together may take this share of the squads while a threat is confirmed (SECTORS.defenceShareMax otherwise). */
  threatShareMax: 0.8,

  // ---- 2b. the operational reserve (one per front that holds sectors)
  /** Share of the front's free force (sectors.attackForce), at least opMin when the front has opMinFree free units, at most opMax. */
  opShare: 0.25,
  /** Sized by the threat (opByThreat): opShareStanding with no confirmed threat on or near the front, opShare with one, opShareSerious from level commitLevel on. Off: opShare always. */
  opByThreat: false,
  opShareStanding: 0.12,
  opShareSerious: 0.35,
  opMin: 3,
  opMinFree: 8,
  opMax: 12,
  /** Members change only when the number is off by this many. */
  opSlack: 2,
  /** Where it waits: this far behind the middle of the front's sectors, on a road within roadSnapM (m); units this far apart. */
  opBackM: 320,
  roadSnapM: 160,
  opGapM: 26,
  /** It is committed to a threat of at least this level whose middle is within commitReachM; it stands commitBackM behind the threatened sector (the deepest of a pocket); it stays at least commitMinS. */
  commitLevel: 2,
  commitReachM: 1600,
  commitBackM: 90,
  commitMinS: 60,
  /** Its place is laid again only when it moves by this (m). */
  opKeepM: 90,

  // ---- 2c. shoulders
  /** A pocket: sectors of a threat that fell back within pocketMemoryS, or with the enemy's lead this far behind their cut line (m). */
  pocketLeadM: 120,
  pocketMemoryS: 240,
  /** A shoulder goes back at most this from where it stood when the pocket opened (m), whatever the centre does … */
  shoulderBackM: 60,
  /** … and falls back of its own only when outmatched at this ratio (SECTORS.outmatchRatio for the others). */
  shoulderOutmatchRatio: 4.5,
  /** Its end toward the pocket is bent back by up to this (m): the refused flank. */
  refuseM: 180,

  // ---- 2d. counter-attack into the base of the pocket
  /** When the pocket is this deep (m), or the known enemy in it is worth less than counterWeakRatio x the reserve, or its lead has not come counterStallM nearer in counterStallS. */
  counterDepthM: 220,
  counterWeakRatio: 0.8,
  counterStallM: 40,
  counterStallS: 40,
  /** Not with fewer units than this, nor with less than counterMinRatio x the known enemy in the pocket. */
  counterMinUnits: 3,
  counterMinRatio: 0.4,
  /** The axis starts this far behind the shoulder it sets out from (m). */
  counterTailBackM: 70,
  /** It is not recalled before counterMinS; recalled after counterBlockedS blocked; none again for counterRestS. */
  counterMinS: 60,
  counterBlockedS: 45,
  counterRestS: 90,

  // ---- 2e. trade space
  /** A level-3 threat that has stood tradeS: the front goes back one line, the best of tradeStepsM (own bays, a river in front, an own place just behind), at most every tradeEveryS; it holds there tradeHoldS. */
  tradeS: 16,
  tradeStepsM: [250, 350, 450] as readonly number[],
  tradeEveryS: 150,
  tradeHoldS: 150,
  /** Scores of a line: per own finished bay on it, for water just ahead, for an own place 0 … placeBehindM behind it, against a place left in front. */
  wBay: 1,
  wRiver: 6,
  wPlace: 5,
  wPlaceLost: 4,
  placeBehindM: 220,
  /** A bridge within this of a threatened sector of a threat of at least demolitionLevel is prepared for demolition (demolition.ts keeps its own guards and decides the firing). */
  demolitionM: 380,
  demolitionLevel: 2,

  // ---- 2f. the HQ's own axes (sectorAxis.ts)
  /** At this level no new axis is opened and none is reinforced; at axisReduceLevel a forming axis is recalled and of two the younger; at axisRecallLevel all are. An axis younger than axisMinLifeS is left (except at axisRecallLevel). */
  axisHoldLevel: 1,
  axisReduceLevel: 2,
  /** At this level the fronts' own planner does not attack either (sectorAxis.frontMayAttack); 0: never held for a threat. */
  frontsHoldLevel: 2,
  /** These levels are read off the threats that have penetrated or outweigh ours there by this (defenceTable.pressLevel). */
  outweighRatio: 1.2,
  /** … a pocket presses when it is this many sectors wide or this deep (m): a one-sector dent of a fall-back step does not call the HQ's operations off. */
  pressPocketSectors: 2,
  pressPocketDepthM: 220,
  /**
   * … and no wider than this share of the side's sectors (0: any width). A "pocket" that is most of the line is no
   * dent: the line as a whole stands a step back, and whether that stops our own attacks is a matter of weight
   * (outweighRatio). The whole war of 2026-12-24 (4 sides, seed 7, scripts/lab/trace): from 200 s on every side
   * carried ONE threat record of 380 - 500 units (every enemy opposite it) with a "pocket" of 11 - 19 of its 19 - 25
   * sectors, at level 2 for the whole trace: no HQ opened an operation in minutes 4 - 14 (axisIdle:threat 20 - 30
   * times per 40 s) and every front waited.
   */
  pressPocketMaxShare: 0.4,
  /**
   * … and only when the enemy INSIDE it (beyond the shoulders' line: ThreatRecord.inPocket) is worth this share of
   * what we can bring there (0: any). The same war: the one record of the whole opposing army (400 - 550 units)
   * also carried dents of 1 - 9 sectors that came and went every 40 s; each of them stopped every operation of the
   * side and recalled the two pincers that were opened in 10 minutes within 65 s, while still forming. The dent
   * itself is the reserve's and the counter-stroke's business; the HQ gives up its own attack for it only when
   * what stands in it is a real part of the enemy's army.
   */
  pressInShare: 0.08,
  /**
   * … and, dent or weight, only a threat worth this share of the side's WHOLE army (DefenceBoard.army; 0: any).
   * `ownAll` is what stands round the threat's lanes: in the same war 11 squads opposite a stretch held by 3
   * (strength 843 against 240) "outweighed" a side of 300 units and stopped its operations for minutes.
   */
  pressArmyShare: 0.1,
  /** The fronts' planner is held by pressLevel, as the HQ's axes are (false: by the highest level of any confirmed threat, as before: a line that merely stands in contact opposite held every front). */
  frontsHoldByPress: true,
  /**
   * … and only when the threat is worth this share of what we can bring there (0: any pocket presses).
   * Lab line-3to1-depth: West, 6 to 8 times as strong as the 26 squads left opposite it (strength 2,600 against
   * 20,600), read their standing ground as a pocket 5 sectors wide once its own line had gone forward round them;
   * its HQ sat idle for "threat" 37 times in 300 s and recalled its pincer for it. Measured at 0.35 (8 seeds):
   * the HQ then kept its operations going and its fronts waited for them, and the side did WORSE (2 : 1: lost 6.1
   * against 3.1, deepest 631 m against 896; 3 : 1: 462 m deep at 180 s against 795; parity: no difference). So it
   * is 0 for the HQ's ordinary operations; a grand envelopment under way has its own rule (envelop.envelopRecalled).
   */
  pressMinShare: 0,
  /** ... the finish offensive too, unless the side's army is this many times the finish target's known army. */
  finishHoldRatio: 1.5,
  axisRecallLevel: 3,
  axisMinLifeS: 45,

  // ---- supply (supplyLines.ts): a penetration this near the feed route of the stretch it broke into is serious at once (m)
  feedNearM: 320,

  // ---- the pincer: two threats seen as one
  /** Two confirmed threats on one line, each a penetration at least pincerArmDepthM deep, whose middles are pincerMinApartM … pincerMaxApartM apart, are a pincer. */
  pincerArmDepthM: 120,
  /** … or, by CONVERGING DIRECTION: each at least convergeDepthShare of that deep, their heads (tracked every headStepM of advance) going toward each other by at least convergeCos. */
  convergeDepthShare: 0.5,
  convergeCos: 0.35,
  headStepM: 40,
  pincerMinApartM: 400,
  pincerMaxApartM: 2000,
  /** … and up to this far apart when their heads CONVERGE (a grand envelopment: envelop.ts; two deep penetrations that far apart which do not turn toward each other are two attacks, not one ring). */
  pincerWideApartM: 6000,
  /** The counter-attack goes in from both shoulders at once (the counter-pincer) with at least this many units a side. */
  counterBothSides: true,
  counterSideMinUnits: 3,
  /** The salient between the arms goes back before the neck closes: when the gap between the arms' leads is under neckMinM, or closes sooner than the way out takes x withdrawSafety, or the salient's feed route is within feedCutM of a lead. */
  neckMinM: 380,
  withdrawSafety: 1.4,
  footMps: 1.6,
  feedCutM: 260,
} as const;

export interface ThreatRecord {
  readonly id: number;
  /** Sector ids of its lanes, the one with the most enemy, and the nearest place (for the report). */
  sectors: number[];
  centre: number;
  place: string | null;
  /** Middle of the known enemy mass, its value (strength.unitValue) and how many units. */
  pos: V2;
  strength: number;
  units: number;
  /** Ours round those sectors, and with the reserves that can come. */
  own: number;
  ownAll: number;
  /** Heading of the mass toward our line (rad) and its speed toward it (m/s; < 0: going away). */
  dir: number;
  closing: number;
  /** The way its head is going (rad; undefined until it has advanced headStepM) and where it was measured from. */
  headDir?: number;
  headFrom?: V2;
  /** 0 … 1: how long it has been seen and how much of it. */
  confidence: number;
  since: number;
  /** 0: suspected. */
  confirmedAt: number;
  seenAt: number;
  /** 0 suspected, 1 massing, 2 serious / in contact, 3 beyond holding. */
  level: 0 | 1 | 2 | 3;
  levelAt: number;
  contact: boolean;
  /** The penetration: the sectors that gave way, the two that hold its sides (sector id or -1), how deep the enemy's lead is behind the shoulders' line (m). */
  pocket: number[];
  shoulders: [number, number];
  depthM: number;
  /** Known enemy value in the pocket. */
  inPocket: number;
  /** The enemy's lead (m along the centre sector's facing; smaller = deeper) and when it last came nearer. */
  lead: number;
  leadAt: number;
  /** Where that lead is, and how far from the feed route of the stretch it threatens (m; supplyLines.ts). */
  leadPos: V2 | null;
  feedM: number;
}

export interface OpReserve {
  /** hqOps: the units that answer a threat and strike (the old size); the rest stands with them and is lent to the HQ's operations. Absent: all of them. */
  core?: number[];
  frontId: number;
  taskId: number;
  units: number[];
  /** held: waiting behind the line; committed: behind a threatened sector; counter: on a counter-attack axis. */
  state: 'held' | 'committed' | 'counter';
  threatId: number;
  since: number;
  anchor: V2 | null;
  posts: Record<number, V2>;
  counterTask: number;
  counterTask2: number;
  counterRestUntil: number;
  /** When its first unit fired after it was committed (lab: time until the reserve engages); 0: not yet. */
  engagedAt: number;
  /** hqOps.reserveKeepsPosts: when its place was last moved. */
  movedAt?: number;
  committedAt: number;
}

export interface DefenceBoard {
  seq: number;
  threats: ThreatRecord[];
  /** Sector id -> what was read in its lane last time. */
  lanes: Record<number, { enemy: number; n: number; cp: number; lead: number; at: number; closing: number }>;
  reserves: OpReserve[];
  /** The worth of the whole army of the side (strength.unitValue of its units, read with the threats): what a threat is weighed against in pressLevel. */
  army?: number;
  /** Two threats recognised as one pincer: their ids, the sectors of the salient between them, the gap between their leads (m) and how fast it closes (m/s). */
  pincer: { a: number; b: number; salient: number[]; between?: number[]; since: number; gapM: number; closing: number; at: number; withdrawn: boolean } | null;
  /** Bridges on the salient's way out: not to be blown while the salient stands. */
  noBlow: V2[];
  tradeAt: number;
  /** Lab / report counters. */
  trades: number;
  counters: number;
  counterPincers: number;
  countersDone: number;
  pincersSeen: number;
  withdrawals: number;
  firstThreatAt: number;
}

export const createDefenceBoard = (): DefenceBoard => ({ seq: 1, threats: [], lanes: {}, reserves: [], pincer: null, noBlow: [], tradeAt: -1e9, trades: 0, counters: 0, counterPincers: 0, countersDone: 0, pincersSeen: 0, withdrawals: 0, firstThreatAt: 0 });

interface HasDefence { readonly command: { defence?: DefenceBoard; sectors?: { list: readonly { id: number; standMid: V2 }[] } } }

/** The confirmed threats `f` knows of (the auto-HQ, the HUD and the lab read these). */
export const threatsOf = (f: HasDefence): readonly ThreatRecord[] => (f.command.defence?.threats ?? []).filter((t) => t.confirmedAt > 0);

/** The highest level among them (0: none). */
export const threatLevel = (f: HasDefence): number => threatsOf(f).reduce((m, t) => Math.max(m, t.level), 0);
/**
 * The level that stops this side's own attacks (the HQ's axes, its fronts' planner, the merging of fronts): of the
 * threats that have penetrated (a pocket) or outweigh what we can bring there by DEFENCE.outweighRatio. An enemy LINE
 * that merely stands in contact opposite ours is level 2 for the sectors (they thicken, the reserve stands behind),
 * but it is no reason to give up the initiative: on two equal lines both sides read level 2 for the whole game and
 * neither HQ opened an operation (command lab line-equal-lines: 5 % of the armed units attacking, 55 % idle).
 */
export function pressLevel(f: HasDefence): number {
  const n = f.command.sectors?.list.length ?? 0;
  const widest = DEFENCE.pressPocketMaxShare > 0 && n > 0 ? Math.max(DEFENCE.pressPocketSectors, n * DEFENCE.pressPocketMaxShare) : Infinity;
  const dent = (t: ThreatRecord): boolean => t.pocket.length > 0 && t.pocket.length <= widest && (t.pocket.length >= DEFENCE.pressPocketSectors || t.depthM >= DEFENCE.pressPocketDepthM)
    && t.strength >= Math.max(1, t.ownAll) * DEFENCE.pressMinShare && t.inPocket >= Math.max(1, t.ownAll) * DEFENCE.pressInShare;
  const floor = (f.command.defence?.army ?? 0) * DEFENCE.pressArmyShare;
  return threatsOf(f).reduce((m, t) => (t.strength >= floor && (dent(t) || t.strength >= Math.max(1, t.ownAll) * DEFENCE.outweighRatio) ? Math.max(m, t.level) : m), 0);
}
/** Is an operational reserve of the side out answering a threat (committed behind it, or on a counter-stroke)? theatre.mergeable: no front is merged then, whatever pressLevel reads. */
export const ladderAnswers = (f: HasDefence): boolean => !!f.command.defence?.reserves.some((r) => r.units.length > 0 && (r.state === 'committed' || r.state === 'counter'));
/** The level that holds the fronts' own planner (sectorAxis.frontMayAttack). */
export const frontsHoldLevel = (f: HasDefence): number => (DEFENCE.frontsHoldByPress ? pressLevel(f) : threatLevel(f));

/** Is task `id` one of the ladder's own counter-attack axes (sectorAxis.ts leaves those alone)? */
export const isCounterAxis = (f: HasDefence, id: number): boolean => !!f.command.defence?.reserves.some((r) => r.counterTask === id || r.counterTask2 === id);

/** Units of the operational reserves (lab, HUD). */
export const opReserveIds = (f: HasDefence): number[] => (f.command.defence?.reserves ?? []).flatMap((r) => r.units);

/** demolition.ts: does a threat ask for the bridge at `pos` to be prepared? Read-only. */
export function threatAsksDemolition(f: HasDefence, pos: V2): boolean {
  if (!DEFENCE_AB.on) return false;
  const list = f.command.sectors?.list;
  if (!list) return false;
  // (not the bridge the salient of a pincer goes out over)
  if (f.command.defence?.noBlow.some((p) => Math.hypot(p.x - pos.x, p.z - pos.z) <= 60)) return false;
  for (const t of threatsOf(f)) {
    if (t.level < DEFENCE.demolitionLevel) continue;
    for (const id of t.sectors) {
      const s = list.find((x) => x.id === id);
      if (s && Math.hypot(s.standMid.x - pos.x, s.standMid.z - pos.z) <= DEFENCE.demolitionM) return true;
    }
  }
  return false;
}
