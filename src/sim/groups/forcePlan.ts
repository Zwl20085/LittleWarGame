import { BODY_UNITS } from '../commandTable';
import { strikeBy, type Entered, type EnteredSight, type Miss } from './enteredGround';
import { holdersOf } from './raceInput';
import { answerRaces } from './stretchRace';
import { dealGuns, type FireRow } from './gunsDeal';
import { batteriesFor } from './prepPlan';
import { chooseGoal, dearest, goalOver, legNow, legPrice, type CampaignGoal, type GoalOffer } from './campaignGoal';
import { dist, type V2 } from '../vec';
import type { Area, BattleGroup, GroupTask, GroupTaskKind, Level } from './contracts';
import { batteryKind } from './contracts';
import { dealSectors, LANE_M, newOwnMemory, offLine, type Holder, type LinePiece, type OwnMemory, type OwnSector } from './ownSectors';
import { shared, type StretchBook, type StretchEvent } from './stretches';

/**
 * 6.0 THE FORCE PLAN OF THE HQ (docs/ARCHITECTURE_6.md 3.2, 5). ONE computation per side: every battle group gets its
 * task from one table. Nothing here takes single units, nothing ranks holding, reserve and attack against each other
 * by a number, and nothing waits for a time to pass.
 *
 *   in    the groups (battleGroups.ts), the STRETCHES of the line (lasting objects, stretches.ts) each with a FLOOR
 *         and a HOLD, the OPTIONS for an operation (places: an entry, a way, an objective; for an envelopment two
 *         and the ring), the side's superiority, and what the last plan decided (PlanMemory, on the faction)
 *   out   group -> GroupTask, complete; the RISK taken per stretch; why each group has its task
 *
 * NEED IS A RISK BUDGET, NOT A WISH. Per stretch: `floor`, a screen that sees and delays, and `hold`, what stops what
 * the enemy can really bring there before the reserve arrives. Force is found in this order:
 *     1 the floors   2 the main effort, if its ratio can be made with what is left   3 `hold` on the threatened
 *     stretches   4 the reserve   5 the second echelon   6 `hold` on the quiet stretches   7 what is left over
 * So a side at parity can always attack somewhere by taking risk elsewhere; the risk (hold not covered) is written
 * down per stretch and in the reason of the groups that stand there.
 *
 * THE RULES
 *  - A group under a task of the player keeps it and is not force of the plan. A spent group refits where it is (one of them at the command
 *    post, which it mans), a cut one breaks out: by the group's own state.
 *  - THE OPERATION goes on until a reason in ITSELF ends it: objective reached, every group of an arm blocked,
 *    spent or cut, or outweighed on its own axis; an option that drops off the list ends nothing. A threat elsewhere does not end it (drill: 5.5 of 6.5 axis tasks
 *    were recalled by the home alarm and the defence ladder while forming). Its entry and objective are PLACES; the
 *    stretch at the entry is looked up each time, so a new cut of the line does not touch it.
 *  - The main effort is `ratio` x what the defender can bring to the entry in time, not begun below `minRatio`
 *    (drill: 2 : 1 breaks a commanded defender with a reserve, 1 : 1 does not, not even under the player's arrow);
 *    over a river more (`riverMul`). Against known armour no infantry group without anti-tank weapons goes first.
 *    A pincer (pincer.ts) is begun only when BOTH its arms have their superiority.
 *  - An option whose first echelon could not is begun again only when the defender can bring clearly less.
 *  - A group keeps its task while the need is there and not over-filled by a whole group. The others go by cost: the
 *    way, and a price for leaving a fight or an operation under way. A main effort and a threatened stretch that
 *    are short take from the reserve, then the second echelon, then quiet stretches down to their floor; never from
 *    a first echelon.
 *  - THE LINE IS SHARED OUT AS SECTORS (ownSectors.ts): each group owns the ground it stands on, and ground nobody
 *    stands on is screened by its neighbours.
 *  - The quiet stretches beside the entry that are held in full make HOLDING ATTACKS (`pin`): they pin.
 *  - PLACES NOBODY HOLDS are taken by one group each, many at once, with what is left after the line's threats.
 *  - A SIEGE is a single effort whose option has a ring: `block` tasks round the objective while the storm goes in
 *    in echelons. On a BREAK-IN the reserve attacks into it when it outweighs it; else it relieves a cut group.
 *  - `go` is a flag of the task, not a new task: the revision does not count up. Without guns it is undefined (a
 *    ready group starts at once: drill, 75 s from order to start for a force already formed); with guns behind it
 *    it is false until the preparation is over, or the guns fire nothing for it. The second echelon goes when a
 *    group of the first is through; its way leads through the first's objective.
 *
 * An ENVELOPMENT is the same table: two main efforts; when a group of each arm is `done` it is sealed, the ring is
 * held by `block` tasks and a `reduce` attack goes into the pocket, while the adapter offers the option.
 *
 * Pure: no World, no Front. The adapter is forcePlanInput.ts.
 */
export const FORCE = {
  /** The main effort against what the defender can bring to its entry in time; not begun below `minRatio`. */
  ratio: 2.0,
  minRatio: 1.6,
  /** Over a river the first echelon is this much stronger. */
  riverMul: 1.25,
  /** The second echelon, of the first. */
  echelonShare: 0.5,
  /** The reserve: this share of the plannable force (none below 4 groups). */
  reserveShare: 0.15,
  /** … and none is kept, nor a group stood at the command post in peace, by an army of fewer fit groups than this. */
  reserveFrom: 4,
  /** An option that failed is begun again only when the defender can bring at most this share of what he could then. */
  againShare: 0.75,
  /** The marching pace of foot (m/s, measured in whole wars): it turns the prices below, given in metres of way, into time, and is the pace where the input gives no arrival time. */
  footMps: 4,
  /** The price of taking a group out of a fight, and out of an operation under way (m of way). */
  engagedCostM: 800,
  opCostM: 1200,
  /** A need is short / over-filled only beyond this share of a mean group (groups are whole). */
  slack: 0.5,
  /** An area is the same area while its ends moved less than this (m): the task's revision does not count up. */
  sameAreaM: 60,
  /** Places no farther apart than this are one run for one `take` task, up to `takeRunMax` places (a squad each). */
  takeLinkM: 600,
  takeRunMax: 6,
  sameShare: 0.6,
  /** Armour on a hold costs this much more, on an attack this much less (m of way). */
  armourHoldM: 1500,
  armourAttackM: 1000,
  /** An operation ends when the defender can bring more than this x what an arm is worth. */
  loseRatio: 1.0,
  /** The share of the batteries that fire for the main effort before a line that is not broken into gets one (x the template's main_share). */
  gunMass: 0.6,
  /** Each battery of that mass, up to so many, lowers the `minRatio` of the main effort by this share of it. */
  gunsEase: 0.1,
  gunsEaseMost: 3,
  /** A pincer's held arm is sent again only when the scale on its ground is this many times better than when it was last held. */
  armStep: 1.15,
  /** A group that refits is fit again from this strength on (BattleGroup.strength). */
  refitTo: 0.7,
  /** … on ground this deep (m). */
  refitDepthM: 200,
  /** Depth of the ground an attack takes (m). */
  attackDepthM: 250,
  /** How far beside its way an effort meets what stands there, and so how far beside it its groups go in (m, either side; see corridorOf). */
  corridorM: 400,
  /** The one judgement: the enemy an effort pins at its entry counts this much against the hold it leaves uncovered, and attacking at all is worth this share of a mean group (a side where everybody holds loses). */
  pinValue: 1.0,
  initiative: 1.0,
  /** A hold task's fallback ground lies this far behind its stretch (m): the second line, which joins up. */
  fallbackM: 400,
  /** The reserve's post lies this far behind the stretch it stands behind (m): behind the line, not at the capital (a line 300 - 500 m before it had its posts there). */
  reserveM: 250,
  /** Who stands within this of its post is there (m). */
  reservePostM: 300,
  /** What a smaller blow is worth in metres of way, the whole of the price it takes away (OpOption.forward). */
  postM: 500,
  /** A holding attack goes this far before its stretch (m). */
  pinM: 300,
  /** THE LINE GOES FORWARD beside the main effort: how far before it a place of his is gone for (m), from how far off who the line does not need joins in (m of way; for a blow at a body only with PlanStyle `press`), and at what superiority a body is struck. */
  pressM: 1800,
  pressReachM: 2500,
  sallyRatio: 1.2,
  /** Two stretches are neighbours when their ends are this near (m). */
  besideM: 200,
  /** Replacements (BattleGroup.refill): the first echelon, what follows it or faces a threat, a guard. The others 1. */
  refillMain: 3,
  refillHot: 2,
  refillGuard: 0.5,
};

/** A stretch of the line. `floor` and `hold` are worth (strength.unitValue), as is `enemy`: what he can bring to it in time. */
export interface Stretch { id: number; area: Area; facing: number; floor: number; hold: number; enemy: number; threat: Level; /** ATTACKED: fire is exchanged there and the enemy is the stronger (default: threat >= 2). Only this raises the stretch above its floor before an operation. */ attacked?: boolean; /** THREATENED: a body is on its way. It moves the reserve closer and nothing else. */ threatened?: boolean; /** Beside a break-in: it is held in full and gives nothing away. */ shoulder?: boolean }

/** An operation worth starting. Places, never stretch ids. `envelop`: two entries, the ring, the pocket. */
export interface OpOption {
  id: number;
  kind: 'single' | 'envelop';
  /** Where it goes in, the way from the start line to the objective, what the defender can bring to the entry. */
  /** THE ENEMY'S GROUND before the entry (beyond our line): what the first echelon takes first. Absent: nothing known stands before the objective, the effort goes for the objective itself. */
  ground?: V2;
  /** What is KNOWN on the axis now (the ledger within the entry radius of the line from entry to ground). The price `enemy` at the choice is never less (it adds what is in reach and what he raises meanwhile); go, feed and give up read this alone. */
  axisEnemy?: number;
  /** The same for the second arm of an envelopment. */
  axisEnemy2?: number;
  entry: V2;
  axis: V2[];
  enemy: number;
  /** Known armour at the entry; the way crosses a river. */
  armour?: boolean;
  river?: boolean;
  entry2?: V2;
  axis2?: V2[];
  enemy2?: number;
  ring?: Area[];
  /** Sealed: where the clearing force goes now, a known body in the pocket (none: the pocket's middle). */
  clearAt?: V2;
  /** A pincer: the stretches of ours the body stands before. Who stands on them holds him in front. */
  pins?: number[];
  pocket?: V2;
  /** THE OBJECT of a pincer: the worth of the body between its arms that cannot be out before they meet (pincer.ts). */
  object?: number;
  /** A SMALLER BLOW at a body that stands forward before our line: it ends with the ground it goes for; turned to when nothing else can be paid. */
  forward?: boolean;
  /** It goes in from an ally's line (pacts): no stretch of ours is its entry. */
  abroad?: boolean;
  /** The higher the better. */
  worth: number;
}

/** Plain data: it is on the faction and travels in the save. */
export interface PlanMemory {
  seq: number;
  /** Task key -> its number, revision, area and kind: a task that stays the same keeps its number. */
  tasks: Record<string, { id: number; revision: number; a: V2; b: V2; sig: string }>;
  /** Group -> the key of the task it was given. */
  given: Record<number, string>;
  /** THE STRETCHES OUR LINE STANDS ON: those that lie in a group's sector. (The key of a group names one stretch, the first of its row; its sector runs over others.) */
  held?: number[];
  /** Assaults that have gone. */
  went: Record<string, boolean>;
  /** THE COMMITMENT: the option as it was begun (its geometry never changes), and from the first plan that carried it the first echelon's ground and groups. */
  op: { option: OpOption; phase: 'assault' | 'sealed'; since: number; /** Ordered by the player as a general attack: everything above the floors goes, no reserve is kept. */ general?: boolean; /** Who was stopped as the weaker: the scale before him then (or when he was last sent on), where he stood, how often he was sent on. */ stops?: Record<number, { own: number; foe: number; at: V2; since: number; freedAt?: number; n: number }>; areas?: Area[]; facings?: number[]; first?: number[][]; /** Decision (b) was taken; the groups whose blocked / spent report was judged (c). */ judgedReady?: boolean; /** The leg of the goal it serves (Leg.id). */ leg?: number; /** Decision (c): the second echelon has fed the first, so the fed row exists. */ fed?: boolean; /** How often the first echelon was committed again TOGETHER after its groups were stopped one after the other (a new revision, one go). */ again?: number; /** When a pincer's arms went (the look of its plate: massing before, closing after). */ ringAt?: number; /** What was known on the axis when the go was last judged: it is judged again when that reading changes. */ readAt?: number; /** When: a report counts after it only from a state the group took since (an event, the group's own `stateAt`). */ againAt?: number; /** What the first echelon was worth when it was committed. */ force?: number; /** The entry is taken: the effort goes on to the objective. */ through?: boolean; readyN?: number; /** Who of it has reported ready at its start line since it was told to. */ stood?: number[]; reported?: number[] } | null;
  /** What was decided about the ground he entered, whenever it changed (newest last, 16 kept): who stood there, and what of ours could be there. */
  /** `enemy`, `ours`: at the moment that decides it. Struck: who stands there, and who goes. Not struck: his and ours who are there when it fails, `failsIn` seconds on. */
  counterLog?: { at: number; stretch: number; enemy: number; ours: number; /** Not struck: when it fails (s from then), and who could be sent in all. */ failsIn?: number; pool?: number; /** Of his on the way to it, and ours who hold there and beside it. */ comes?: number; held?: number; struck: boolean; why: string }[];
  /** How the last operations ended, newest last: 'reached' | 'taken' | 'sealed' | 'stopped' | 'outweighed' | 'recalled' | 'line' (broken off for the line after a place of ours was lost) | 'ring broken off' (a sealed ring given up: the enemy at our capital) | 'objective gone' | 'directive' | 'pocket empty'. */
  ended?: { id: number; kind: string; reason: string; at: number; age: number; /** The scale at the end: our worth on the axis, what is known there, and each first-echelon group's state. */ detail?: string }[];
  /** Places a group has taken and reported: its group is free even while the place's flag is not yet ours. */
  taken?: Record<string, boolean>;
  /** An option whose first echelon could not: what the defender could bring to it then. */
  failed: Record<number, number>;
  /** What each group was given at the last look (need key, part key, plan task number): a state counts for a need only when the group's CURRENT task is that one. */
  on?: Record<number, { key: string; part: string; id: number; i?: number; k?: number; rev?: number }>;
  /** WHY TASKS CHANGE, for the trace: units x looks under the plan, and units given a changed task, by cause (`need`: another row; `part`: another part of the row's ground; `revision`: the same task, its area or kind changed) and by the rows it went from and to. */
  churn?: { unitLooks: number; by: Record<string, number> };
  /** THE GROUND HE HAS ENTERED (enteredGround.ts), each under the number of the stretch he came in at: open until it is ours again or the line is drawn back behind it. */
  entered?: Record<number, Entered>;
  /** THE SALLIES UNDER WAY, by the stretch they left from: who, from where, to which ground. */
  sallies?: Record<number, { by: number[]; from: V2; to: V2; at: number; place?: number; /** Who holds beside the stretches they left empty and watches them: he stays while they are gone. */ watch?: number[]; /** Who of them was in hand: he counts there, nobody of the main effort takes his place. */ hand?: number[] }>;
  /** A sally that was stopped: ours and his then. Not again at that stretch before the scale has moved. */
  repelled?: Record<number, { own: number; foe: number; /** The place that was not reached, with nobody known before it. */ place?: number }>;
  /** The last look left no operation under way: none could be had. */
  still?: boolean;
  /** Limited attacks that took their ground: where it was. It is not the objective of another one while the enemy's ground before that entry is the same. */
  takenAt?: Record<number, V2 & { forward?: boolean }>;
  /** The cut groups that have begun to break out: from where, and toward where: the line, the junction of that pincer (`op`), or who relieves it. */
  outward?: Record<number, { from: V2; to: V2; op?: number; relief?: true }>;
  /** Raids and escorts (raidInput.ts), and the line a contracted side holds (contractLine.ts): their own memories. */
  raids?: import('./raidInput').RaidMemory;
  /** While an effort is under way: the fast groups no row has need of (raidInput.howMany). */
  over?: number[];
  /** The army wants for men: no effort can be paid, or the one under way is short of its first echelon (raiders.manRaiders). */
  short?: boolean;
  /** Rear guard by turns and relief in place (handOver.ts), between the table and the register. */
  back?: import('./handOver').BackMemory;
  line?: import('./contractLine').HeldLine;
  /** RUNS OF PLACES to occupy: neighbouring unowned places nobody is known to defend are one `take` row (its group goes in detachments, a squad a place). A run lives until its last place is ours. */
  takeRuns?: { seq: number; runs: Record<number, number[]>; /** Places judged defended: from the look a body is known at them until nobody is known there (an event, not a count that trembles). */ defended?: Record<number, true>; /** Places whose group reports itself stopped (place -> group): until that group goes on, or the place is no longer offered. */ stuck?: Record<number, number> };
  /** Places of ours lost behind or beside the effort, and the one judgement each got (for the trace). */
  lostLog?: { at: number; place: number; op: number; answer: string }[];
  /** Groups refitting: from `spent` until their strength is back (not until they stand somewhere). */
  refit?: Record<number, true>;
  /** Where each of them refits (named once: planForce). */
  refitAt?: Record<number, V2>;
  /** Stretches whose group fell back: the line it holds now (the stretch is no longer held in its old place). */
  fell?: Record<number, Area>;
  /** What the first echelon was worth where it could not: the lesson is the price (not again with as little). */
  failedForce?: Record<number, number>;
  /** The ways it went, from the entry to its ground: whoever stands on them now is who stopped it, whatever objective lies behind him. */
  failedWay?: Record<number, Way[]>;
  /** Group of the reserve -> the stretch it was sent to, until the race for it is over (stretchRace.answerRaces). */
  sent?: Record<number, number>;
  /** The stretches whose race nobody of the reserve wins (the last look's): who runs for one will be through, and the capital reckons with him. */
  raceOpen?: readonly number[];
  /** Stretch -> whom the race for it stands for (raceInput.ts). */
  raceBody?: Record<number, import('./stretchRace').RaceBody>;
  /** Where the reserve stands: it leaves for a place that wins more of what is being lost, for a break-in, or when it is no longer behind the line. */
  resAt?: { p: V2 };
  /** The post of each reserve group: several stand behind several parts of the line, each behind what it can answer first. */
  posts?: Record<number, V2>;
  /** The adapter's (forcePlanInput.ts): the stretches, the enemy seen per stretch, what each group was last told. */
  book?: StretchBook;
  enemyAt?: Record<number, { s: number; v: number; armour: boolean; /** Where it was last seen. */ p?: V2; /** It came in across our line (forcePlanInput: INSIDE), here, the line facing so: until it walks back. */ in?: { x: number; z: number; facing: number } }>;
  told?: Record<number, string>;
  /** The last reading of the pocket's ways out and the state of our groups it was taken on. */
  pocketAsk?: { key: string; answer: NonNullable<PlanInput['closed']> };
  /** Who stands where on the line (ownSectors.ts). */
  own?: OwnMemory;
  /** The enemy units the home alarm stands for, where each was last seen (forcePlanInput.homeRace raises it, stretchRace.raceAlarm says who goes from it and by which event). */
  homeBody?: import('./stretchRace').RaceBody;
  /** The groups an alarm fetched to the command post of an army that keeps nobody there in peace. */
  fetched?: number[];
  /** Known enemy units no stretch of ours was near enough to at the last look (they have no place in `enemyAt`). */
  far?: number[];
  /** The effort that carries out the player's directive given at `at`: while both stand his direction means this one (the option nearest to his point changes as the line moves). */
  meant?: { at: number; option: number };
  /** The places that were ours at the last look (their numbers): what is missing now and the enemy's was lost. */
  ours?: number[];
  regIds?: Record<number, number>;
  /** THE ORDER WRITTEN AND NOT YET GIVEN: the table of the last look until the side's order tick (command6.ts; forcePlanInput.orderForce gives it out and clears it). */
  written?: { tasks: [number, GroupTask][]; refill: [number, number][]; /** The groups of the operation, and the place it goes for. */ op: { groups: number[]; option: number } | null; /** Who was an enemy at the look. */ foes: number[] };
  /** What the city, production and investment code reads of the plan (forcePlanInput.ts writes it). */
  /** THE GOAL OF THE WAR (campaignGoal.ts), what ended the last one, and how many there were. */
  goal?: CampaignGoal;
  goalN?: number;
  goalLog?: { at: number; n: number; enemy: number; kind: string; id: number; what: string }[];
  /** The threat to the capital: is there one, what is it worth, from where (rad). */
  out?: { homeAlert: boolean; homeEnemy: number; homeFrom: number | null };
  /** The attack that was in the plan when the guns were dealt out last (gunsDeal.ts). */
  dealtFor?: string;
  /** Battery -> the attack it was called to (gunsDeal.ts). */
  called?: Record<number, string>;
}
/** From an entry to the ground an effort goes for; and how far to its sides it reaches (m), if not as an effort's does (corridorOf). */
export type Way = readonly [V2, V2, number?];
const waysOf = (o: OpOption, through: boolean): Way[] => [o.axis, ...(o.kind === 'envelop' && o.axis2 ? [o.axis2] : [])].map((ax, k): Way => [k === 0 ? o.entry : o.entry2 ?? ax[0], k === 0 && o.ground && !through ? o.ground : ax[ax.length - 1]]);

export const newPlanMemory = (): PlanMemory => ({ seq: 1, tasks: {}, given: {}, went: {}, op: null, failed: {} });

/** A body of his that stands before a stretch of ours: where we would leave from, and the middle of it. `place`: a place of his instead (its number), where no body stands. */
export interface BodyBefore { stretch: number; from: V2; pos: V2; place?: number }

export interface PlanInput {
  owner: number;
  now: number;
  groups: readonly BattleGroup[];
  stretches: readonly Stretch[];
  /** What happened to the stretches since the last plan (stretches.matchStretches). */
  events?: readonly StretchEvent[];
  options: readonly OpOption[];
  /** A smaller blow's worth: how much of the price of the cheapest way to a place, on which he stands, he is (1: all of it). Asked only when two of them are to be compared: it is dear. */
  blocks?: (id: number) => number;
  /** The goal of the war as it stands at this look (campaignInput.goalNow), and what it could be when there is none: asked only then, it is dear. */
  goal?: 'stands' | 'done' | 'gone';
  goals?: () => readonly GoalOffer[];
  /** The goal the player's arrow names. */
  goalOrder?: GoalOffer;
  /** Places nobody holds, nearest first: one group each. */
  takes?: readonly { id: number; pos: V2; /** What is known to stand at it (worth): a defended place needs a body, an empty one a squad. */ enemy?: number; /** A hostile side is nearer to it than we are: his to race for; ours only while nothing threatens. */ far?: boolean }[];
  /** The ground he has entered (`PlanMemory.entered`), as it is known at this look. */
  entered?: readonly EnteredSight[];
  /** HIS BODIES THAT STAND BEFORE OUR LINE, one for each stretch that is not attacked; `stands`: who is known between two places, `meets`: who of him can be there in time as well. */
  before?: readonly BodyBefore[];
  stands?: (from: V2, to: V2) => number;
  /** Is that place still an enemy's? */
  hisPlace?: (id: number) => boolean;
  /** A cut group to relieve (`of`), and who stands round it. */
  relief?: { pos: V2; enemy: number; of: number } | null;
  /** THE OPERATION UNDER WAY: what is known on its axis now (entry to ground, each arm), given whether or not its option is still offered. Go, feed and give up read this. */
  opAxis?: { id: number; enemy: number; enemy2?: number; /** Of them, who stands on the ground of the objective itself. */ there?: number };
  /** PLACES OF OURS LOST since the last look (an event): one behind or beside the effort is a decision point of the operation under way. */
  lost?: readonly { id: number; pos: V2 }[];
  /** THE RACES THAT STAND: his arrivals at a stretch (-1: the capital) that is lost without the reserve (stretchRace.ts, answerRaces). */
  races?: readonly import('./stretchRace').Race[];
  /** THE WAYS OUT OF THE POCKET ARE HELD (groups/pocketClosed.ts), for the operation under way: this, not a group's `done`, seals an envelopment. Absent (no reading): both arms done at the junction. */
  closed?: { id: number; closed: boolean; why?: string; /** The worth of the body inside. */ body?: number; /** A way out nobody holds: the ground at its gate, for a group to shut it. */ open?: { area: Area; facing: number } };
  /** What the side's raiding group does (raidInput.ts): its own duty, in none of the plan's counts. Escorts for our raided roads: filled last, from what the economy of force leaves over. */
  raiders?: readonly import('./raidInput').RaidOrder[];
  escorts?: readonly import('./raidInput').EscortOffer[];
  /** Where each rocket battery is to stand (salvoPlan.ts). */
  salvos?: Readonly<Record<number, import('./salvoPlan').Battery>>;
  /** The side's template: x ratio / minRatio, x reserveShare (absent: 1), and `stay` in place of loseRatio once an effort has gone in (template.planStyle). */
  style?: { ratio: number; reserve: number; stay?: number; /** We are so much the stronger that the whole line goes forward. */ press?: boolean };
  /** How wide a group attacks (m): the lanes it can fill, two squads deep (the executor's measure). Default 200. */
  frontage?: (g: BattleGroup) => number;
  /** How much of a ring a group HOLDS standing (m): what its units deny side by side (the supply field's denial, the measure pocketClosed closes a way by). Default: four times its attack frontage. */
  standM?: (g: BattleGroup) => number;
  /** How far a shoulder of the entry is cleared and held outward from the first echelon's edge (m). Default 300. */
  shoulderM?: number;
  /** Plan task number -> the register's number (the adapter keeps it): `g.task.id` is compared through it. */
  taskIds?: Readonly<Record<number, number>>;
  /** Where new units come to the field, and how far off a group may stand and still be given them (a group that refits goes there). */
  base?: { at: V2; reachM: number };
  /** Options whose objective is no longer the enemy's (decision point d). An option that is merely not offered ends nothing. */
  gone?: readonly number[];
  /** The directive forbids attacks (defend, contract): no operation is begun, one under way ends. */
  noAttack?: boolean;
  /** The direction the player named with his directive (directiveInput.ts): the operation to begin first, or the stretches to hold best. */
  prefer?: import('./directiveInput').PlanPrefer;
  /** ARRIVAL: how long the group needs from where it is to a place, by its way and its pace (s). Default: the straight way at footMps. */
  arrive?: (g: BattleGroup, to: V2) => number;
  /** Is there a way for the group to this ground at all (wayTo.ts; optional: yes)? */
  way?: (g: BattleGroup, area: Area) => boolean;
  /** Places in nobody's hands that none of our groups has a way to: they rest until the ground or the crossings change. */
  noWay?: readonly number[];
  /** What a group sent up an axis has on the ground it goes for next (worth): its side's there with it, and what is known of the enemy. Null: it goes nowhere. */
  ahead?: (g: BattleGroup) => { own: number; foe: number } | null;
  /** Most of the group's weapons cannot fire one round (groupAmmo.isDry). */
  dry?: (g: BattleGroup) => boolean;
  /** What is known (worth) that stands both on one of the ways `p` and on one of `q`. */
  common?: (p: readonly Way[], q: readonly Way[]) => number;
  /** Our capital: the reserve's post is not farther behind the line than it is. */
  home?: V2;
  /** How far the land goes from a point in a direction (m; Terrain.landRoomM). Without it: no edge. */
  roomM?: (p: V2, ux: number, uz: number) => number;
  /** `p`, or the land nearest it (Terrain.landward). */
  onLand?: (p: V2) => V2;
  /** A group's worth (strength.unitValue of its members). */
  worth: (g: BattleGroup) => number;
  /** Where guns stand to fire for a task (groupFires.firingArea with the group's range). Without it: where they are. */
  firingArea?: (supported: GroupTask, guns: BattleGroup, on?: boolean) => Area | null;
  /** Does the way of these guns there keep clear of the enemy (groupFires.gunsWay)? */
  gunsWay?: (guns: BattleGroup, area: Area, on: boolean) => boolean;
  /** The worth of the enemies KNOWN within reach of the group's guns from a firing area (gunsDeal.ts). Without it: every battery supports the lead attack. */
  inReach?: (area: Area, guns: BattleGroup) => number;
  /** The preparation fired for a group's assault (groupFires.preparationOf): 'none' | 'firing' | 'over'. */
  preparation?: (groupId: number) => string;
}

export interface ForcePlan {
  tasks: Map<number, GroupTask>;
  /** The operation: the ratio at the entry of each arm, the groups of each first echelon and of the second. */
  main: { option: OpOption; phase: 'assault' | 'sealed'; ratio: number[]; first: number[][]; second: number[]; entries: number[] } | null;
  reserve: number[];
  /** Stretch -> the worth of its `hold` that is not covered: the risk the plan takes there. */
  risk: Map<number, number>;
  /** Group -> why it has its task (i18n key, with the risk share where one is taken: 'plan.hold.risk:0.4'). */
  why: Map<number, string>;
  /** Group -> its share of the replacements (BattleGroup.refill). */
  refill: Map<number, number>;
  /** THE ACCOUNT: where the side's worth stands (floors, holds above the floor, reserve, first, second, shoulders, counter, ring, takes, pins, refit, home). */
  account: Record<string, number>;
  /** The options not begun at this look, each with its reason (decision a). */
  refused: string[];
  /** Why no operation: 'none offered', 'no force', 'directive', 'opening' (ground is still being taken), or ''. */
  idle: string;
}

interface Need {
  /** Whoever has it keeps it, however many they are (a run of places in the opening). */
  stays?: boolean;
  /** Committed again together (the operation's `again`): part of what makes a task new, so that all get a new revision at one look. */
  again?: number;
  key: string;
  kind: GroupTaskKind;
  area: Area;
  facing: number;
  axis?: V2[];
  /** In full, and the least it is given before anything else (a stretch's hold and floor). */
  want: number;
  floor: number;
  /** An assault is not begun with less. */
  least?: number;
  level: Level;
  opId?: number;
  echelon?: number;
  /** Foot alone (an effort stands in its place with nobody left who can take it). */
  foot?: boolean;
  go?: boolean;
  supports?: number;
  fallback?: Area;
  /** The first echelon of an operation under way: its groups are fixed. */
  fixed?: boolean;
  got: number;
  groups: BattleGroup[];
  /** Takes whatever is left over. */
  open?: boolean;
  /** What others may take from it, and in which order (1 first). */
  donor?: number;
  /** Only these groups may take it (a raid). */
  by?: readonly number[];
  stretch?: number;
  hot?: boolean;
  armour?: boolean;
  why: string;
}

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const ids = (n: Need): number[] => n.groups.map((g) => g.id).sort((a, b) => a - b);
const out = (g: BattleGroup): boolean => g.state === 'spent' || g.state === 'cut';
/** The place on a stretch of ground nearest to `p`. */
const nearOn = (p: V2, a: Area): V2 => {
  const len = dist(a.a, a.b);
  const t = len < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};
const toSeg = (p: V2, a: Area): number => {
  const len = dist(a.a, a.b);
  if (len < 1) return dist(p, a.a);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return dist(p, { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t });
};
const need = (o: Partial<Need> & Pick<Need, 'key' | 'kind' | 'area' | 'facing' | 'why'>): Need => ({ want: 0, floor: 0, level: 1, got: 0, groups: [], ...o });

/** How many of `n` batteries mass for the main effort. */
const gunMass = (n: number, reserve = 1): number => Math.round(n * Math.min(1, FORCE.gunMass / reserve));

/** Does a group that refits go on with it? (Until its strength is back, not until it stands somewhere.) */
const stillMends = (g: BattleGroup): boolean => g.state === 'spent' || (g.strength ?? 1) < FORCE.refitTo;
/** Does it refit at the command post, there already and for this look yet? Then the post is manned. At the look at which it is fit again it is a group like others, and may be asked for. */
export const mendsAtPost = (m: PlanMemory, g: BattleGroup, post: V2): boolean => {
  const at = m.refit?.[g.id] ? m.refitAt?.[g.id] : undefined;
  return !!at && dist(at, post) < 1 && g.state !== 'cut' && stillMends(g) && dist(g.centre, post) <= FORCE.refitDepthM;
};

/** THE CORRIDOR of a thrust (m, either side): as far as the thrust is long, `corridorM` at most, a weapon's reach at least. What stands in it is the price; what is sent goes in there. */
export const corridorOf = (from: V2, to: V2): number => Math.max(FORCE.attackDepthM, Math.min(FORCE.corridorM, dist(from, to)));

/** The complete table. `m` is read and written: it is the plan's memory between two computations. */
export function planForce(inp: PlanInput, m: PlanMemory): ForcePlan {
  // (the template scales how much superiority an effort wants and how much is kept back)
  const ratio = FORCE.ratio * (inp.style?.ratio ?? 1);
  const minRatio = FORCE.minRatio * (inp.style?.ratio ?? 1);
  const reserveShare = FORCE.reserveShare * (inp.style?.reserve ?? 1);
  const tasks = new Map<number, GroupTask>();
  const why = new Map<number, string>();
  const groups = [...inp.groups].filter((g) => g.owner === inp.owner && g.members.length > 0).sort((p, q) => p.id - q.id);
  const worth = new Map(groups.map((g) => [g.id, Math.max(1, inp.worth(g))]));
  const w = (g: BattleGroup): number => worth.get(g.id)!;
  const keyed: [BattleGroup, string, Need][] = [];
  // ONE MEANING OF A STATE: `ready`, `done`, `blocked` count for a need only when the group's current task is the one
  // this plan gave it for that need at an earlier look; the state of its last task says nothing about the new one.
  const onRec = (m.on ??= {});
  const sOf = (g: BattleGroup, key: string): BattleGroup['state'] => {
    const r = onRec[g.id];
    return r && r.key === key && g.task?.id === (inp.taskIds?.[r.id] ?? r.id) ? g.state : 'moving';
  };
  const objArea = (axis: readonly V2[]): Area => ({ a: { ...axis[axis.length - 1] }, b: { ...axis[axis.length - 1] }, depthM: FORCE.attackDepthM });

  // what happened to the stretches: a merged one hands its groups to the one that took its ground
  for (const e of inp.events ?? []) {
    if (e.kind !== 'merge') continue;
    for (const id of Object.keys(m.given).map(Number)) if (m.given[id] === `hold:${e.from}`) m.given[id] = `hold:${e.into}`;
    for (const k of Object.keys(m.sent ?? {}).map(Number)) if (m.sent![k] === e.from) { m.sent![k] = e.into; m.given[k] = `meet:${e.into}`; }
    // (a strike from it goes on as one from there; is there one already, its groups join that)
    for (const id of Object.keys(m.given).map(Number)) if (m.given[id] === `sally:${e.from}`) m.given[id] = `sally:${e.into}`;
    if (m.sallies?.[e.from]) { m.sallies[e.into] ??= m.sallies[e.from]; delete m.sallies[e.from]; }
    if (m.repelled?.[e.from]) { m.repelled[e.into] ??= m.repelled[e.from]; delete m.repelled[e.from]; }
  }
  // (a group that took over others: their tasks are free)
  for (const g of groups) for (const id of g.merged ?? []) delete m.given[id];

  // the player's tasks stand; guards stay with their place
  const free: BattleGroup[] = [];
  for (const g of groups) {
    if (g.task?.byPlayer) { tasks.set(g.id, g.task); why.set(g.id, 'plan.player'); continue; }
    if (g.kind === 'guard') { keyed.push([g, `garrison:${g.id}`, need({ key: '', kind: 'garrison', area: { a: { ...g.centre }, b: { ...g.centre }, depthM: 150 }, facing: g.task?.facing ?? 0, why: 'plan.garrison' })]); continue; }
    if (g.kind === 'raiders') {
      // THE RAIDING GROUP has a duty of its own (raidInput.ts): it raids, or it is at home. No row of the plan counts it, none draws on it.
      const o = inp.raiders?.find((r) => r.group === g.id);
      const at = o?.home?.at ?? g.centre;
      keyed.push(o?.raid ? [g, `raid:${o.raid.id}`, need({ key: '', kind: 'raid', area: o.raid.area, facing: o.raid.facing, axis: o.raid.way, again: o.raid.turn, level: 1, why: 'plan.raid' })]
        : [g, `raidhome:${o?.home?.id ?? 0}`, need({ key: '', kind: 'reserve', area: { a: { ...at }, b: { ...at }, depthM: o?.home?.mendM ?? 200 }, facing: g.task?.facing ?? 0, ...(o?.home?.way ? { axis: o.home.way } : {}), level: 1, why: 'plan.raidHome' })]);
      continue;
    }
    if (batteryKind(g.kind)) {
      // A ROCKET BATTERY stands where its own plan puts it (salvoPlan.ts).
      const s = inp.salvos?.[g.id];
      const at = s?.spot ?? g.centre;
      keyed.push([g, `salvo:${s?.spotId ?? 0}`, need({ key: '', kind: 'reserve', area: { a: { ...at }, b: { ...at }, depthM: 60 }, facing: s?.facing ?? 0, level: 1, why: 'plan.salvo' })]);
      continue;
    }
    if (g.sea) {
      // A LANDING (landing.ts): to the quay, then from the beach against its goal, then it holds what it took. No row counts it.
      const d = g.sea;
      const facing = Math.atan2(d.to.z - d.beach.z, d.to.x - d.beach.x);
      const spot = (p: V2, m: number): Area => ({ a: { ...p }, b: { ...p }, depthM: m });
      keyed.push(d.stage === 'port' || d.stage === 'gather' || d.stage === 'sail' ? [g, `embark:${g.id}`, need({ key: '', kind: 'reserve', area: spot(d.quay, 60), facing, level: 1, why: 'plan.embark' })]
        : d.held ? [g, `landed:${g.id}`, need({ key: '', kind: 'hold', area: spot(d.to, 200), facing, level: 2, why: 'plan.landed' })]
          : [g, `landing:${g.id}`, need({ key: '', kind: 'attack', area: spot(d.to, FORCE.attackDepthM), facing, axis: [{ ...d.beach }, { ...d.to }], level: 2, why: 'plan.landing' })]);
      continue;
    }
    free.push(g);
  }
  const guns = free.filter((g) => g.kind === 'artillery');
  // THE BATTERIES THAT MASS FOR THE MAIN EFFORT ARE PART OF ITS WEIGHT, and of its alone: each of them (half its guns at least) takes something off the
  // superiority it asks for. (Of how many: as many as FORCE.gunsEaseMost. Fewer are dealt where fewer are enough to take the same share of who stands there: batteriesFor.) Without it two equal sides waited for a superiority neither ever had. Who strikes elsewhere has no such guns, and asks for `minRatio`.
  const effortRatio = Math.max(FORCE.loseRatio, minRatio * (1 - FORCE.gunsEase * Math.min(FORCE.gunsEaseMost, gunMass(guns.filter((g) => (g.strength ?? 1) >= 0.5).length, inp.style?.reserve))));
  const fighting = free.filter((g) => g.kind !== 'artillery');
  // (refit ends on strength, not on standing somewhere)
  const refit = (m.refit ??= {});
  for (const g of fighting) { if (g.state === 'spent') refit[g.id] = true; else if (refit[g.id] && !stillMends(g)) delete refit[g.id]; }
  for (const k of Object.keys(refit)) if (!fighting.some((g) => g.id === Number(k))) delete refit[Number(k)];
  for (const k of Object.keys(m.refitAt ?? {}).map(Number)) if (!refit[k]) delete m.refitAt![k];
  const fit = fighting.filter((g) => !out(g) && !refit[g.id]);
  const total = fit.reduce((n, g) => n + w(g), 0);
  const meanGroup = fit.length > 0 ? total / fit.length : 1;
  const slack = meanGroup * FORCE.slack;
  /** WHO IS IN HAND: the share, of which as much may be out at the races; but with one group at the post, whoever is out. */
  const outMost = Math.max(total * reserveShare, meanGroup);
  const inHandWant = (sent: number): number => Math.max(total * reserveShare - sent, slack + 1);
  // (WHOLE GROUPS ARE DEALT, so a row may stay short of its floor by `slack`; but not by most of it: one squad left behind does not hold
  // a kilometre because the others were a group too many)
  const short = (floor: number): number => Math.max(floor - slack, floor / 2);
  const arrive = (g: BattleGroup, to: V2): number => inp.arrive?.(g, to) ?? dist(g.centre, to) / FORCE.footMps;
  /** (one answer for a group and a row at one look) */
  const wayBy = new Map<string, boolean>();
  const hasWay = (g: BattleGroup, n: Need): boolean => {
    if (!inp.way || n.kind === 'reserve' || n.kind === 'garrison' || n.kind === 'breakout') return true;
    const k = `${g.id}|${n.key}`;
    let v = wayBy.get(k);
    if (v === undefined) wayBy.set(k, v = inp.way(g, n.area));
    return v;
  };
  const inTime = (wayM: number): number => wayM / FORCE.footMps;
  // A GROUP ON THE WAY IS A COMMITMENT: it still walks to the ground it was given. No other need draws on it; only an
  // event of the situation frees it (its need is gone, a stretch is attacked, the operation it goes to has ended).
  const onWay = (g: BattleGroup): boolean => {
    const r = onRec[g.id];
    const to = r && sOf(g, r.key) === 'moving' ? m.tasks[r.part] : undefined;
    return !!to && !['gathering', 'engaged'].includes(g.state) && toSeg(g.centre, { a: to.a, b: to.b, depthM: 0 }) > FORCE.attackDepthM;
  };
  const frontageM = fit.length > 0 ? fit.reduce((n, g) => n + Math.max(1, inp.standM?.(g) ?? 4 * (inp.frontage?.(g) ?? 200)), 0) / fit.length : 800;
  const lenOf = (a: Area): number => dist(a.a, a.b);
  const ringWant = (a: Area): number => Math.max(meanGroup, ((2 * lenOf(a)) / frontageM) * meanGroup);
  // (THE POST IN PEACE IS HELD BY WHO CAN BE SPARED: an army too small to keep a reserve, `reserveFrom`, does not stand a half or a third of itself
  // in its capital; there the alarm of the capital answers. Who stands there stays)
  // (but not whom an alarm fetched there: he is free again when it is over. One look at which the enemy's front line seemed to march on the capital
  // sent the only tanks of an army of two groups home for the rest of the fight)
  const fetched = new Set(m.fetched ?? []);
  const spared = Object.entries(m.given).some(([g, k]) => k === 'hold:-1' && !fetched.has(Number(g))) || fit.length >= FORCE.reserveFrom;
  const stretches = inp.stretches.filter((s) => s.id >= 0 || spared || s.floor === 0 || (s.attacked ?? s.threat >= 2) || s.threat > 0 || s.threatened || inp.stretches.length === 1).sort((p, q) => p.id - q.id);
  const byStretch = new Map(stretches.map((s) => [s.id, s]));
  /** The stretch a place lies at. */
  const at = (p: V2 | undefined): Stretch | null => {
    if (!p) return null;
    let best: Stretch | null = null;
    let bd = Infinity;
    for (const s of stretches) { if (s.id < 0) continue; const d = toSeg(p, s.area); if (d < bd - 1e-6) { bd = d; best = s; } }
    return best;
  };
  const entriesOf = (o: OpOption): (Stretch | null)[] => (o.abroad ? [null] : o.kind === 'envelop' ? [at(o.entry), at(o.entry2)] : [at(o.entry)]);
  const enemyOf = (o: OpOption, k: number): number => Math.max(1, k === 0 ? o.enemy : o.enemy2 ?? o.enemy);
  /**
   * THE LEAST AN ARM BEGINS WITH: superiority over who STANDS on its way, parity with all who can be there before it is through. Asked for the
   * superiority over both, an army could not attack its equal: on a map of 1,200 m whoever can come is his whole army, and both stood
   * at their capitals with half of theirs free. His late comers are met by ours.
   * (The arms of a pincer too. Asked for the superiority over all who could come, both arms together wanted more than an army has once the front is
   * manned from end to end: of 567 looks with a pincer to be had 506 found it too dear, and none was begun after the first minutes.)
   */
  const armLeast = (o: OpOption, k: number): number => Math.max(Math.max(1, Math.min((k === 0 ? o.axisEnemy : o.axisEnemy2) ?? Infinity, enemyOf(o, k))) * effortRatio * (o.river ? FORCE.riverMul : 1), enemyOf(o, k) * FORCE.loseRatio);
  const allEnemy = (o: OpOption): number => entriesOf(o).reduce((n, _, k) => n + enemyOf(o, k), 0);
  const sound = (o: OpOption): boolean => {
    const e = entriesOf(o);
    // (a side with no line yet, the first minutes: a single effort goes from where its way starts)
    return (e.every((s) => !!s) || (o.kind === 'single' && !stretches.some((s) => s.id >= 0))) && o.axis.length >= 2 && (o.kind === 'single' || (e[0] !== e[1] && (o.axis2?.length ?? 0) >= 2));
  };

  // the operation under way: only a reason in itself ends it
  let idle = '';
  // (A PLACE IS TAKEN BY FOOT: tanks alone go against nobody, and not for a place either, however empty it is: they stand in it and take nothing)
  const needsFoot = (o: OpOption, k: number): boolean => (enemyOf(o, k) > slack || !o.forward) && fit.some((g) => g.kind === 'infantry');
  const refused: string[] = (inp.noWay ?? []).map((id) => `take ${id}: no way`);
  const end = (reason: string, lesson = true): void => {
    const cur = m.op!;
    // (the scale at the end, for the trace: our worth on the axis, what is known there, each group's state)
    const mine = groups.filter((g) => { const k = m.given[g.id] ?? ''; return k.startsWith(`attack:${cur.option.id}:`) || k.startsWith(`feed:${cur.option.id}:`); });
    const detail = `ours ${Math.round(mine.reduce((n, g) => n + (g.state === 'spent' || g.state === 'cut' ? 0 : w(g)), 0))} of ${mine.length} groups (committed ${Math.round(cur.force ?? 0)}), known on the axis ${Math.round(cur.option.enemy + (cur.option.kind === 'envelop' ? cur.option.enemy2 ?? 0 : 0))}, again ${cur.again ?? 0}; ${mine.map((g) => `g${g.id} ${sOf(g, m.given[g.id] ?? '')}${g.reason ? `/${g.reason.replace('reason.group.', '')}` : ''} ${Math.round(w(g))}`).join(', ')}`;
    (m.ended ??= []).push({ id: cur.option.id, kind: cur.option.kind, reason, at: inp.now, age: inp.now - cur.since, detail });
    if (m.ended.length > 12) m.ended.shift();
    if (reason === 'taken' && cur.option.ground) (m.takenAt ??= {})[cur.option.id] = { x: cur.option.ground.x, z: cur.option.ground.z, ...(cur.option.forward ? { forward: true } : {}) };
    else delete m.takenAt?.[cur.option.id];
    if (lesson && (reason === 'stopped' || reason === 'outweighed' || reason === 'line')) { m.failed[cur.option.id] = allEnemy(cur.option); (m.failedForce ??= {})[cur.option.id] = Math.max(cur.force ?? 0, m.failedForce[cur.option.id] ?? 0); (m.failedWay ??= {})[cur.option.id] = waysOf(cur.option, !!cur.through); }
    else { delete m.failed[cur.option.id]; delete m.failedForce?.[cur.option.id]; delete m.failedWay?.[cur.option.id]; }
    for (const k of Object.keys(m.went)) if (ofOp(k, 'exploit', cur.option.id) || ofOp(k, 'shoulder', cur.option.id) || ofOp(k, 'feed', cur.option.id) || k.startsWith(`attack:${cur.option.id}:`)) delete m.went[k];
    // (BETWEEN TWO OPERATIONS OF ONE GOAL nobody goes home: they stand on what was won, or before the entry where nothing was, in a row that is the goal's)
    if (m.goal) {
      const won = !['stopped', 'outweighed', 'line', 'recalled', 'ring broken off'].includes(reason);
      const at = (m.goal.stand ??= {});
      for (const g of groups) {
        const k = m.given[g.id] ?? '';
        if (!['attack', 'feed', 'exploit', 'shoulder', 'block'].some((x) => ofOp(k, x, cur.option.id))) continue;
        m.given[g.id] = `goal:${m.goal.n}`;
        // (who went in and is not outweighed where he stands keeps the ground he has: called back to the entry, the next effort had to take it anew)
        const v = !won && cur.judgedReady && !out(g) && !ofOp(k, 'exploit', cur.option.id) ? inp.ahead?.(g) : undefined;
        at[g.id] = { ...((won && !ofOp(k, 'exploit', cur.option.id)) || (v && v.own >= v.foe) ? g.centre : cur.option.entry) };
      }
    }
    m.op = null;
  };
  // AN OPERATION IS JUDGED AT FOUR MOMENTS ONLY, and between them no estimate is looked at:
  //   (a) when it is chosen (below)                    (b) when its first echelon stands ready: go, or give up
  //   (c) when a group of it reports blocked or spent  (d) when the objective has fallen, or is no longer the enemy's
  // `reinforced` is an answer at (b) and (c). An option that drops off the list ends nothing.
  if (m.op) {
    const cur = m.op;
    const offered = inp.options.find((o) => o.id === cur.option.id && o.kind === cur.option.kind);
    // (what is known on ITS axis now, whether the option is still offered or not; without that reading, the offered estimate)
    const now = (): void => { const ax = inp.opAxis?.id === cur.option.id ? inp.opAxis : undefined; if (ax) cur.option = { ...cur.option, enemy: Math.max(1, ax.enemy), axisEnemy: ax.enemy, enemy2: ax.enemy2 !== undefined ? Math.max(1, ax.enemy2) : cur.option.enemy2, axisEnemy2: ax.enemy2 }; else if (offered) cur.option = { ...cur.option, enemy: offered.axisEnemy !== undefined ? Math.max(1, offered.axisEnemy) : offered.enemy, enemy2: offered.axisEnemy2 !== undefined ? Math.max(1, offered.axisEnemy2) : offered.enemy2 }; }; // (the estimate is read at a decision)
    const armKey = (k: number): string => `attack:${cur.option.id}:${k}${cur.through ? ':on' : ''}`;
    const feedKey = (k: number): string => `feed:${cur.option.id}:${k}${cur.through ? ':on' : ''}`;
    const arms = (cur.option.kind === 'envelop' ? [0, 1] : [0]).map((k) => groups.filter((g) => m.given[g.id] === armKey(k) || m.given[g.id] === feedKey(k)));
    const sA = (g: BattleGroup): BattleGroup['state'] => { const k = m.given[g.id] ?? ''; return out(g) ? g.state : sOf(g, k); };
    // (a blocked group counts with its worth: it stands there and binds the enemy; a spent or cut one does not)
    const worthOf = (a: BattleGroup[]): number => a.reduce((n, g) => n + (out(g) ? 0 : w(g)), 0);
    const insisted = !!inp.prefer?.force && inp.prefer.option === cur.option.id;
    // (ONE RECKONING for the choice, the go and the end: who stands on its way — the same sum as in the price, and who was only coming is in it once he
    // has come — against ours that have come: the arm, and of the second echelon who is up behind it)
    const up = (k: number): number => (cur.option.kind === 'single' && k === 0 ? worthOf(groups.filter((g) => ofOp(m.given[g.id] ?? '', 'exploit', cur.option.id) && !onWay(g))) : 0);
    /** A pincer: its arms go for the junction from the start, there is no entry to be taken first. */
    const planned = cur.option.kind === 'envelop';
    // (ONCE BEGUN IT IS SEEN THROUGH: before the go it is given up at `loseRatio`, after it only at the template's `stay_ratio`; to begin asks for no more than before)
    const keep = cur.judgedReady || cur.through ? inp.style?.stay ?? FORCE.loseRatio : FORCE.loseRatio;
    const weak = (a: BattleGroup[], k: number): boolean => worthOf(a) + (a.every(out) ? 0 : up(k)) < enemyOf(cur.option, k) * keep;
    // ONE ARM STOPPED OR OUTWEIGHED IS NOT THE PINCER BEATEN: while the other, no weaker than what it meets, is on its way to the junction behind those who
    // stopped the first, it goes on. Called off then, both arms began the same pincer anew from where they stood, and none was ever shut.
    const closing = (): boolean => planned && arms.some((a, k) => !weak(a, k) && a.some((g) => !out(g) && (sA(g) === 'moving' || sA(g) === 'engaged')));
    const outweighed = (): boolean => !insisted && arms.some(weak) && !closing();
    const allDone = (): boolean => arms.every((a) => a.some((g) => sA(g) === 'done'));
    // (THE GROUND BEFORE THE ENTRY IS TAKEN when all report it — or when nothing worth a group is known on the way any more and one of the effort
    // stands on its ground: seven groups waited minutes behind five that had one last squad's fire to look at)
    const swept = (): boolean => cur.option.kind === 'single' && !!m.went[armKey(0)] && inp.opAxis?.id === cur.option.id && inp.opAxis.enemy <= slack && arms[0].some((g) => { const r = onRec[g.id]; const t = r && r.key === m.given[g.id] ? m.tasks[r.part] : undefined; return !out(g) && !!t && toSeg(g.centre, { a: t.a, b: t.b, depthM: 0 }) <= FORCE.attackDepthM; });
    const cameUp = (): number => groups.reduce((n, g) => n + (!out(g) && ['attack', 'feed', 'exploit', 'shoulder'].some((x) => ofOp(m.given[g.id] ?? '', x, cur.option.id)) ? w(g) : 0), 0);
    const onward = (): number => (inp.opAxis?.id === cur.option.id ? inp.opAxis.enemy : cur.option.enemy);
    const shut = (): boolean => (inp.closed && inp.closed.id === cur.option.id ? inp.closed.closed : allDone());
    const seal = (): void => { (m.ended ??= []).push({ id: cur.option.id, kind: 'envelop', reason: 'sealed', at: inp.now, age: inp.now - cur.since, detail: inp.closed?.id === cur.option.id ? `${inp.closed.why ?? ''}; inside ${Math.round(inp.closed.body ?? 0)}` : 'both arms done at the junction (no reading of the ways out)' }); cur.phase = 'sealed'; cur.since = inp.now; /* each arm holds the half of the ring it came by */ arms.forEach((a, k) => { for (const g of a) if (!out(g)) m.given[g.id] = `block:${cur.option.id}:${k}`; }); };
    if (cur.phase === 'sealed') {
      if (offered) cur.option = { ...cur.option, ring: offered.ring ?? cur.option.ring, clearAt: offered.clearAt ?? cur.option.clearAt };
      if (inp.gone?.includes(cur.option.id)) end('pocket empty');
      // (THE RING IS A FLOOR of the plan, like the capital's: its groups keep their tasks until the pocket is empty.
      // The plan breaks it off for one named event: the enemy stands at our capital.)
      else if (stretches.some((x) => x.id < 0 && (x.attacked ?? x.threat >= 2))) end('ring broken off');
    } else if (inp.noAttack) end('directive');
    // (d) the objective is no longer the enemy's: reached when the effort was through its entry, else it went without us
    else if (inp.gone?.includes(cur.option.id)) end(cur.through || arms.some((a) => a.some((g) => sA(g) === 'done')) ? 'reached' : 'objective gone');
    // THE GROUND BEFORE THE ENTRY IS TAKEN: does it go on? Judged once, here, by who is there: those of the effort and behind it against what is
    // known on the rest of the way. Else it was paid as far as this, and that is won. (A smaller blow IS its ground: it ends with it)
    else if (cur.option.kind === 'single' && !cur.through && (allDone() || swept()) && (cur.option.forward || (!cur.general && cameUp() < onward() * effortRatio))) end('taken');
    // (not shut yet: it is judged at its events like every other operation, below)
    else if (planned && !cur.through && shut()) seal();
    else if (!cur.through && !planned && (allDone() || swept())) {
      {
        // THE ENTRY IS TAKEN: a step of the operation, not its end. The first echelon gets the objective itself as its
        // ground (a new task: it goes on up its axis), the second passes through; only the objective fallen ends it.
        const was = arms.map((a, k) => ({ a: a.filter((g) => m.given[g.id] === armKey(k)), fed: a.filter((g) => m.given[g.id] === feedKey(k)), k }));
        cur.through = true;
        cur.areas = [objArea(cur.option.axis)];
        // (a new task: it is judged anew — ready, the preparation, go)
        cur.judgedReady = false; cur.readyN = 0; cur.stood = []; cur.readAt = undefined; cur.reported = [];
        for (const { a, fed, k } of was) { for (const g of a) m.given[g.id] = armKey(k); for (const g of fed) m.given[g.id] = feedKey(k); }
        for (const g of groups) if (m.given[g.id] === `exploit:${cur.option.id}`) m.given[g.id] = `exploit:${cur.option.id}:on`;
      }
    }
    else if (cur.first) {
      const all = arms.flat();
      // (c) a group reports blocked or spent: with nobody left it is blocked; else the rest is weighed once
      // (only a group that has this task reports on it: a fresh operation is not judged on states from before it)
      const onIt = (g: BattleGroup): boolean => { const r = m.on?.[g.id]; return !!r && r.key === (m.given[g.id] ?? '') && g.task?.id === (inp.taskIds?.[r.id] ?? r.id); };
      const since = (g: BattleGroup): boolean => (cur.againAt === undefined || g.stateAt > cur.againAt) && !(cur.stops?.[g.id] && g.stateAt <= (cur.stops[g.id].freedAt ?? -Infinity));
      // WHO WAS STOPPED AS THE WEAKER GOES ON WHEN HE IS IT NO MORE: the plan gives him his task anew when what is known before him no longer outweighs ours there,
      // and that by a clear step better than when he was stopped (on the same ground: than when he was last sent on), so that a scale that only swings sends
      // nobody to and fro. Before, he stood on an unchanged task for as long as the effort lasted, with nobody before him any more.
      for (const g of all) {
        if (sA(g) !== 'blocked' || g.reason !== 'reason.group.outmatched' || !onIt(g) || !since(g)) continue;
        const v = inp.ahead?.(g);
        if (!v) continue;
        const s = cur.stops?.[g.id];
        if (!s || (g.stateAt > s.since && dist(g.centre, s.at) > FORCE.sameAreaM)) (cur.stops ??= {})[g.id] = { own: v.own, foe: v.foe, at: { ...g.centre }, since: g.stateAt, n: s?.n ?? 0 };
        else if (s.foe > 0 && v.own >= v.foe && v.own * s.foe >= s.own * v.foe * FORCE.armStep) cur.stops![g.id] = { own: v.own, foe: v.foe, at: { ...g.centre }, since: g.stateAt, freedAt: inp.now, n: s.n + 1 };
      }
      // (TAKEN, IT SAYS, AND HE STANDS THERE AGAIN: through its entry the ground of the effort is the objective, and who reported it taken carries nothing any more
      // while enemies are known on it and it is still his. Counted as going, five groups of ten stood `done` beside four that were stopped for 28 minutes, and
      // the effort neither went on nor ended)
      const contradicted = (g: BattleGroup): boolean => cur.option.kind === 'single' && !!cur.through && sA(g) === 'done' && onIt(g) && since(g) && inp.opAxis?.id === cur.option.id && (inp.opAxis.there ?? 0) > 0;
      // (a group that went on after its report and is stopped again is news again: its report is struck when it resumes)
      if (!insisted && cur.reported?.length) cur.reported = cur.reported.filter((id) => { const g = all.find((x) => x.id === id); return !g || sA(g) === 'blocked' || out(g) || contradicted(g); });
      /** The second echelon: who stands behind it and is fed in. */
      const behindIt = groups.filter((g) => ofOp(m.given[g.id] ?? '', 'exploit', cur.option.id) && !out(g));
      // WHO STILL GOES CARRIES IT, OR NOBODY DOES. A group that reports itself stopped binds what is before it, but takes nothing. The
      // effort has come to a stand when those of an arm that are not stopped no longer outweigh what is known on its way — not when the last
      // one stops: with nine groups one was always `engaged`, and two efforts ran into each other for nine minutes, eight of nine groups stopped.
      // (OF THOSE FED IN ONLY WHO IS THROUGH THE MARCH: on the road, or still behind it, he carries nothing yet. Counted from the moment he was sent, an effort
      // whose first echelon stood stopped neither halted nor ended while the next were on their way, for twenty minutes)
      const goes = (g: BattleGroup): boolean => {
        const st = sA(g);
        if (st === 'blocked') return !since(g);
        if (contradicted(g)) return false;
        return !(m.given[g.id] ?? '').startsWith('feed:') || (st !== 'moving' && st !== 'gathering') || (st === g.state && g.reason === 'reason.group.assault');
      };
      // (A PINCER'S ARM is two or three groups, and one that is stopped binds who would else turn on the other: it is beaten when nobody of it gets on)
      const stalled = (): boolean => !closing() && arms.some((a, k) => a.length > 0 && (planned ? !a.some((g) => !out(g) && goes(g)) : worthOf(a.filter(goes)) < enemyOf(cur.option, k) * keep));
      const halted = (): void => {
        if ((cur.again ?? 0) === 0) { cur.again = 1; cur.againAt = inp.now; cur.reported = []; }
        else end('stopped');
      };
      const news = all.filter((g) => onIt(g) && since(g) && (sA(g) === 'blocked' || out(g) || contradicted(g)) && !(cur.reported ?? []).includes(g.id));
      // A PLACE OF OURS LOST BEHIND OR BESIDE THE EFFORT (not on the effort's own ground) is a decision point: the
      // effort is weighed against the line ONCE for that loss. It stands when it is through its entry, or is going and
      // nobody of it stands stopped, or the attacked stretches have their FLOORS (the must, not the wish above it); else it is broken off for the line
      // (and not begun again with as little: the failure lesson).
      const ground = cur.areas ?? [];
      const lostBy = insisted ? [] : (inp.lost ?? []).filter((l) => !ground.some((a) => toSeg(l.pos, a) <= a.depthM));
      let forLine = false;
      if (lostBy.length > 0) {
        const short = stretches.reduce((n, x) => n + ((x.attacked ?? x.threat >= 2) ? Math.max(0, x.floor - groups.reduce((v, g) => v + (!out(g) && m.given[g.id] === `hold:${x.id}` ? w(g) : 0), 0)) : 0), 0);
        const stoppedSome = all.some((g) => sA(g) === 'blocked' || out(g));
        const answer = cur.through ? 'the effort is through its entry: it stands' : short <= slack ? `the line is not short where it is attacked (${Math.round(short)}): the effort stands` : cur.judgedReady && !stoppedSome ? 'the effort is going and nobody of it is stopped: it stands' : `the line is short by ${Math.round(short)} and the effort has won nothing: broken off for the line`;
        forLine = answer.endsWith('for the line');
        for (const l of lostBy) (m.lostLog ??= []).push({ at: inp.now, place: l.id, op: cur.option.id, answer });
        while (m.lostLog!.length > 8) m.lostLog!.shift();
      }
      // (c) a group reports blocked, outmatched or spent. ONE decision: the second echelon feeds the first when there
      // is one; else, with nobody left or outweighed by what he has there now, it is broken off; else those that
      // stand hold what they have (the executor holds its ground of itself: a pin in effect) and the rest go on.
      if (insisted) { /* the order stands: reports are neither judged nor used up; they are read when it is taken back */ }
      else if (forLine) { now(); cur.force = Math.max(cur.force ?? 0, arms.reduce((n, a) => n + worthOf(a), 0)); end('line'); }
      else if (news.length > 0) {
        cur.reported = [...(cur.reported ?? []), ...news.map((g) => g.id)];
        now();
        const liveAll = arms.reduce((n, a) => n + worthOf(a), 0) + behindIt.reduce((n, g) => n + w(g), 0);
        const needAll = arms.reduce((n, _, k) => n + enemyOf(cur.option, k) * effortRatio, 0);
        // (feeding is worth it only when first and second together still carry the least against what he has there now)
        if (!insisted && arms.some((a) => a.length === 0 || a.every(out))) end('stopped');
        else if (outweighed()) end('outweighed');
        else if (behindIt.length > 0 && !cur.fed && liveAll >= needAll) cur.fed = true;
        // (stopped one after the other, and the whole still outweighs what is known there: once more, TOGETHER — a new
        // revision for all, one go; stopped again after that, it has gained no ground and ends)
        else if (stalled()) halted();
      } else if (arms.some((a) => a.length === 0)) end('recalled');
      // (b) the first echelon stands ready: go, or give up
      else if (!cur.judgedReady) {
        // (b) a group of the first echelon stands ready: give up, GO with those that stand when they alone carry
        // the least against what he has there now, or wait for the others (the trace names them by their state)
        // (WHO HAS REPORTED READY HAS REPORTED: a group that stood at its start line can be `gathering` again without a man more or less, and of twelve that had all stood
        // there two or three always were, so that an attack waited 133 s for its go and was outweighed)
        const stood = (cur.stood ??= []);
        for (const g of all) { const x = sA(g); if ((x === 'ready' || x === 'engaged' || x === 'done') && !stood.includes(g.id)) stood.push(g.id); }
        const rdy = (g: BattleGroup): boolean => { const x = sA(g); return x === 'ready' || x === 'engaged' || x === 'done' || (x === 'gathering' && stood.includes(g.id)); };
        const nReady = all.filter(rdy).length;
        // (… and judged again, with those that stand ready, when what is known on its axis changes, up or down: an event of knowledge)
        const reading = inp.opAxis?.id === cur.option.id ? inp.opAxis.enemy + (inp.opAxis.enemy2 ?? 0) : undefined;
        if (nReady > (cur.readyN ?? 0) || (nReady > 0 && reading !== undefined && cur.readAt !== undefined && reading !== cur.readAt)) {
          cur.readyN = nReady;
          cur.readAt = reading;
          now();
          if (outweighed()) end('outweighed');
          else if (arms.every((a, k) => a.every(rdy) || a.filter(rdy).reduce((n, g) => n + w(g), 0) >= enemyOf(cur.option, k) * effortRatio * (cur.option.river ? FORCE.riverMul : 1))) cur.judgedReady = true;
        }
      }
      // (AFTER THE GO the same event is read once more for one thing only: what is known on its axis has changed and
      // now outweighs the whole effort — it is broken off though no group has reported; nothing else is judged here)
      else {
        const reading = inp.opAxis?.id === cur.option.id ? inp.opAxis.enemy + (inp.opAxis.enemy2 ?? 0) : undefined;
        if (reading !== undefined && reading !== cur.readAt) { cur.readAt = reading; now(); if (outweighed()) end('outweighed'); else if (!insisted && cur.againAt !== inp.now && all.some((g) => onIt(g) && since(g) && (sA(g) === 'blocked' || contradicted(g))) && stalled()) halted(); }
      }
    }
  }
  // (WHO CANNOT COME IS NOT COUNTED: he who stands out before our line, or is stopped where he is, with the enemy between him and the entry, and is outweighed by him there. After an effort that failed its groups
  // stood 500 m deep among his men; seven of them were 'four times what is known on the axis', and were stopped where they stood, one second later)
  const comes = (g: BattleGroup, o: OpOption): boolean => {
    const s = at(g.centre);
    if (!inp.common || !s || g.state !== 'blocked' && (g.centre.x - mid(s.area).x) * Math.cos(s.facing) + (g.centre.z - mid(s.area).z) * Math.sin(s.facing) <= s.area.depthM) return true;
    const way: Way[] = [[g.centre, o.entry, FORCE.attackDepthM]];
    return w(g) >= (inp.common(way, way) - inp.common(way, waysOf(o, !o.ground))) * FORCE.loseRatio;
  };
  /** The first echelon of an operation chosen at this look: who can be there together. */
  const picked = new Map<number, number>(); // (group -> arm)
  const mul = (o: OpOption): number => (o.river ? FORCE.riverMul : 1);
  // WHERE THE FIRST ECHELON COULD NOT: not again with as little. What it was worth then, and a clear step more, is the
  // least for the next try, for as long as the enemy there is not clearly less than he was (an event, not a time).
  // THE LESSON IS ABOUT THE MEN WHO STOPPED IT, not about the place behind them: another objective whose way leads through the same men costs the same, by
  // the share of them that stands on it, and the others there on top. (Kept with the objective alone, nine groups held fast by 3,000 were given three more objectives behind the same
  // 3,000 within 15 s, and were stopped at each at once.)
  const lessons = new Map<OpOption, number>();
  const taught = (o: OpOption): number => {
    let v = lessons.get(o);
    if (v !== undefined) return v;
    v = m.failed[o.id] !== undefined && allEnemy(o) > m.failed[o.id] * FORCE.againShare ? (m.failedForce?.[o.id] ?? Infinity) / FORCE.againShare : 0;
    if (inp.common) for (const [id, was] of Object.entries(m.failedWay ?? {})) {
      if (Number(id) === o.id) continue;
      const there = inp.common(was, was);
      if (there <= 0 || there <= m.failed[Number(id)] * FORCE.againShare) continue;
      const same = inp.common(was, waysOf(o, !o.ground));
      // (… and whoever else stands on its way at the usual price)
      if (same > 0) v = Math.max(v, ((m.failedForce?.[Number(id)] ?? 0) / FORCE.againShare) * (same / there) + Math.max(0, (o.axisEnemy === undefined ? allEnemy(o) : o.axisEnemy + (o.kind === 'envelop' ? o.axisEnemy2 ?? enemyOf(o, 1) : 0)) - same) * effortRatio);
    }
    lessons.set(o, v);
    return v;
  };
  // THE OPENING: GROUND BEFORE ANYTHING ELSE. While a place is left that nobody owns and nobody is known to defend
  // (`grab`), the places come before the main effort and give nothing back, whoever's capital is nearer; and while
  // one of them has no group of ours going to it (`opening`), no operation begins. It ends by an event of the ground:
  // no such place is left — or a body stands inside our ground. A threat alone ends nothing: it raises floors and
  // places the reserve.
  // (A PLACE WHOSE GROUP REPORTS ITSELF STOPPED is not there for the taking: it stays a row, but it does not keep the side in its opening,
  // without a reserve, for ever. It counts again when that group goes on)
  if (m.takeRuns) {
    const stuck = (m.takeRuns.stuck ??= {});
    for (const id of Object.keys(stuck).map(Number)) if (!inp.takes?.some((t) => t.id === id)) delete stuck[id];
    for (const [k, places] of Object.entries(m.takeRuns.runs)) for (const g of groups) if (!out(g) && m.given[g.id] === `take:r${k}`) for (const id of places) { if (sOf(g, `take:r${k}`) === 'blocked') stuck[id] ??= g.id; else if (stuck[id] === g.id) delete stuck[id]; }
  }
  const freeTakes = (inp.takes ?? []).filter((t) => (t.enemy ?? 0) <= slack && !m.takeRuns?.defended?.[t.id] && m.takeRuns?.stuck?.[t.id] === undefined);
  const grab = freeTakes.length > 0 && !stretches.some((s) => s.attacked ?? s.threat >= 2);
  const goingTo = new Set<number>();
  for (const [k, ids] of Object.entries(m.takeRuns?.runs ?? {})) if (groups.some((g) => !out(g) && m.given[g.id] === `take:r${k}`)) for (const id of ids) goingTo.add(id);
  const opening = grab && freeTakes.some((t) => !goingTo.has(t.id));
  // WHAT WAS LOST IS PAID BEFORE WHAT IS WISHED FOR, within one look: the entered grounds first, then an attack is chosen from what is left.
  // A GROUP THAT FELL BACK holds the line it went to: that line is the stretch's ground from then on (one withdrawal,
  // no ratchet: the new area is a new position with a fallback of its own). It is forgotten when the cut of the line
  // has followed it, or the stretch is gone.
  const fell = (m.fell ??= {});
  /** How far the map goes from `p` in a direction (m). */
  const roomM = (p: V2, ux: number, uz: number): number => inp.roomM?.(p, ux, uz) ?? Infinity;
  // (THERE IS GROUND BEHIND A LINE only as far as the map goes, and never behind the capital it covers: no farther back than that. Less than
  // the depth of its own ground is no second line: it has none and holds where it stands. A blind 400 m laid the second line of the
  // sectors before a capital at the map's edge outside the map: who fell back walked to the edge behind his capital and stood there, `moving`, to the end.)
  const back = (a: Area, facing: number): Area | undefined => {
    const ux = -Math.cos(facing);
    const uz = -Math.sin(facing);
    let d = Math.min(FORCE.fallbackM, roomM(a.a, ux, uz), roomM(a.b, ux, uz));
    if (inp.home && toSeg(inp.home, a) <= FORCE.fallbackM) d = Math.min(d, (inp.home.x - mid(a).x) * ux + (inp.home.z - mid(a).z) * uz);
    return d < a.depthM ? undefined : { a: { x: a.a.x + ux * d, z: a.a.z + uz * d }, b: { x: a.b.x + ux * d, z: a.b.z + uz * d }, depthM: a.depthM };
  };
  const beside = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
  // (WHO STRIKES: the reserve, and of the holders beside the break-in, the soonest first, as many as leave somebody in each row and the floors of the line
  // covered. AND WHO HOLDS THE ENTERED STRETCH ITSELF, be it the only one there: he is nearest, and the ground he strikes on is his own, so nothing is
  // uncovered. Only what holds against those who stand before it stays: they must outweigh it as an attack does, `front` / minRatio)
  const watcherOf = new Map<number, number>();
  const besideIt = (pos: V2, but: ReadonlySet<number>, own: Stretch | null = null, front = 0, all = false): BattleGroup[] => {
    const s0 = own ?? (all ? undefined : at(pos));
    if (!s0 && !all) return [];
    // (the command post gives nobody: a blow of the line took the group that was on its way there, and two squads walked in)
    const on = fit.filter((g) => (m.given[g.id] ?? '').startsWith('hold:') && m.given[g.id] !== 'hold:-1' && !but.has(g.id));
    let over = on.reduce((n, g) => n + w(g), 0) - stretches.reduce((n, s) => n + (s.id < 0 ? 0 : s.floor), 0);
    const rows = new Map<string, number>();
    for (const g of on) rows.set(m.given[g.id], (rows.get(m.given[g.id]) ?? 0) + 1);
    const res: BattleGroup[] = [];
    // (NOBODY STANDS BEFORE HIS STRETCH and one who holds beside it watches it: he may go though he is the only one there. Most rows of a war of sides alike are one group,
    // so without this the whole line went forward but for nearly half of the army)
    const watch = new Set<number>(Object.values(m.sallies ?? {}).flatMap((x) => x.watch ?? []));
    const free = (g: BattleGroup, s: Stretch): boolean => {
      if (!all || s.enemy > slack || watch.has(g.id) || g.state === 'engaged') return false;
      const by = on.find((x) => { const q = x === g || res.includes(x) ? null : at(m.own?.mids[x.id] ?? x.centre); return !!q && q !== s && beside(q.area, s.area); });
      if (by) { watch.add(by.id); watcherOf.set(g.id, by.id); }
      return !!by;
    };
    let stay = on.reduce((n, g) => n + (own && at(m.own?.mids[g.id] ?? g.centre) === own ? w(g) : 0), 0);
    for (const g of on.sort((p, q) => arrive(p, pos) - arrive(q, pos) || p.id - q.id)) {
      const s = at(m.own?.mids[g.id] ?? g.centre);
      const key = m.given[g.id];
      if (own && s === own && stay - w(g) >= front / minRatio - 1e-9) { stay -= w(g); over -= Math.max(0, w(g) - own.floor); rows.set(key, rows.get(key)! - 1); res.push(g); continue; }
      if (!s || (s !== s0 && ((!all && !beside(s.area, s0!.area)) || (s.attacked ?? s.threat >= 2))) || watch.has(g.id) || over < w(g) || (rows.get(key)! < 2 && !free(g, s))) continue;
      rows.set(key, rows.get(key)! - 1);
      over -= w(g);
      res.push(g);
    }
    return res;
  };
  // THE GROUND HE HAS ENTERED (enteredGround.ts): each is taken back at the price of two acts (`strikeBy`: thrown out, then held), by those who are there
  // soonest: the reserve, who was sent, the surplus of the line at it and beside it; and where they cannot pay it, also those of an attack that has not
  // gone in: ground lost goes before ground wished for. Of several the one with the most of him that can be won comes
  // first, the next from what is left. A blow once begun goes on until the ground is ours or he outweighs it; where he walks meanwhile changes nothing.
  // Ground that cannot be had, those who hold behind it outweighed: the line goes back behind it, once, and that is the end of it. Never behind the
  // capital (`back`), and never on a stretch the player named: there they hold.
  const striking = new Map<string, number[]>();
  const strikes = new Set<number>();
  let unpaid: Stretch | undefined;
  const entered = (m.entered ??= {});
  type Hand = { id: number; t: number; worth: number };
  const handOf = (gs: readonly BattleGroup[], pos: V2): Hand[] => gs.map((g) => ({ id: g.id, t: arrive(g, pos), worth: w(g) }));
  // (OF THOSE IN HAND no more than the reserve's share: an effort that has just ended is not a reserve of twelve groups for one stretch)
  const poolAt = (pos: V2, own: Stretch | null = null, front = 0, all = false): Hand[] => {
    const inHandNow = handOf(fit.filter((g) => !strikes.has(g.id) && (m.given[g.id] === undefined /* (new: nobody's yet) */ || m.given[g.id] === 'reserve' || m.given[g.id].startsWith('meet:'))), pos).sort((p, q) => p.t - q.t || p.id - q.id);
    let n = 0;
    return [...inHandNow.filter((g) => (n += g.worth) <= outMost + slack), ...handOf(besideIt(pos, strikes, own, front, all), pos)];
  };
  // (An attack that has not gone in: nobody of it may be in the fight yet, and it is not the player's)
  const wished = ((): BattleGroup[] => {
    const o = m.op;
    if (!o || o.since === inp.now /* (nobody is given to it yet) */ || o.phase !== 'assault' || o.general || inp.prefer?.option === o.option.id || Object.keys(m.went).some((k) => k.startsWith(`attack:${o.option.id}:`))) return [];
    return fit.filter((g) => ['attack', 'feed', 'exploit', 'shoulder'].some((k) => ofOp(m.given[g.id] ?? '', k, o.option.id)) && g.state !== 'engaged' && g.state !== 'blocked');
  })();
  const wishedAt = (pos: V2): Hand[] => handOf(wished.filter((g) => !strikes.has(g.id)), pos);
  /** Ours who hold at the stretch and beside it. */
  const holdersAt = (st: Stretch | undefined): BattleGroup[] => (!st ? [] : fit.filter((g) => {
    if (!(m.given[g.id] ?? '').startsWith('hold:') || strikes.has(g.id)) return false;
    const s = at(m.own?.mids[g.id] ?? g.centre);
    return !!s && (s === st || beside(s.area, st.area));
  }));
  const sumOf = (xs: readonly { worth: number }[]): number => xs.reduce((n, x) => n + x.worth, 0);
  const send = (key: string, by: readonly number[]): void => { striking.set(key, [...by]); for (const id of by) strikes.add(id); };
  // (as any attack comes to a stand: when those of it that are not stopped no longer outweigh who is there, not when the last one stops)
  const stuck = (xs: readonly Hand[], key: string, stand: number, held: number): boolean => {
    const goes = xs.filter((x) => sOf(fit.find((g) => g.id === x.id)!, key) !== 'blocked');
    return goes.length < xs.length && (goes.length === 0 || sumOf(goes) + held < stand * FORCE.loseRatio);
  };
  const logged = (sid: number, enemy: number, ours: number, struck: boolean, why: string, comes = 0, held = 0, fails?: { failsIn: number; pool: number }): void => {
    const log = (m.counterLog ??= []);
    const was = [...log].reverse().find((x) => x.stretch === sid);
    if (was && was.struck === struck && was.why === why) return;
    log.push({ at: inp.now, stretch: sid, enemy: Math.round(enemy), ours: Math.round(ours), comes: Math.round(comes), held: Math.round(held), ...(fails ? { failsIn: Math.round(fails.failsIn), pool: Math.round(fails.pool) } : {}), struck, why });
    if (log.length > 16) log.shift();
  };
  const sights = [...(inp.entered ?? [])].filter((x) => !!entered[x.stretch]).sort((p, q) => q.stand - p.stand || p.stretch - q.stretch);
  const onWayTo = new Map(sights.map((x) => [x.stretch, fit.filter((g) => !!entered[x.stretch].by?.includes(g.id) && m.given[g.id] === `counter:${x.stretch}`)]));
  // (who is on his way belongs to his ground: nobody new is given them)
  for (const gs of onWayTo.values()) for (const g of gs) strikes.add(g.id);
  // (THE SAME SUM BEFORE IT BEGINS AND WHILE IT GOES: who stands on the ground, or on the way of those who go. Counted only for those under way, a blow was
  // struck and given up again within a second, twenty times over; counted for none, eight groups stood 250 s before a front that had passed the ground)
  const metBy = (x: EnteredSight, ids: readonly number[]): EnteredSight => {
    const gs = ids.map((id) => fit.find((g) => g.id === id)!);
    if (!x.way || gs.length === 0) return x;
    return { ...x, stand: Math.max(x.stand, x.way({ x: gs.reduce((n, g) => n + g.centre.x, 0) / gs.length, z: gs.reduce((n, g) => n + g.centre.z, 0) / gs.length })) };
  };
  for (const x0 of [...sights].sort((p, q) => (onWayTo.get(q.stretch)!.length > 0 ? 1 : 0) - (onWayTo.get(p.stretch)!.length > 0 ? 1 : 0))) {
    let x = metBy(x0, onWayTo.get(x0.stretch)!.map((g) => g.id));
    const e = entered[x.stretch];
    const key = `counter:${x.stretch}`;
    const ours = handOf(onWayTo.get(x.stretch)!, x.pos);
    // (THE GROUND IS THE KEY: the stretch he came in at may have another number by now, and the cut may run behind him already. That gives nothing up)
    const st = byStretch.get(x.stretch) ?? at(mid(e.area)) ?? undefined;
    const held = holdersAt(st).map((g) => ({ id: g.id, worth: w(g) }));
    const stopped = stuck(ours, key, x.stand, sumOf(held));
    if (ours.length > 0 && !stopped) {
      // (more of him came than they can stand against: who is free and soon enough goes after them, else it is over)
      const by = strikeBy(x, ours, FORCE.loseRatio, minRatio, held) ? ours.map((g) => g.id) : strikeBy(x, [...ours.map((g) => ({ ...g, t: 0 })), ...poolAt(x.pos, st ?? null, x.front)], FORCE.loseRatio, minRatio, held);
      if (by) { e.by = [...new Set([...ours.map((g) => g.id), ...by])]; send(key, e.by); continue; }
    }
    if (stopped) e.failed = sumOf(ours);
    for (const g of ours) strikes.delete(g.id);
    delete e.by;
    let pool: Hand[] = [];
    let by: number[] | null = null;
    let miss: Miss = { t: 0, his: x.stand, ours: 0, later: false, near: 0 };
    const strike = (y: EnteredSight): number[] | null => strikeBy(y, pool, minRatio, minRatio, held, (miss = { t: 0, his: y.stand, ours: 0, later: false, near: 0 })); // (each attempt names its own failure)
    // (more on their way than on the ground: as many as pay that; who joins may have another way, so it is asked until those who go are enough)
    // (Those in hand first, as far as the share; then an attack's that has not gone in. Everybody free beyond the share as well was tried: an attack was
    // under way in half of the looks, 46 - 53 %, instead of three quarters)
    // (Only ground entered SINCE the attack was chosen takes from it: what was open then was paid first, and the attack chosen from what was left. Else it
    // was chosen in one look and undone in the next)
    if (!stopped) for (const wish of wished.length > 0 && e.at > m.op!.since ? [false, true] : [false]) {
      pool = [...poolAt(x.pos, st ?? null, x.front), ...(wish ? wishedAt(x.pos) : [])];
      let y = x0;
      by = strike(y);
      for (let more = by && metBy(x0, by); by && more && more.stand > y.stand; more = by && metBy(x0, by)) { y = more; by = strike(y); }
      x = y;
      if (by) break;
    }
    const force = sumOf(by ? pool.filter((g) => by.includes(g.id)) : pool);
    if (by && (x.stand <= 0 || force * FORCE.againShare > (e.failed ?? 0))) {
      e.by = by;
      send(key, by);
      logged(x.stretch, x.stand, force, true, x.stand > 0 ? 'struck' : 'nobody stands on it: walked into', sumOf(x.comes), sumOf(held));
      continue;
    }
    unpaid ??= st;
    // (NAMED BY WHAT FAILS: his standing on it beside all of ours who could be sent read as if 720 had beaten 12,653; it was the 5,000 behind them, there before ours)
    const why = stopped ? 'the blow was blocked' : by ? 'no more than what failed before' : miss.later ? 'outweighed by who still comes' : x.stand > x0.stand ? 'outweighed by who stands on the way' : 'outweighed';
    const [his, can] = stopped || by ? [x.stand, force] : [miss.his, miss.ours];
    const fails = stopped || by ? undefined : { failsIn: miss.t, pool: force };
    // (THE LINE IS WEIGHED AGAINST WHO STANDS ON IT, not against who stands on the way of those who would strike: holders worth 3,067 left the ground to 1,720)
    if (st && sumOf(held) < x0.stand * FORCE.loseRatio && !inp.prefer?.stretches?.includes(st.id)) {
      // (WHERE THE LINE IS HELD NOW, given up once or not. He who came in at the second line as well has entered THAT, and was taken for one who stands before
      // it: opened and given up again at every look)
      const lies = fell[st.id] ?? st.area;
      const behindIt = (mid(lies).x - mid(e.area).x) * Math.cos(e.facing) + (mid(lies).z - mid(e.area).z) * Math.sin(e.facing) <= -e.area.depthM;
      const to = behindIt ? undefined : back(lies, st.facing);
      if (to) fell[st.id] = to;
      if (to || behindIt) { delete entered[x.stretch]; logged(x.stretch, his, can, false, `${why}: ${to ? 'the line goes back behind it' : 'the line stays behind it'}`, sumOf(x.comes), sumOf(held), fails); continue; }
    }
    logged(x.stretch, his, can, false, `${why}: held`, sumOf(x.comes), sumOf(held), fails);
  }
  // (THE RELIEF of a cut group is priced in the same way, the cut group itself counted: it fights from within)
  const relief = inp.relief ?? null;
  if (relief) {
    const cut = groups.find((g) => g.id === relief.of);
    const inside: Hand[] = cut ? [{ id: cut.id, t: 0, worth: w(cut) || 0 }] : [];
    const ours = handOf(fit.filter((g) => m.given[g.id] === 'relief'), relief.pos);
    const his = { stand: relief.enemy, comes: [] };
    const on = ours.length > 0 && !!strikeBy(his, [...inside, ...ours], FORCE.loseRatio, minRatio);
    const by = (on ? ours.map((g) => g.id) : strikeBy(his, [...inside, ...ours, ...poolAt(relief.pos)], minRatio, minRatio) ?? []).filter((id) => id !== relief.of);
    if (by.length > 0) send('relief', by);
  }
  // THE LINE STRIKES TOO. Beside the one main effort those who hold a stretch go for the body that stands before them as soon as they outweigh it, by
  // `sallyRatio` (less than the main effort asks for: they go no farther than his first men), and who is in hand joins them. (Whom he can bring up is not weighed: they go no farther than his first men, and are home again when more come.) Nine tenths of an army stood in its trenches 200 m
  // before the enemy and watched, however weak he was there, until the main effort came to them. Where the main effort goes in they leave it to that; it goes on until the ground is empty,
  // they no longer outweigh him (`stay`, as for any attack that has gone in) or are needed: an entry into the line, a stance of defence.
  // WHERE NOBODY STANDS BEFORE A STRETCH the next place of his is gone for, by whom the line does not need, from anywhere behind it: nearly half of an army stood on quiet stretches while the main
  // effort had an eighth of it. WHO IS THE STRONGER BY FAR (`press`) calls from anywhere for every blow.
  const press = !!inp.style?.press;
  const sallies = (m.sallies ??= {});
  const repelled = (m.repelled ??= {});
  for (const k of Object.keys(sallies).map(Number)) {
    const s = sallies[k];
    const key = `sally:${k}`;
    const ours = fit.filter((g) => m.given[g.id] === key && !strikes.has(g.id));
    const goes = ours.filter((g) => sOf(g, key) !== 'blocked');
    const foe = inp.stands?.(s.from, s.to) ?? 0;
    const own = goes.reduce((n, g) => n + w(g), 0);
    // (A PLACE IS TAKEN BY FOOT. When a main effort ends, whoever is not in a fight yet is free for the next one; if none can be paid, they go on: the line stood still for as long as that lasted, half of the late war)
    if (s.place !== undefined && (!goes.some((g) => g.kind === 'infantry') || (!m.op && !m.still && !goes.some((g) => g.state === 'engaged')))) { if (ours.length > goes.length) repelled[k] = { own: ours.reduce((n, g) => n + w(g), 0), foe: 0, place: s.place }; delete sallies[k]; continue; }
    if (byStretch.has(k) && goes.length > 0 && (s.place !== undefined ? !!inp.hisPlace?.(s.place) : foe > 0) && !inp.noAttack && own >= foe * (inp.style?.stay ?? FORCE.loseRatio)) { s.by = ours.map((g) => g.id); send(key, s.by); continue; }
    if (foe > 0 && ours.length > 0 && !inp.noAttack) repelled[k] = { own: ours.reduce((n, g) => n + w(g), 0), foe };
    delete sallies[k];
  }
  for (const k of Object.keys(repelled).map(Number)) if (!byStretch.has(k)) delete repelled[k];
  if (!inp.noAttack && (m.op || m.still) && !opening) for (const b of inp.before ?? []) {
    const st = byStretch.get(b.stretch);
    if (!st || sallies[b.stretch] || entered[b.stretch] || inp.prefer?.stretches?.includes(b.stretch)) continue;
    if (m.op && entriesOf(m.op.option).some((e) => e && (e === st || beside(e.area, st.area)))) continue; // (there the main effort goes in)
    const foe = inp.stands!(b.from, b.pos);
    // (one body for one place, and none for the one the main effort goes for)
    if (b.place !== undefined && ((m.op && [m.op.option.axis, m.op.option.axis2].some((ax) => ax && dist(ax[ax.length - 1], b.pos) <= FORCE.pinM)) || Object.values(sallies).some((s) => dist(s.to, b.pos) <= FORCE.pinM))) continue;
    // (where it was thrown back, or stopped, it takes clearly better odds than it had then)
    const was = repelled[b.stretch];
    const least = Math.max(b.place !== undefined ? meanGroup - slack : 0, was && was.place !== undefined && was.place === b.place ? was.own / FORCE.againShare : 0, foe * Math.max(Math.min(minRatio, FORCE.sallyRatio * (inp.style?.ratio ?? 1)), was && was.foe > 0 ? was.own / was.foe / FORCE.againShare : 0));
    const by: number[] = [];
    let own = 0;
    const armour = (id: number): boolean => fit.find((x) => x.id === id)!.kind === 'armour';
    // (who is soonest there, and nobody from farther than a reserve stands behind the corridor of an effort: called from anywhere, two thirds of those who struck were on the march)
    // (who leaves for a place of his no longer stands before his own stretch: only what the line does not need goes there, foot first)
    const foot = (h: Hand): number => (b.place !== undefined && armour(h.id) ? 1 : 0);
    watcherOf.clear();
    for (const h of poolAt(b.pos, b.place !== undefined ? null : st, 0, press || b.place !== undefined).sort((p, q) => foot(p) - foot(q) || p.t - q.t || p.id - q.id)) {
      // (AND A GROUP OF TANKS GOES ALONG FOR A PLACE where one is to be had: of foot alone there was mostly enough, and the tanks stayed on the quiet line)
      if (own >= least && (b.place === undefined || by.some(armour))) break;
      if (own >= least && !armour(h.id)) continue;
      if (h.t > inTime(press || b.place !== undefined ? FORCE.pressReachM : FORCE.corridorM + FORCE.reserveM)) continue;
      const g = fit.find((x) => x.id === h.id)!;
      if (g.state === 'blocked' || (inp.way && !inp.way(g, { a: b.pos, b: b.pos, depthM: 150 }))) continue;
      // (the last one in hand stays, or somebody from behind the main effort would have to take his place)
      if (b.place !== undefined && !(m.given[g.id] ?? '').startsWith('hold:') && !fit.some((x) => x !== g && m.given[x.id] === 'reserve' && !strikes.has(x.id) && !by.includes(x.id))) continue;
      by.push(g.id);
      own += h.worth;
    }
    if ((foe <= 0 && b.place === undefined) || own < least || (b.place !== undefined && !by.some((id) => fit.find((x) => x.id === id)!.kind === 'infantry'))) continue;
    delete repelled[b.stretch];
    sallies[b.stretch] = { by, from: { ...b.from }, to: { ...b.pos }, at: inp.now, ...(b.place !== undefined ? { place: b.place } : {}), watch: by.map((id) => watcherOf.get(id)).filter((id): id is number => id !== undefined), hand: by.filter((id) => !(m.given[id] ?? '').startsWith('hold:')) };
    send(`sally:${b.stretch}`, by);
  }
  /** What those of the line who strike on their own ground hold there meanwhile: its floor and its hold are met by them as far as they go. */
  const ownHold = new Map<number, number>();
  for (const [key, by] of striking) {
    if (key.startsWith('sally:') && sallies[Number(key.slice(6))]?.place !== undefined) continue; // (they are gone from it)
    const st = key.startsWith('counter:') || key.startsWith('sally:') ? byStretch.get(Number(key.slice(key.indexOf(':') + 1))) : undefined;
    if (st) ownHold.set(st.id, fit.reduce((n, g) => n + (by.includes(g.id) && at(m.own?.mids[g.id] ?? g.centre) === st ? w(g) : 0), 0));
  }
  const floorOf = (s: Stretch): number => Math.max(0, s.floor - (ownHold.get(s.id) ?? 0));
  const holdOf = (s: Stretch): number => Math.max(0, s.hold - (ownHold.get(s.id) ?? 0));
  // (AN ATTACK THAT GAVE UP GROUPS goes on with its least, and is off below it. That teaches nothing about its objective)
  if (m.op && wished.some((g) => strikes.has(g.id))) {
    const o = m.op;
    const left = entriesOf(o.option).map((_, k) => wished.reduce((n, g) => n + (ofOp(m.given[g.id] ?? '', 'attack', o.option.id) && (m.given[g.id] ?? '').split(':')[2] === `${k}` && !strikes.has(g.id) ? w(g) : 0), 0)
      + fit.reduce((n, g) => n + (!wished.includes(g) && (m.given[g.id] ?? '').startsWith(`attack:${o.option.id}:${k}`) ? w(g) : 0), 0));
    if (o.first) o.first = o.first.map((xs) => xs.filter((id) => !strikes.has(id)));
    if (o.force !== undefined) o.force = left.reduce((n, v) => n + v, 0);
    if (left.some((v, k) => v < armLeast(o.option, k))) end('line', false);
    // (WHO STRIKES IS WRITTEN DOWN AT ONCE: when the attack chosen next is not found its first echelon, the whole table is made again. Those who strike were
    // then of no attack any more and not in hand, so the same blow could not be paid: the line went back, and they were in the next attack. Six
    // stretches were given up in six seconds)
    for (const [key, by] of striking) for (const g of wished) if (by.includes(g.id)) m.given[g.id] = key;
  }
  // THE GOAL OF THE WAR stays until an event ends it (goalOver); the next one is chosen at the same look. The player's own replaces it.
  const goalOwn = total - inHandWant(0) - stretches.reduce((n, s) => n + Math.max(0, floorOf(s) - slack), 0);
  const goalLog = (what: string): void => { (m.goalLog ??= []).push({ at: inp.now, n: m.goal!.n, enemy: m.goal!.enemy, kind: m.goal!.kind, id: m.goal!.id, what }); while (m.goalLog.length > 16) m.goalLog.shift(); };
  const setGoal = (o: GoalOffer, byPlayer: boolean): void => {
    const n = (m.goalN = (m.goalN ?? 0) + 1);
    // (who stood ready for the last one stands ready for this)
    for (const k of Object.keys(m.given).map(Number)) if (m.given[k].startsWith('goal:')) m.given[k] = `goal:${n}`;
    m.goal = { ...o, n, since: inp.now, chosenOn: { own: goalOwn, dearest: dearest(o.legs, meanGroup) }, ...(byPlayer ? { byPlayer } : {}), ...(m.goal?.stand ? { stand: m.goal.stand } : {}) };
    goalLog(byPlayer ? 'the player' : 'chosen');
  };
  const goalStand = m.goal?.stand;
  if (m.goal && m.goal.byPlayer && !inp.goalOrder) { goalLog('taken back'); delete m.goal; }
  if (m.goal && !(m.goal.byPlayer && inp.goalOrder?.id !== m.goal.id)) { const why = goalOver(m.goal, inp.goal ?? 'stands', total, FORCE.loseRatio, meanGroup); if (why) { goalLog(why); delete m.goal; } }
  if (inp.goalOrder && (m.goal?.id !== inp.goalOrder.id || !m.goal.byPlayer)) setGoal(inp.goalOrder, true);
  else if (!m.goal && !m.op && !inp.noAttack && !opening && inp.goals) { const o = chooseGoal(inp.goals(), goalOwn, effortRatio, meanGroup); if (o) setGoal(o, false); }
  if (m.goal && goalStand && !m.goal.stand) m.goal.stand = goalStand;
  /** What follows an effort: enough for the leg after it (for the leg itself, when the effort goes for those who stand on it); after the last leg, a share of the first echelon. */
  const followers = (o: OpOption, first: number, leg: number | undefined): number => {
    const legs = (m.goal?.legs ?? []).filter((l) => !l.walk);
    const i = legs.findIndex((l) => l.id === leg);
    const next = i < 0 ? undefined : legs[leg === o.id ? i + 1 : i];
    return next ? Math.max(slack + 1, legPrice(next, meanGroup) * effortRatio) : first * FORCE.echelonShare;
  };
  if (!m.op && inp.noAttack) idle = 'directive';
  else if (!m.op && opening && inp.prefer?.option === undefined) idle = 'opening';
  else if (!m.op) {
    // what the force can carry: everything but the floors of the other stretches
    // (… and the reserve, and what the attacked stretches hold above their floors)
    const sentW = fit.reduce((n, g) => n + ((m.given[g.id] ?? '').startsWith('meet:') ? w(g) : 0), 0); // (who is sent to a race is there until it is over: of the share)
    const struckW = fit.reduce((n, g) => n + (strikes.has(g.id) && !(m.given[g.id] ?? '').startsWith('meet:') ? w(g) : 0), 0);
    const bound = sentW + struckW + inHandWant(sentW) + stretches.reduce((n, s) => n + ((s.attacked ?? s.threat >= 2) ? Math.max(0, holdOf(s) - floorOf(s)) : 0), 0);
    const can = (o: OpOption): number => { const e = entriesOf(o); return total - bound - stretches.reduce((n, s) => n + (e.includes(s) ? 0 : Math.max(0, floorOf(s) - slack)), 0); };
    // WHAT SERVES THE GOAL: its next leg, or a blow at those who stand on that leg (by what is known, most of whom it meets stand there).
    const leg = legNow(m.goal);
    // (AN ENCIRCLEMENT serves from twice as far: who is destroyed beside the way no longer stands in its flank. Asked to lie on the way itself, most pincers of the
    // later war were dropped for the next leg)
    const servesNow = (o: OpOption): boolean => !!leg && (o.id === leg.id || (o.kind === 'envelop' && toSeg(o.pocket ?? o.entry, { a: leg.from, b: leg.to, depthM: 0 }) <= FORCE.corridorM * 2) || (!!inp.common && !!o.ground && inp.common(waysOf(o, false), [[leg.from, leg.to]]) * 2 >= Math.max(1, o.axisEnemy ?? o.enemy)));
    const served = new Map<OpOption, boolean>();
    const serves = (o: OpOption): boolean => { let s = served.get(o); if (s === undefined) served.set(o, s = servesNow(o)); return s; };
    // AN OPERATION IS CHOSEN AS A WHOLE: first echelon, second, and a group on each shoulder. One that can only be paid without the second
    // is chosen after those: how far it goes is judged when the ground before its entry is taken.
    const whole = (o: OpOption): number => (o.kind === 'envelop' ? least(o) : least(o) + followers(o, least(o), serves(o) ? leg?.id : undefined) + (o.ground ? 2 * (slack + 1) : 0));
    const full = (o: OpOption): boolean => can(o) >= whole(o);
    const forced = (o: OpOption): boolean => !!inp.prefer?.force && inp.prefer.option === o.id;
    const least = (o: OpOption): number => Math.max(taught(o), entriesOf(o).reduce((n, _, k) => n + armLeast(o, k), 0));
    // (where the first echelon could not, not again against as much: an event, not a time)
    const fresh = (o: OpOption): boolean => taught(o) <= 0 || can(o) >= least(o);
    // WHO CAN BE THERE, AND WHEN. Among the options that can be paid, an effort grows out of where our mass stands: the
    // groups that may leave where they are (the line's beyond its floors, an attacked stretch's beyond its hold, the
    // reserve's beyond its share; nobody who takes ground or strikes) are counted in the order they arrive, from where they
    // are now, standing or marching, until they outweigh what stands at the entry. That time counts against the option as
    // way does, and those who are there first are its first echelon. (Tried and dropped, 600 s wars, seeds 3 and 7: REFUSING an
    // option whose mass is overtaken by what the enemy raises meanwhile. Operations ran 50 and 47 % of the time instead of 71
    // and 87 %, and who is not in an operation marches along the line.)
    const hotIds = new Set(stretches.filter((s) => s.attacked ?? s.threat >= 2).map((s) => `hold:${s.id}`));
    const arrival = new Map<number, { at: number; by: number[]; /** A pincer: whose arm each of them is. */ arm?: Record<number, number> } | null>();
    const comeTogether = (o: OpOption): { at: number; by: number[]; arm?: Record<number, number> } | null => {
      if (arrival.has(o.id)) return arrival.get(o.id) ?? null;
      // (THE SHARE IS KEPT BACK FROM THE WHOLE FORCE, not only from whoever stands in reserve already: with those out at a race nobody was kept back, the
      // first echelon took up to 84 % of the force, and the side had nobody in hand for as long as it lasted. Who stands in reserve first, then the farthest)
      const kept = (g: BattleGroup): boolean => m.given[g.id] === 'reserve';
      let back = fit.length >= FORCE.reserveFrom && !forced(o) ? inHandWant(sentW) : 0;
      const stays = new Set<number>();
      for (const g of fit.filter((x) => !strikes.has(x.id) && (kept(x) || (x.state !== 'engaged' && !/^(take|counter|sally|relief|escort|meet)/.test(m.given[x.id] ?? '')))).sort((p, q) => (kept(q) ? 1 : 0) - (kept(p) ? 1 : 0) || arrive(q, o.entry) - arrive(p, o.entry) || p.id - q.id)) { if (back <= slack) break; stays.add(g.id); back -= w(g); }
      // (who takes ground goes on taking it; the line gives what is beyond the floors of the stretches that stay)
      const e = entriesOf(o);
      const floors = stretches.reduce((n, s) => n + (e.includes(s) ? 0 : floorOf(s)), 0);
      const given = (g: BattleGroup): string => m.given[g.id] ?? '';
      const has = new Map<string, number>(); // what each attacked stretch has, and under '' the quiet line
      for (const g of fit) if (given(g).startsWith('hold:') && !strikes.has(g.id)) { const k = hotIds.has(given(g)) ? given(g) : ''; has.set(k, (has.get(k) ?? 0) + w(g)); }
      const line = fit.filter((g) => !stays.has(g.id) && !strikes.has(g.id) && comes(g, o) && !/^(take|counter|sally|relief|escort|meet)/.test(given(g)) && !(o.armour && g.kind === 'infantry' && !((g.have?.at_gun ?? 0) > 0)))
        .map((g) => ({ g, t: Math.min(arrive(g, o.entry), o.entry2 ? arrive(g, o.entry2) : Infinity) + (g.state === 'engaged' ? inTime(FORCE.engagedCostM) : 0) })).sort((p, q) => p.t - q.t || p.g.id - q.g.id)
        .filter(({ g }) => {
          if (!given(g).startsWith('hold:')) return true;
          const k = hotIds.has(given(g)) ? given(g) : '';
          const left1 = has.get(k)! - w(g);
          if (left1 < (k === '' ? floors : stretches.find((s) => `hold:${s.id}` === k)!.hold) - 1e-9) return false;
          has.set(k, left1);
          return true;
        });
      const cross = inTime(o.axis.slice(1).reduce((n, p, i) => n + dist(o.axis[i], p), 0));
      let got = 0;
      let res: ReturnType<typeof comeTogether> = null;
      if (o.kind === 'envelop') {
        // (TWO FIRST ECHELONS: of those an arm still wants for its least or its foot, the one who is soonest at that arm, whichever arm that is; then,
        // as for a single effort, who comes up before they are through strengthens the weaker of the two)
        const ins = [o.entry, o.entry2!];
        const arm: Record<number, number> = {};
        const at2 = [0, 0];
        const foot = [false, false];
        const left = line.map(({ g }) => ({ g, t: ins.map((p) => arrive(g, p) + (g.state === 'engaged' ? inTime(FORCE.engagedCostM) : 0)) }));
        const short2 = (k: number): boolean => at2[k] < Math.max(armLeast(o, k), taught(o) / 2);
        const lacks = (k: number): boolean => short2(k) || (!foot[k] && needsFoot(o, k));
        /** The soonest at one of these arms (an arm that has its weight and no foot takes foot alone). */
        const soonest = (ks: number[], alsoTanks: boolean): { i: number; k: number } | null => {
          let best: { i: number; k: number } | null = null;
          for (const k of ks) left.forEach((x, i) => { if ((alsoTanks || short2(k) || x.g.kind === 'infantry') && (!best || x.t[k] < left[best.i].t[best.k])) best = { i, k }; });
          return best;
        };
        const send = ({ i, k }: { i: number; k: number }): void => { const [x] = left.splice(i, 1); arm[x.g.id] = k; at2[k] += w(x.g); got += w(x.g); foot[k] ||= x.g.kind === 'infantry'; };
        let last = 0;
        while (lacks(0) || lacks(1)) { const n = soonest([0, 1].filter(lacks), false); if (!n) break; last = Math.max(last, left[n.i].t[n.k]); send(n); }
        if (!lacks(0) && !lacks(1) && total - got >= short(floors)) {
          for (;;) {
            const k = at2[0] * enemyOf(o, 1) <= at2[1] * enemyOf(o, 0) ? 0 : 1;
            const n = soonest([k], true);
            if (!n || left[n.i].t[k] > last + cross || at2[k] >= enemyOf(o, k) * ratio * mul(o) - slack || total - got - w(left[n.i].g) < short(floors)) break;
            send(n);
          }
          res = { at: last, by: Object.keys(arm).map(Number), arm };
        }
        arrival.set(o.id, res);
        return res;
      }
      for (let i = 0; i < line.length && !res; i++) {
        got += w(line[i].g);
        // (tanks do not go in alone against somebody: they wait for the first group of foot that can come)
        if (got < least(o) || (needsFoot(o, 0) && line.some((x) => x.g.kind === 'infantry') && !line.slice(0, i + 1).some((x) => x.g.kind === 'infantry'))) continue;
        // (AND WHO IS LEFT HOLDS THE LINE: counted in whole groups. Each stretch's floor alone may be less than the slack, and an army of two
        // groups went with both and left a single squad before a kilometre)
        if (total - got < short(floors)) break;
        // (… and who comes up before the first echelon is through strengthens it, up to its full superiority; what follows is the second)
        const by = line.slice(0, i + 1).map((x) => x.g.id);
        for (const x of line.slice(i + 1)) { if (x.t > line[i].t + cross || got >= Math.max(taught(o), enemyOf(o, 0) * ratio * mul(o)) - slack || total - got - w(x.g) < short(floors)) break; got += w(x.g); by.push(x.g.id); }
        res = { at: line[i].t, by };
      }
      arrival.set(o.id, res);
      return res;
    };
    /** Metres of way, the options' one measure: the way and price of the objective, and the way the mass has to come first. */
    // (not enough of them for it, others have to be taken from their places first: as late as the last of all)
    // (among the smaller blows: the body that is the most of what stands round it, then the nearer)
    // (强制执行: the option the player insists on is begun under the minimum too, with what stands above the floors)
    const forcedId = inp.prefer?.force ? inp.prefer.option : undefined;
    // (a smaller blow is not struck twice at the same ground, however well it could be paid: it IS that ground. The body gone from
    // there, by its own event, it may be struck when it comes again)
    for (const [id, g] of Object.entries(m.takenAt ?? {})) if (g.forward && !inp.options.some((o) => o.id === Number(id))) delete m.takenAt![Number(id)];
    // (nobody goes into ground that a look is on its way to)
    const blind = (o: OpOption): boolean => !!leg && o.id === leg.id && !leg.seen && !leg.lost && !m.goal!.byPlayer && m.goal!.look?.leg === leg.id && m.goal!.look.unit !== undefined;
    // (LEG BY LEG: what the goal is, is gone for when it is its own leg's turn, not past the legs before it)
    const early = (o: OpOption): boolean => o.id === m.goal?.id && !!leg && leg.id !== o.id && !forced(o);
    const again = (o: OpOption): boolean => { if (serves(o) && !o.forward) return false; const g = m.takenAt?.[o.id]; return !!g && !!o.ground && dist(g, o.ground) <= FORCE.attackDepthM && !forced(o) && (!!o.forward || !full(o)); };
    const payable = inp.options.filter((o) => sound(o) && !again(o) && !blind(o) && !early(o) && ((o.id === forcedId && can(o) > 0) || (fresh(o) && can(o) >= least(o))));
    // (A FILTER, NOT A BONUS: while anything that serves the goal can be paid, nothing else is looked at. When nothing can, this one choice is open and the goal stays)
    const ok = payable.some((o) => serves(o) || o.id === inp.prefer?.option) ? payable.filter((o) => serves(o) || o.id === inp.prefer?.option) : payable;
    // (by worth, whatever its shape; then by number)
    // (the direction the player named goes before all of it)
    const named = inp.prefer?.option;
    const rates = new Map<number, number>();
    const rated = (o: OpOption): number => { let r = rates.get(o.id); if (r === undefined) rates.set(o.id, r = rate(o)); return r; };
    const march = new Map(ok.map((o) => [o.id, (comeTogether(o)?.at ?? Math.max(0, ...fit.map((g) => arrive(g, o.entry)))) * FORCE.footMps]));
    const rate = (o: OpOption): number => (o.forward ? (inp.blocks?.(o.id) ?? o.worth) * FORCE.postM : o.worth) - march.get(o.id)!;
    /** The most `rated` can come to: a smaller blow is worth 1 at the very most, and what it is worth has to be priced. */
    const most = (o: OpOption): number => (o.forward ? (inp.blocks ? 1 : o.worth) * FORCE.postM : o.worth) - march.get(o.id)!;
    const rank = (p: OpOption, q: OpOption): number => (q.id === named ? 1 : 0) - (p.id === named ? 1 : 0) || (p.forward ? 1 : 0) - (q.forward ? 1 : 0) || (full(q) ? 1 : 0) - (full(p) ? 1 : 0);
    ok.sort((p, q) => rank(p, q) || most(q) - most(p) || p.id - q.id);
    // (only the first place counts: who cannot come before the best so far is not priced)
    let best = ok[0];
    for (const o of ok.slice(1)) {
      if (rank(ok[0], o) !== 0 || most(o) < rated(best)) break;
      if (rated(o) > rated(best) || (rated(o) === rated(best) && o.id < best.id)) best = o;
    }
    for (const o of inp.options) if (!ok.includes(o)) refused.push(`#${o.id} ${!sound(o) ? 'unsound' : payable.includes(o) ? 'does not serve the goal' : blind(o) ? 'a look is on its way there' : early(o) ? 'the legs before it are not taken' : again(o) ? 'the ground before the entry was taken, and there is no force to go on from it' : !fresh(o) ? m.failed[o.id] === undefined || m.failedForce?.[o.id] === undefined ? `through those who stopped another: needs ${Math.round(least(o))} of ${Math.round(can(o))}` : `failed with ${Math.round(m.failedForce?.[o.id] ?? 0)} against ${Math.round(m.failed[o.id])}, now ${Math.round(allEnemy(o))}` : can(o) < least(o) ? `needs ${Math.round(least(o))} of ${Math.round(can(o))} above the floors` : `nobody can be there together in time: ${Math.round(least(o))} wanted`}`);
    const c0 = ok.length > 0 && !forced(best) ? comeTogether(best) : null;
    for (const id of c0?.by ?? []) picked.set(id, c0!.arm?.[id] ?? 0);
    if (ok.length > 0) m.op = { option: best, phase: 'assault', since: inp.now, ...(best.kind === 'single' && !best.ground ? { through: true } : {}), ...(leg && serves(best) ? { leg: leg.id } : {}) };
    else idle = inp.options.length === 0 ? 'none offered' : 'no force';
  }

  // the needs
  const holds: Need[] = [];
  const op = m.op;
  // A GENERAL ATTACK, ORDERED BY THE PLAYER (强制执行): everything that the floors do not need goes, as the first echelon or behind it. No
  // reserve is kept back; an effort already under way there gets them too, as long as it is not through its entry.
  // (It lasts as long as the effort. Insisting on one that is through, or twice, is the player's word that it is not to be broken off, and moves nobody.)
  if (op && op.phase === 'assault' && inp.prefer?.force && inp.prefer.option === op.option.id && (op.since === inp.now || !op.through)) { if (!op.general && op.first && op.option.kind === 'single') op.fed = true; op.general = true; }
  const general = !!op?.general && op.phase === 'assault';
  const entryS = op ? entriesOf(op.option) : [];
  const entries = entryS.filter((s): s is Stretch => !!s);
  const assault = !!op && op.phase === 'assault';

  for (const g of fit) {
    const key = m.given[g.id] ?? '';
    if (!key.startsWith('hold:') || g.reason !== 'reason.group.fellBack' || sOf(g, key) === 'moving') continue;
    // (WHAT IT LEFT IS ITS OWN SECTOR, whatever row it is counted in: the stretches whose middle lies on it, or else the one it lies in)
    const rec = m.on?.[g.id];
    const was = rec && m.tasks[rec.part];
    const row = byStretch.get(Number(key.slice(5)));
    const sector: Area | null = was && dist(was.a, was.b) > 1 ? { a: was.a, b: was.b, depthM: 0 } : null;
    const c = sector ? mid(sector) : null;
    const nearest = c ? at(c) : null;
    /** Does `p` lie on the sector, between its two ends? */
    const onIt = (p: V2, depthM: number): boolean => { const len = dist(sector!.a, sector!.b); const t = ((p.x - sector!.a.x) * (sector!.b.x - sector!.a.x) + (p.z - sector!.a.z) * (sector!.b.z - sector!.a.z)) / (len * len); return t >= 0 && t <= 1 && toSeg(p, sector!) <= depthM; };
    const left = sector && row && row.id >= 0 ? stretches.filter((s) => s.id >= 0 && !fell[s.id] && onIt(mid(s.area), s.area.depthM)) : [];
    if (left.length === 0) { const st = nearest && row && row.id >= 0 ? nearest : row; if (st && !fell[st.id]) left.push(st); }
    for (const st of left) { const b = back(st.area, st.facing); if (b) fell[st.id] = b; }
    // (it is counted where it stands: the stretch it fell back from is a row of its own now)
    if (left.length > 0) { const own = c ? [...left].sort((p, q) => dist(mid(p.area), c) - dist(mid(q.area), c) || p.id - q.id)[0] : left[0]; m.given[g.id] = `hold:${own.id}`; if (rec) rec.key = m.given[g.id]; }
  }
  for (const k of Object.keys(fell).map(Number)) { const st = byStretch.get(k); if (!st || (dist(st.area.a, fell[k].a) <= FORCE.sameAreaM && dist(st.area.b, fell[k].b) <= FORCE.sameAreaM)) delete fell[k]; }
  // ONE ROW FOR A RUN OF QUIET STRETCHES. Adjacent stretches that want only their floor, in the same state (quiet,
  // or threatened), that lie in one line (the joint no farther off the chord than the ground is deep) are ONE row of
  // the table, the floors added: what the line asks for there. An attacked stretch, a shoulder, the home, the stretch
  // of a break-in or of a fallback, and the entry of the operation with the stretches beside it stay rows of their
  // own. (A row says how much of the force the line gets; where each group stands is its sector, below.)
  const runLead = new Map<number, number>();
  const runOf = new Map<number, number[]>();
  const rows: Stretch[] = [];
  {
    const cls = (s: Stretch): number => (s.threatened ? 1 : 0);
    const ent = entries.filter((e): e is Stretch => !!e);
    const nearEnd = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
    const own = (s: Stretch): boolean => s.id < 0 || (s.attacked ?? s.threat >= 2) || !!s.shoulder || !!fell[s.id] || !!entered[s.id] || s.hold > s.floor + 1e-9 || dist(s.area.a, s.area.b) < 1 || ent.some((e) => e === s || nearEnd(e.area, s.area));
    const used = new Set<number>();
    for (const s of stretches) {
      if (used.has(s.id)) continue;
      used.add(s.id);
      if (own(s)) { rows.push(s); continue; }
      let a = s.area.a, b = s.area.b;
      const idsRun = [s.id];
      let floor = s.floor, enemy = s.enemy, depth = s.area.depthM;
      for (;;) {
        let ja = false;
        const t = stretches.find((x) => {
          if (used.has(x.id) || own(x) || cls(x) !== cls(s)) return false;
          // (it joins at one end, and the new chord passes the joint within the depth of the ground)
          for (const [end, far, atA] of [[a, b, true], [b, a, false]] as const) for (const [j, o] of [[x.area.a, x.area.b], [x.area.b, x.area.a]] as const) {
            if (dist(end, j) <= FORCE.besideM && toSeg(end, { a: far, b: o, depthM: 0 }) <= Math.min(depth, x.area.depthM) && dist(far, o) > dist(far, end)) { ja = atA; return true; }
          }
          return false;
        });
        if (!t) break;
        used.add(t.id);
        idsRun.push(t.id);
        const end = ja ? a : b;
        const o = dist(end, t.area.a) <= dist(end, t.area.b) ? t.area.b : t.area.a;
        if (ja) a = o; else b = o;
        floor += t.floor; enemy += t.enemy; depth = Math.max(depth, t.area.depthM);
      }
      for (const id of idsRun) runLead.set(id, s.id);
      if (idsRun.length > 1) runOf.set(s.id, idsRun);
      rows.push(idsRun.length === 1 ? s : { ...s, area: { a: { ...a }, b: { ...b }, depthM: depth }, floor, hold: floor, enemy });
    }
  }
  for (const s0 of rows) {
    const s = fell[s0.id] ? { ...s0, area: fell[s0.id] } : s0;
    if (assault && entries.some((e) => e?.id === s0.id)) continue; // (the entry stretch is held by the effort that goes through it)
    const hot = s.attacked ?? s.threat >= 2;
    holds.push(need({ key: `hold:${s.id}`, kind: 'hold', area: s.area, facing: s.facing, want: Math.max(holdOf(s), floorOf(s)), floor: floorOf(s), level: hot ? 2 : 1, stretch: s.id, hot, why: s.shoulder ? 'plan.shoulder' : 'plan.hold', fallback: back(s.area, s.facing), ...(hot || s.shoulder || (s.id < 0 && s.floor > 0) ? {} : { donor: 3 }) })); // (the command post gives nobody)
    // (WHO HOLDS HIM IN FRONT while the arms go round: whoever stands there already; a group when nobody would)
    if (s.shoulder || (assault && op?.option.pins?.some((id) => (runLead.get(id) ?? id) === s0.id))) { const h = holds[holds.length - 1]; h.want = Math.max(h.want, slack + 1); h.floor = Math.max(h.floor, slack + 1); }
  }
  const firstNeeds: Need[] = [];
  const blocks: Need[] = [];
  let second: Need | null = null;
  const shoulders: Need[] = [];
  /** What the second echelon fed into the first (decision c): a row of its own, so that the groups that hold where they were stopped keep their task. */
  const feeds: Need[] = [];
  let reduce: Need | null = null;
  if (op && assault) {
    const o = op.option;
    [o.axis, ...(o.kind === 'envelop' ? [o.axis2!] : [])].forEach((axis, k) => {
      firstNeeds.push(need({ key: `attack:${o.id}:${k}${op.through ? ':on' : ''}`, again: op.again ?? 0, kind: 'attack', area: op.areas?.[k] ?? (o.kind === 'single' && o.ground && !op.through ? { a: { ...o.ground }, b: { ...o.ground }, depthM: FORCE.attackDepthM } : objArea(axis)), facing: op.facings?.[k] ?? Math.atan2(axis[axis.length - 1].z - axis[0].z, axis[axis.length - 1].x - axis[0].x), fixed: !!op.first, axis, want: Math.max(general ? (total - stretches.reduce((x, s) => x + (entries.includes(s) ? 0 : s.floor), 0)) / (o.kind === 'envelop' ? 2 : 1) : 0, enemyOf(o, k) * ratio * mul(o), taught(o) / (o.kind === 'envelop' ? 2 : 1)), least: Math.max(armLeast(o, k), taught(o) / (o.kind === 'envelop' ? 2 : 1)), level: 2, opId: o.id, echelon: 0, armour: o.armour, why: 'plan.main' }));
    });
    // (once the entry is taken the second echelon's ground is the objective too: a new task, up the axis; it goes
    // with the first echelon's `go`, never before)
    const exKey = `exploit:${o.id}${op.through ? ':on' : ''}`;
    const exAt = op.through ? o.axis[o.axis.length - 1] : o.axis[0];
    firstNeeds.forEach((n, k) => {
      // (WHO WAS FED IN IS OF THE FIRST ECHELON and stays, stopped or not, until the effort ends. Put back when he was stopped, he stood in the second echelon as
      // one who had not been stopped, and was fed in again the next second: one group 30 times in half a minute)
      const key = `feed:${o.id}:${k}${op.through ? ':on' : ''}`;
      // (THE FOOT THAT TAKES THE PLACE: through its entry with no squad left in it, an effort is sent one group of foot. One of tanks stood `taken` in an empty town
      // for 13 minutes, the town never fell, and a side twice as strong as the other attacked nowhere else)
      const foot = !!op.through && o.kind === 'single' && !groups.some((g) => g.kind === 'infantry' && (m.given[g.id] === n.key || m.given[g.id] === key) && !out(g));
      if (!op.fed && !foot && !fit.some((g) => m.given[g.id] === key)) return;
      const live = groups.reduce((x, g) => x + ((m.given[g.id] === n.key || m.given[g.id] === key) && !out(g) && sOf(g, m.given[g.id]) !== 'blocked' ? w(g) : 0), 0);
      const fed = fit.reduce((x, g) => x + (m.given[g.id] === key ? w(g) : 0), 0);
      feeds.push(need({ ...n, key, fixed: false, ...(foot ? { foot, armour: false } : {}), want: fed + Math.max(foot ? slack + 1 : 0, op.fed ? n.want - live : 0), least: 0, got: 0, groups: [], why: 'plan.main.fed' }));
    });
    // THE SHOULDERS of the entry: the first echelon goes through on its own width; the enemy's line beside it is
    // cleared and held by one group each of the second echelon (an attack of echelon 1: it gathers behind the first,
    // passes up the axis and clears), from the look after the first echelon is fixed and for as long as the operation lasts.
    if (o.kind === 'single' && o.ground && !o.forward) {
      const fc = Math.atan2(o.axis[o.axis.length - 1].z - o.axis[0].z, o.axis[o.axis.length - 1].x - o.axis[0].x);
      for (const side of [-1, 1]) shoulders.push(need({ key: `shoulder:${o.id}:${side < 0 ? 'l' : 'r'}`, kind: 'attack', area: { a: { ...o.ground }, b: { ...o.ground }, depthM: FORCE.attackDepthM }, facing: fc, axis: [{ ...o.axis[0] }, { ...o.ground }], want: slack + 1, level: 1, opId: o.id, echelon: 1, go: false, donor: 2, why: 'plan.shoulder.entry' }));
    }
    if (o.kind === 'envelop' && op.ringAt === undefined && firstNeeds.every((n) => m.went[n.key])) op.ringAt = inp.now; // (the arms have gone)
    // (THE SECOND ECHELON IS FOR WHAT COMES NEXT: priced by the next leg of the goal. A smaller blow asks for none. But what is
    // free beyond the reserve's share stands behind IT, not at the capital: from there it feeds the first when that is stopped. Before, it
    // was all counted as reserve: up to 59 % of the force stood round the capital for minutes while three groups were stopped 600 m before it)
    second = need({ key: exKey, kind: 'exploit', area: { a: { ...exAt }, b: { ...exAt }, depthM: 250 }, facing: firstNeeds[0].facing, axis: o.axis, want: o.kind === 'envelop' || o.forward ? 0 : followers(o, firstNeeds[0].want, op.leg), level: 1, opId: o.id, echelon: 1, go: false, open: true, donor: 2, why: 'plan.second' });
    // (a siege: the ring round the objective is held while the storm goes in, by what is left after the line's threats)
    // (… and only once the entry is taken: nobody stands in a ring behind an enemy line that still holds)
    if (o.kind === 'single' && op.through) (o.ring ?? []).forEach((a, k) => blocks.push(need({ key: `block:${o.id}:${k}`, kind: 'block', area: a, facing: Math.atan2(o.axis[o.axis.length - 1].z - mid(a).z, o.axis[o.axis.length - 1].x - mid(a).x), want: slack + 1, level: 1, opId: o.id, why: 'plan.ring' })));
  } else if (op) {
    const o = op.option;
    const inside = o.pocket ?? o.axis[o.axis.length - 1];
    (o.ring ?? []).forEach((a, k) => blocks.push(need({ key: `block:${o.id}:${k}`, kind: 'block', area: a, facing: Math.atan2(inside.z - mid(a).z, inside.x - mid(a).x), want: ringWant(a), level: 2, opId: o.id, fixed: true, why: 'plan.block' })));
    // (THE CLEARING, the counter-attack and the relief empty the ground they go for: echelon 1, contracts.GroupTask.axis)
    const body = o.clearAt ?? inside;
    reduce = need({ key: `reduce:${o.id}`, kind: 'attack', area: { a: { ...body }, b: { ...body }, depthM: 300 }, facing: Math.atan2(body.z - o.axis[0].z, body.x - o.axis[0].x), axis: [o.axis[0], body], want: o.object !== undefined ? o.object * minRatio : enemyOf(o, 0) * ratio, level: 2, opId: o.id, echelon: 1, why: 'plan.reduce' });
  }
  // (A WAY OUT OF THE POCKET THAT NOBODY HOLDS: one group is sent to its gate, from the second echelon and what is free)
  if (op && op.option.kind === 'envelop' && inp.closed?.id === op.option.id && inp.closed.open) blocks.push(need({ key: `block:${op.option.id}:gate`, kind: 'block', area: inp.closed.open.area, facing: inp.closed.open.facing, want: slack + 1, level: 2, opId: op.option.id, why: 'plan.block.gate' }));
  // THE RESERVE AND THE RACES (stretchRace.ts): it stands behind the line where what it has left wins most of the stretches that are being lost,
  // and who wins a race is sent to it before he is inside. A break-in draws it first: behind the stretch he is in, where the blow starts
  // from or the new line stands. Where nothing is being lost it stays where it is.
  const drawn = unpaid; // (behind the ground that is still to be had back)
  /** How far behind a stretch a post may lie: as deep as the capital lies behind it, `reserveM` at most. */
  const deepOf = (sx: Stretch, a: Area): number => {
    const most = Math.min(FORCE.reserveM, roomM(mid(a), -Math.cos(sx.facing), -Math.sin(sx.facing))); // (and on the map)
    if (!inp.home) return most;
    const lies = (mid(a).x - inp.home.x) * Math.cos(sx.facing) + (mid(a).z - inp.home.z) * Math.sin(sx.facing);
    return lies > 0 ? Math.min(most, lies) : Math.min(most, sx.area.depthM);
  };
  // (behind the capital there is nothing, often not even the map: its reserve stands at it)
  // (… TOWARD THE CAPITAL, and not farther than it: straight back from a line that bends round a capital close behind it is the edge of
  // the map. Where the way to the capital does not lead behind the stretch, straight back)
  const postOf = (sx: Stretch, a: Area): V2 => {
    const c = mid(a);
    const deep = deepOf(sx, a);
    const straight = { x: c.x - Math.cos(sx.facing) * deep, z: c.z - Math.sin(sx.facing) * deep };
    if (!inp.home) return straight;
    const d = Math.max(1, dist(c, inp.home));
    const u = { x: (inp.home.x - c.x) / d, z: (inp.home.z - c.z) / d };
    const by = Math.min(FORCE.reserveM, d);
    return -(u.x * Math.cos(sx.facing) + u.z * Math.sin(sx.facing)) * by >= Math.min(deep, sx.area.depthM) - 1e-6 ? { x: c.x + u.x * by, z: c.z + u.z * by } : straight;
  };
  const line0 = stretches.filter((x) => x.id >= 0 && dist(x.area.a, x.area.b) >= 1);
  const groundOf = (x: Stretch): Area => fell[x.id] ?? x.area;
  /** Is `p` a place behind that stretch from which it is served? */
  const servesAt = (x: Stretch, p: V2): boolean => toSeg(p, groundOf(x)) <= FORCE.reserveM + x.area.depthM && (p.x - mid(groundOf(x)).x) * Math.cos(x.facing) + (p.z - mid(groundOf(x)).z) * Math.sin(x.facing) <= -Math.min(x.area.depthM, deepOf(x, groundOf(x))) + 1;
  const off = (p: V2, i: number): number => toSeg(p, groundOf(line0[i]));
  const at0 = { ids: line0.map((x) => x.id), areas: line0.map(groundOf), groups: fit, given: m.given, worth: w, arrive, off };
  const inHand = (g: BattleGroup): boolean => !strikes.has(g.id) && (m.given[g.id] === 'reserve' || (m.given[g.id] ?? '').startsWith('meet:'));
  const mass: V2 = fit.length > 0 ? { x: fit.reduce((x, g) => x + g.centre.x, 0) / fit.length, z: fit.reduce((x, g) => x + g.centre.z, 0) / fit.length } : { x: 0, z: 0 };
  const now0 = m.resAt?.p;
  const answer = answerRaces({
    races: (inp.races ?? []).filter((r) => at0.ids.includes(r.stretch)), // (the capital's own race fetches its own help: the row hold:-1)
    holders: (sid) => holdersOf(at0, at0.ids.indexOf(sid)),
    reserve: fit.filter(inHand).map((g) => ({ id: g.id, worth: w(g) })),
    arrive: (id, sid, from) => { const g = fit.find((x) => x.id === id)!; const to = nearOn(from ?? g.centre, groundOf(byStretch.get(sid)!)); return from ? dist(from, to) / FORCE.footMps : arrive(g, to); },
    posts: line0.map((x) => ({ stretch: x.id, at: postOf(x, groundOf(x)) })),
    away: (p) => dist(p, now0 ?? mass),
    post: now0 && line0.some((x) => servesAt(x, now0)) ? now0 : null,
    onWay: !!now0 && fit.some((g) => inHand(g) && g.state !== 'cut' && g.state !== 'blocked' && m.posts?.[g.id] && dist(m.posts[g.id], now0) <= FORCE.sameAreaM && dist(g.centre, now0) > FORCE.reservePostM),
    sent: m.sent ?? {},
    units: BODY_UNITS,
    most: outMost + slack,
  });
  m.sent = answer.sent;
  m.raceOpen = answer.open;
  for (const g of fit) if (inHand(g)) m.given[g.id] = m.sent[g.id] !== undefined ? `meet:${m.sent[g.id]}` : 'reserve';
  const only = stretches[0];
  const resAt: V2 = drawn ? (now0 && servesAt(drawn, now0) ? now0 : drawn.id < 0 ? mid(drawn.area) : postOf(drawn, groundOf(drawn))) : answer.post ?? (only ? (only.id < 0 ? mid(only.area) : postOf(only, groundOf(only))) : fit[0]?.centre ?? { x: 0, z: 0 });
  m.resAt = { p: { ...resAt } };
  const behind = drawn ?? [...line0].sort((p, q) => toSeg(resAt, groundOf(p)) - toSeg(resAt, groundOf(q)) || p.id - q.id)[0] ?? only ?? null;
  // (WHO IS SENT stands behind the middle of the stretch, on its ground; it is his until that race is over)
  const meets = [...new Set(Object.values(m.sent))].sort((p, q) => p - q).map((sid) => {
    const x = byStretch.get(sid)!;
    const c = mid(groundOf(x));
    const p = { x: c.x - (Math.cos(x.facing) * x.area.depthM) / 2, z: c.z - (Math.sin(x.facing) * x.area.depthM) / 2 };
    return need({ key: `meet:${sid}`, kind: 'reserve', area: { a: p, b: { ...p }, depthM: 200 }, facing: x.facing, want: fit.reduce((n, g) => n + (m.sent![g.id] === sid ? w(g) : 0), 0), level: 2, stays: true, why: 'plan.reserve' });
  });
  const reserve = need({ key: 'reserve', kind: 'reserve', area: { a: { ...resAt }, b: { ...resAt }, depthM: FORCE.reservePostM }, facing: behind?.facing ?? 0, want: fit.length >= FORCE.reserveFrom && !general ? inHandWant(meets.reduce((n, x) => n + x.want, 0) + Object.values(sallies).reduce((n, x) => n + (x.hand ?? []).reduce((v, id) => v + (strikes.has(id) ? w(fit.find((g) => g.id === id)!) : 0), 0), 0)) : 0, level: 0, open: !second && (grab || !stretches.some((s) => s.id >= 0)), why: 'plan.reserve' });
  // places nobody holds: one group each, as far as groups are left after the line's threats (not an operation: many at once)
  // (a place is taken when it is ours: then it is no longer offered. Until then its group stays, and so does the need)
  // OCCUPYING A PLACE NOBODY DEFENDS IS A DETACHMENT'S JOB. Neighbouring unowned places with no known defender are ONE
  // `take` row: one task, its area over all of them; the group that has it deals a squad to each. Only a place with a
  // known defender is a row of its own and wants a body. While nothing is attacked or threatened anywhere (the start
  // of a war) the takes are filled before the main effort and give nothing back: the army takes ground first.
  const calm = grab;
  const placesOf = new Map<Need, number>();
  const takes: Need[] = [];
  {
    const tr = (m.takeRuns ??= { seq: 1, runs: {} });
    const all = new Map((inp.takes ?? []).map((t) => [t.id, t]));
    const def = (tr.defended ??= {});
    for (const t of inp.takes ?? []) { if ((t.enemy ?? 0) > slack) def[t.id] = true; else if ((t.enemy ?? 0) <= 0) delete def[t.id]; }
    for (const k of Object.keys(def).map(Number)) if (!all.has(k)) delete def[k];
    const defended = (t: { id: number }): boolean => !!def[t.id];
    const inRun = new Set<number>();
    for (const k of Object.keys(tr.runs).map(Number)) {
      tr.runs[k] = tr.runs[k].filter((id) => all.has(id) && !defended(all.get(id)!) && !(all.get(id)!.far && !calm));
      if (tr.runs[k].length === 0) delete tr.runs[k]; else for (const id of tr.runs[k]) inRun.add(id);
    }
    for (const t of inp.takes ?? []) {
      if (inRun.has(t.id) || (t.far && !calm)) continue;
      if (defended(t)) { takes.push(need({ key: `take:${t.id}`, kind: 'take', area: { a: { ...t.pos }, b: { ...t.pos }, depthM: 150 }, facing: 0, want: Math.max(slack + 1, (t.enemy ?? 0) * minRatio), level: 1, donor: 4, why: 'plan.take.defended' })); continue; }
      const k = Object.keys(tr.runs).map(Number).find((r) => tr.runs[r].length < FORCE.takeRunMax && tr.runs[r].some((id) => dist(all.get(id)!.pos, t.pos) <= FORCE.takeLinkM));
      if (k !== undefined) tr.runs[k].push(t.id); else tr.runs[tr.seq++] = [t.id];
    }
    for (const k of Object.keys(tr.runs).map(Number).sort((p, q) => p - q)) {
      const ps = tr.runs[k].map((id) => all.get(id)!.pos);
      let a = ps[0], b = ps[0];
      for (const p of ps) for (const q of ps) if (dist(p, q) > dist(a, b)) { a = p; b = q; }
      const depth = 150 + Math.max(0, ...ps.map((p) => toSeg(p, { a, b, depthM: 0 })));
      takes.push(need({ key: `take:r${k}`, kind: 'take', area: { a: { ...a }, b: { ...b }, depthM: depth }, facing: 0, want: slack + 1, level: 1, ...(calm ? { stays: true } : { donor: 4 }), why: 'plan.take' }));
      placesOf.set(takes[takes.length - 1], ps.length);
    }
  }
  const escorts = (inp.escorts ?? []).map((e) => need({ key: `escort:${e.id}`, kind: 'block', area: e.area, facing: e.facing, want: slack + 1, level: 1, donor: 1, why: 'plan.escort' }));
  // THE COUNTER-ATTACKS, a row for each ground, and the relief: who goes was chosen with the blow (above).
  const blow = (key: string, pos: V2, why: string): Need => {
    const by = striking.get(key)!;
    return need({ key, kind: 'attack', area: { a: { ...pos }, b: { ...pos }, depthM: 300 }, facing: Math.atan2(pos.z - resAt.z, pos.x - resAt.x), axis: [{ ...resAt }, { ...pos }], want: fit.reduce((n, g) => n + (by.includes(g.id) ? w(g) : 0), 0), by, level: 2, echelon: 1, why });
  };
  const counters = sights.filter((x) => striking.has(`counter:${x.stretch}`)).map((x) => blow(`counter:${x.stretch}`, x.pos, 'plan.counter'));
  for (const key of striking.keys()) if (key.startsWith('sally:')) { const s = sallies[Number(key.slice(6))]; counters.push({ ...blow(key, s.to, 'plan.sally'), axis: [{ ...s.from }, { ...s.to }], facing: Math.atan2(s.to.z - s.from.z, s.to.x - s.from.x) }); }
  const relieving = relief && striking.has('relief') ? blow('relief', relief.pos, 'plan.relief') : null;
  if (relieving) counters.push(relieving);
  // (between two operations of the goal: whoever the floors, the places and the hand do not need)
  const waits = !op && m.goal?.stand ? need({ key: `goal:${m.goal.n}`, kind: 'reserve', area: { a: { ...resAt }, b: { ...resAt }, depthM: FORCE.attackDepthM }, facing: behind?.facing ?? 0, donor: 2, why: 'plan.goal' }) : null;
  if (m.goal?.stand && op) delete m.goal.stand;
  const needs: Need[] = [...holds, ...firstNeeds, ...blocks, ...(reduce ? [reduce] : []), ...takes, reserve, ...meets, ...counters, ...feeds, ...shoulders, ...escorts, ...(second ? [second] : []), ...(waits ? [waits] : [])];
  const byKey = new Map(needs.map((n) => [n.key, n]));

  // who keeps its task
  const left: BattleGroup[] = [];
  const give = (n: Need, g: BattleGroup): void => { n.groups.push(g); n.got += w(g); };
  const takeFrom = (n: Need, g: BattleGroup): void => { n.groups.splice(n.groups.indexOf(g), 1); n.got -= w(g); };
  const isOp = (n: Need): boolean => n.kind === 'attack' || n.kind === 'exploit';
  // WHERE A HOLDER STANDS IS A FACT, and the rows are only how the table counts: whoever holds a piece of the line is
  // counted in the row his sector lies in NOW, whatever became of the row he was given (attacked, quiet again, another
  // first stretch, a new cut). (Before, the change of a row dealt its people anew: 65 - 75 % of the way holders walked.)
  const rowOf = (sid: number): Need | undefined => holds.find((h) => h.stretch === (runLead.get(sid) ?? sid));
  const lineOf = (n: Need): Stretch[] => stretches.filter((s) => s.id >= 0 && rowOf(s.id) === n);
  // (AN ATTACK THAT IS ONLY TRIED LEAVES NO TRACE: at its entry the line has no row, so whoever holds there is counted to the neighbour; when its first
  // echelon was then not found, he had been moved for good, and at every look somebody else was sent back in his place, 240 m to and fro)
  const tried = op && op.since === inp.now ? { given: { ...m.given }, keys: Object.fromEntries(Object.entries(onRec).map(([k, r]) => [k, r.key])) } : null;
  const holderAt = new Map<number, Need>();
  for (const g of fit) {
    const old = m.given[g.id];
    const place = m.own?.mids[g.id];
    if (!place || !old?.startsWith('hold:') || old === 'hold:-1') continue;
    // (a sector that runs over several rows: he stays in his while the middle of one of its stretches lies in the sector)
    const e = m.own?.ends?.[g.id];
    const covers = (s: Stretch): boolean => { if (!e) return false; const p = mid(s.area); const l2 = Math.max(1, dist(e.a, e.b) ** 2); const t = ((p.x - e.a.x) * (e.b.x - e.a.x) + (p.z - e.a.z) * (e.b.z - e.a.z)) / l2; return t >= 0 && t <= 1 && toSeg(p, { a: e.a, b: e.b, depthM: 0 }) <= s.area.depthM; };
    const had = holds.find((x) => x.key === old);
    let n: Need | undefined = had && lineOf(had).some(covers) ? had : undefined;
    let bd = n ? -1 : Infinity;
    for (const s of stretches) { const x = s.id < 0 ? undefined : rowOf(s.id); if (!x) continue; const d = Math.min(toSeg(place, s.area), fell[s.id] ? toSeg(place, fell[s.id]) : Infinity); /* (ground given up: still the ground he had) */ if (d < bd - 1e-6) { bd = d; n = x; } }
    if (!n) continue;
    holderAt.set(g.id, n);
    m.given[g.id] = n.key;
    if (onRec[g.id]?.key === old) onRec[g.id].key = n.key;
  }
  /** A holder leaves his ground only for a row that touches it; what lies farther off is another group's. */
  const touches = (g: BattleGroup, n: Need): boolean => { const h = holderAt.get(g.id); return !h || h === n || lineOf(h).some((p) => lineOf(n).some((q) => beside(p.area, q.area))); };
  // (WHO IS ON HIS WAY COMES FIRST: he is what the need already counts on, so what it has too much is given by who stands)
  const under = new Set(fit.filter(onWay).map((g) => g.id));
  // (an operation is chosen at this look: the reserve keeps its share, what stood there without a use is free for it. Who marches keeps his way.)
  const begins = assault && op!.since === inp.now;
  for (const g of [...fit.filter((x) => under.has(x.id)), ...fit.filter((x) => !under.has(x.id))]) {
    if (picked.has(g.id) && firstNeeds[picked.get(g.id)!]) { give(firstNeeds[picked.get(g.id)!], g); continue; }
    const key = m.given[g.id];
    const n = !key ? undefined : byKey.get(key) ?? (op?.phase === 'sealed' && ofOp(key, 'exploit', op.option.id) ? reduce ?? undefined : undefined);
    if (n && n === waits) left.push(g);
    else if (n && (n.fixed || feeds.includes(n))) give(n, g); // (the first echelon is the commitment: its groups stay, blocked or not, until the operation ends)
    else if (n && !(sOf(g, key!) === 'blocked' && isOp(n)) && hasWay(g, n) && ((n.open && !(n === reserve && begins)) || n.stays || holderAt.has(g.id) || n.groups.length === 0 || n.got < n.want + slack) && !((calm || general) && n === reserve)) give(n, g);
    else left.push(g);
  }
  // (a need over-filled by a whole group gives its farthest group back; the line gives nobody back who is not asked for: `fill`)
  for (const n of needs) {
    while (!n.open && !n.stays && !n.fixed && !feeds.includes(n) && n.groups.length > 1) {
      const far = n.groups.filter((g) => !under.has(g.id) && !holderAt.has(g.id)).sort((p, q) => arrive(q, mid(n.area)) - arrive(p, mid(n.area)) || q.id - p.id)[0];
      if (!far || n.got - w(far) < n.want) break;
      takeFrom(n, far);
      left.push(far);
    }
  }
  // A PLACE IS TAKEN AND HELD BY FOOT. Tanks go to one with a known defender, and only when infantry of the same row is
  // there before them; else they are free for the effort and the reserve. (They are soonest everywhere, so they were sent
  // alone, and a march to a place waits for nobody.) An army of tanks alone takes its places with them.
  const foot = fit.some((g) => g.kind === 'infantry');
  const tanksTo = (g: BattleGroup, n: Need): boolean => !foot || (!placesOf.has(n) && n.groups.some((x) => x.kind === 'infantry' && arrive(x, mid(n.area)) <= arrive(g, mid(n.area))));
  /** The tanks of a place whose foot is gone, or that nobody defends any more, are free again. */
  const noTanksAlone = (): void => { if (foot) for (const n of takes) if (placesOf.has(n) || !n.groups.some((x) => x.kind === 'infantry')) for (const g of n.groups.filter((x) => x.kind === 'armour')) { takeFrom(n, g); left.push(g); } };
  noTanksAlone();
  left.sort((p, q) => p.id - q.id);
  const cost = (g: BattleGroup, n: Need): number => {
    const was = m.given[g.id] ?? '';
    if (sOf(g, was) === 'blocked' && was === n.key && isOp(n)) return Infinity; // (it could not: not the same again)
    if (n.foot && g.kind !== 'infantry') return Infinity;
    // (against known armour no infantry group without anti-tank weapons goes first)
    if (n.armour && n.echelon === 0 && g.kind === 'infantry' && !((g.have?.at_gun ?? 0) > 0) && !n.groups.some((x) => x.kind === 'armour')) return Infinity; // (behind tanks of ours it may)
    // (the time to be there; a stretch of the line is reached where it is nearest)
    let c = n.kind === 'hold' ? arrive(g, nearOn(g.centre, n.area)) : arrive(g, n.axis && isOp(n) && n.opId !== undefined ? n.axis[0] : mid(n.area));
    if (g.state === 'engaged' || (g.state === 'blocked' && was !== n.key)) c += inTime(FORCE.engagedCostM); // (in contact: fighting, or pinned)
    if (op && g.state !== 'blocked' && (ofOp(was, 'attack', op.option.id) || ofOp(was, 'exploit', op.option.id))) c += inTime(FORCE.opCostM);
    if (n.by && !n.by.includes(g.id)) return Infinity;
    if (op && was !== n.key && firstNeeds.includes(n) && op.option.kind === 'single' && !comes(g, op.option)) return Infinity;
    if (!hasWay(g, n)) return Infinity;
    if (n.kind === 'take' && g.kind === 'armour' && !tanksTo(g, n)) return Infinity;
    if (n.kind === 'hold' && !touches(g, n)) return Infinity;
    // (armour is soonest everywhere, so its time is dear: ground that is to be stood on, a place taken as well, is the foot's)
    if (g.kind === 'armour') c += inTime(n.kind === 'hold' || n.kind === 'block' || n.kind === 'take' ? FORCE.armourHoldM : isOp(n) ? -FORCE.armourAttackM : 0);
    return c;
  };
  const cheapest = (from: readonly BattleGroup[], n: Need): BattleGroup | null => {
    let best: BattleGroup | null = null;
    let bc = Infinity;
    for (const g of from) { const c = cost(g, n); if (c < bc - 1e-6) { best = g; bc = c; } }
    return best;
  };
  /** A first echelon not yet begun that is all armour and goes against somebody, on a side that has foot. */
  const alone = (n: Need): boolean => !n.fixed && n.groups.length > 0 && n.groups.every((g) => g.kind === 'armour') && !!op && needsFoot(op.option, firstNeeds.indexOf(n));
  /** Fills `n` up to `target`: from the free groups, and for `hard` needs from the reserve, the second echelon, the quiet stretches above their floor. */
  const fill = (n: Need, target: number, hard: boolean, exact = false, ranks: readonly number[] = [1, 2, 3, 4]): void => {
    for (;;) {
      const lacks = n.groups.length === 0 ? target > (isOp(n) || n.kind === 'block' ? 0 : slack) : n.got < target - (exact ? 0 : slack);
      if (!lacks) return;
      let g = cheapest((escorts.includes(n) || n.stretch === -1 && !n.hot) && left.some((x) => x.kind === 'infantry') ? left.filter((x) => x.kind === 'infantry') /* (a road is looked over by squads) */ : left, n);
      if (g) left.splice(left.indexOf(g), 1);
      else if (hard) {
        for (const rank of ranks) {
          const from = needs.filter((d) => d !== n && d.donor === rank).flatMap((d) => d.groups.filter((x) => (n.hot || rank < 3 || !onWay(x)) && (rank !== 3 || (d.groups.length > 1 ? d.got - w(x) >= short(d.floor) : spare(d)))));
          g = cheapest(from, n);
          if (g) {
            const d = needs.find((x) => x.groups.includes(g!))!;
            takeFrom(d, g);
            if (d.groups.length === 0) leaned.add(watcher(d)!);
            break;
          }
        }
      } else if (n.kind !== 'hold') {
        // (nobody free: of the quiet line, who stands there beyond what his row wants)
        const from = holds.filter((d) => !d.hot && d.donor === 3 && d.groups.length > 1).flatMap((d) => d.groups.filter((x) => holderAt.has(x.id) && d.got - w(x) >= d.want));
        g = cheapest(from, n);
        if (g) takeFrom(holds.find((x) => x.groups.includes(g!))!, g);
      }
      if (!g) return;
      give(n, g);
    }
  };
  // A stretch may stand empty only when its floor is small and a held neighbour watches it (which then cannot be emptied itself).
  const leaned = new Set<Need>();
  const watcher = (d: Need): Need | undefined => holds.find((e) => e !== d && e.groups.length > 0 && beside(e.area, d.area));
  const spare = (d: Need): boolean => d.floor <= slack && !leaned.has(d) && !!watcher(d);
  // the order in which force is found
  // (THE CAPITAL FIRST, AND BY WHO IS SOONEST THERE, free or in reserve: it is a race. Of the free alone, a group 1,600 m off was sent
  // while one of the reserve stood 440 m from it)
  for (const n of holds) if (n.hot && n.stretch !== undefined && n.stretch < 0) {
    while (n.got < n.want - slack || n.groups.length === 0) {
      let g = cheapest([...left, ...reserve.groups], n);
      // (NOBODY FREE AND NOBODY THERE: the war is lost at this post, so the one who is soonest there comes from whatever quiet task he has. Every group of
      // an army of three had a stretch or a place, and two squads took the capital while the plan knew of them for 70 s. Not who is in contact, nor
      // from an attacked stretch or the first echelon of an operation)
      if (!g && n.groups.length === 0) g = cheapest(needs.filter((d) => d !== n && !d.hot && !d.fixed).flatMap((d) => d.groups.filter((x) => !['engaged', 'blocked', 'cut'].includes(x.state))), n);
      if (!g) break;
      if (left.includes(g)) left.splice(left.indexOf(g), 1); else takeFrom(needs.find((d) => d.groups.includes(g!))!, g);
      give(n, g);
    }
  }
  for (const n of holds) if (n.hot) fill(n, Math.max(n.floor, slack + 1), false);
  const atPost = spared ? undefined : holds.find((n) => n.stretch === -1);
  if (atPost) m.fetched = ids(atPost); else delete m.fetched;
  // (the command post: whoever takes it has won the war, so its floor comes before any ground; one group at the least)
  // (It is the foot's: tanks are nearly always the soonest there, and are wanted elsewhere)
  for (const n of holds) if (!n.hot && n.stretch === -1 && n.floor > 0) fill(n, Math.max(n.floor, slack + 1), true, false, [1, 2, 3]);
  // (GROUND BEFORE THE LINE: after the attacked stretches the places are filled, then the quiet floors: at the start
  // of a war nearly the whole army takes ground, and the line forms behind it)
  if (calm) for (const n of takes) fill(n, n.want, false);
  // (THE NEAREST PAIR FIRST: who is free goes to the quiet row he is soonest at of those that want somebody. Filled row after
  // row, the first took whoever was left, from wherever he had just taken a place)
  const nearestPairs = (rows: () => Need[]): void => {
    for (;;) {
      let best: { n: Need; g: BattleGroup; c: number } | null = null;
      for (const n of rows()) { const g = cheapest(left, n); if (g) { const c = cost(g, n); if (!best || c < best.c - 1e-6) best = { n, g, c }; } }
      if (!best) return;
      left.splice(left.indexOf(best.g), 1);
      give(best.n, best.g);
    }
  };
  nearestPairs(() => holds.filter((n) => {
    if (n.hot || n.groups.length > 0) return false;
    const by = n.floor <= slack ? watcher(n) : undefined;
    if (by) leaned.add(by);
    return !by;
  }));
  nearestPairs(() => holds.filter((n) => !n.hot && n.groups.length > 0 && n.got < short(n.floor)));
  // (the reserve carries the uncertainty: it is set aside before anything is raised above its floor, and gives to nobody)
  fill(reserve, calm ? 0 : reserve.want, false);
  // (what the effort took of it in a pinch comes back from who stands behind the effort beyond what it asks for, the soonest first)
  while (!calm && !general && second && reserve.got < reserve.want - slack) {
    const from = second.groups.filter((g) => !onWay(g) && g.state !== 'engaged' && second.got - w(g) >= second.want);
    const g = from.length > 0 ? cheapest(from, reserve) : null;
    if (!g) break;
    takeFrom(second, g);
    give(reserve, g);
  }
  // (once something threatens, the reserve is set aside before the places, and the main effort may take their groups)
  if (!calm) for (const n of takes) fill(n, n.want, false);
  for (const n of counters) for (const g of fit) {
    if (!n.by!.includes(g.id) || n.groups.includes(g)) continue;
    if (left.includes(g)) left.splice(left.indexOf(g), 1); else { const of = needs.find((d) => d.groups.includes(g)); if (of) takeFrom(of, g); }
    give(n, g);
  }
  // ATTACK AND DEFENCE IN ONE JUDGEMENT. An attacked stretch must have its hold less what the reserve can bring; if
  // that and the main effort cannot both be had, the effort goes first when what it pins at its entry (the enemy's
  // groups there cannot threaten elsewhere) and the initiative outweigh the hold it leaves uncovered.
  const must = (n: Need): number => Math.max(n.floor, n.want - reserve.got);
  const mustAll = holds.reduce((x, n) => x + (n.hot ? Math.max(0, must(n) - n.got) : 0), 0);
  const leastAll = firstNeeds.reduce((x, n) => x + (n.fixed ? 0 : n.least ?? 0), 0);
  // (what can really be had: the free groups, and of the quiet stretches the groups beyond the first, or the only one where a neighbour watches)
  const spareNow = left.reduce((x, g) => x + w(g), 0) + holds.reduce((x, n) => x + (n.hot || !n.donor ? 0 : n.groups.length > 1 ? n.got - w(n.groups[0]) : n.groups.length === 1 && spare(n) ? n.got : 0), 0);
  const attackFirst = leastAll > 0 && spareNow < mustAll + leastAll && spareNow >= leastAll && firstNeeds.reduce((x, n) => x + (n.least ?? 0) / effortRatio, 0) * FORCE.pinValue + meanGroup * FORCE.initiative >= mustAll - (spareNow - leastAll);
  const hotMust = (): void => { for (const n of holds) if (n.hot) fill(n, must(n), true, true); };
  if (!attackFirst) hotMust();
  // (in the calm a defended place may have its body from the reserve; nothing else gives for a place)
  // (GROUND BEFORE THE EFFORT: the places are filled first, and the main effort does not take their groups: only an
  // attacked stretch does. In the calm a defended place may have its body from the reserve.)
  for (const n of takes) fill(n, n.want, calm && n.why === 'plan.take.defended', false, [1]);
  // (IN THE OPENING THE RESERVE IS WHAT THE FLOORS NEED: who is left after the floors takes ground too — to the run
  // with the most places for each group it has, as long as a run has more places than groups)
  if (calm) {
    for (;;) {
      const n = takes.filter((x) => placesOf.has(x) && x.groups.length > 0 && placesOf.get(x)! > x.groups.length).sort((p, q) => placesOf.get(q)! / q.groups.length - placesOf.get(p)! / p.groups.length || p.key.localeCompare(q.key))[0];
      const g = n ? cheapest(left, n) : null;
      if (!n || !g) break;
      left.splice(left.indexOf(g), 1);
      give(n, g);
    }
  }
  // TANKS DO NOT GO IN ALONE: a first echelon that is all armour, against somebody, gets the foot that is soonest there, from what is free, the
  // second echelon or the reserve. (An armour group alone at a town of 14 squads fought two thirds of the time with no infantry near it)
  for (const n of firstNeeds) {
    if (!alone(n)) continue;
    const from = needs.filter((d) => d !== n && (d.donor === 1 || d.donor === 2));
    const g = cheapest([...left, ...from.flatMap((d) => d.groups)].filter((x) => x.kind === 'infantry'), n);
    if (!g) continue;
    if (left.includes(g)) left.splice(left.indexOf(g), 1); else takeFrom(from.find((d) => d.groups.includes(g))!, g);
    give(n, g);
  }
  // SOMEBODY IS IN HAND: below its share the reserve is made up again from whoever is next in line — the second echelon, the quiet stretches above their
  // floors, and an attack that has not gone in, above its least. The first echelon goes before it with its least, never with its superiority.
  for (const n of firstNeeds) if (!n.fixed) fill(n, n.least ?? 0, true, false, calm ? [1, 2, 3] : [1, 2, 3, 4]);
  if (!calm && !general) {
    fill(reserve, reserve.want, true, false, [2, 3]);
    while (op?.first && reserve.got < reserve.want - slack) {
      const from = firstNeeds.filter((n) => n.fixed && !m.went[n.key]).flatMap((n) => n.groups.filter((g) => g.state !== 'engaged' && g.state !== 'blocked' && n.groups.length > 1 && n.got - w(g) >= (n.least ?? 0)));
      const g = cheapest(from, reserve);
      if (!g) break;
      const n = firstNeeds.find((x) => x.groups.includes(g))!;
      takeFrom(n, g);
      give(reserve, g);
      op.first = op.first.map((x) => x.filter((id) => id !== g.id));
      op.force = Math.max(0, (op.force ?? 0) - w(g));
    }
  }
  for (const n of firstNeeds) if (!n.fixed) fill(n, n.want, true, false, calm ? [1, 2, 3] : [1, 2, 3, 4]);
  // (decision c: the second echelon makes the first whole again, in a row of its own)
  for (const n of feeds) {
    fill(n, n.want, true);
    // (the foot that takes the place comes off a quiet stretch though nobody watches it: a line of single groups had none to spare, and the place before it stood empty for minutes)
    if (!n.foot || n.groups.length > 0) continue;
    const from = holds.filter((d) => !d.hot && d.donor === 3);
    const g = cheapest(from.flatMap((d) => d.groups.filter((x) => x.state !== 'engaged')), n);
    if (g) { takeFrom(from.find((d) => d.groups.includes(g))!, g); give(n, g); }
  }
  if (attackFirst) hotMust();
  // (a sealed pocket: somebody clears it from the first look, then the ring is made whole, then the clearing force)
  if (reduce) fill(reduce, slack + 1, true, false, [1, 2, 3]);
  // (nobody free for it: one of those who stand on the ring beyond what it asks for)
  if (reduce && reduce.groups.length === 0) { const from = blocks.filter((n) => n.groups.length > 1).sort((p, q) => q.got - q.want - (p.got - p.want))[0]; const g = from && cheapest(from.groups.filter((x) => from.got - w(x) >= from.want - slack), reduce); if (g) { takeFrom(from, g); give(reduce, g); } }
  if (!assault) for (const n of blocks) fill(n, n.want, true);
  if (reduce) fill(reduce, reduce.want, true, false, [1, 2, 3]);
  for (const n of holds) if (n.hot) fill(n, n.want, false, true);
  // (the stretches the player named are held in full before risk is taken elsewhere, nearest first)
  for (const id of inp.prefer?.stretches ?? []) { const n = holds.find((h) => h.stretch === (runLead.get(id) ?? id)); if (n && !n.hot) fill(n, n.want, true, true); }
  // (a siege's ring, once the entry is taken: from what is free, the second echelon, the takes, the quiet stretches)
  if (assault) for (const n of blocks) fill(n, n.want, true);
  for (const n of takes) fill(n, n.want, false);
  // (the shoulders before the rest of the second echelon: from what is free and from the second echelon itself)
  if (shoulders.length > 0 && op) {
    // (their ground: from the edge of the first echelon's width outward; the first echelon is fixed, so it stays)
    const o = op.option;
    const firstIds = op.first?.[0] ?? ids(firstNeeds[0]);
    const byId = new Map(groups.map((g) => [g.id, g]));
    const fronts = firstIds.map((id) => byId.get(id)).filter((g): g is BattleGroup => !!g).map((g) => Math.max(1, inp.frontage?.(g) ?? 200));
    const half = Math.min(corridorOf(o.axis[0], o.ground!) + Math.max(0, ...fronts) / 2, fronts.reduce((x, f) => x + f, 0) / 2);
    const out = inp.shoulderM ?? 300;
    shoulders.forEach((n, i) => {
      const side = i === 0 ? -1 : 1;
      const p = (d: number): V2 => ({ x: o.ground!.x - Math.sin(n.facing) * d * side, z: o.ground!.z + Math.cos(n.facing) * d * side });
      n.area = { a: p(half), b: p(half + out), depthM: FORCE.attackDepthM };
      n.axis = [{ ...o.axis[0] }, p(half)];
    });
  }
  for (const n of shoulders) { if (n.groups.length === 0 && second && second.groups.length > 1) { const g = cheapest(second.groups, n); if (g) { takeFrom(second, g); give(n, g); } } fill(n, n.want, true, false, [3]); }
  // (ECONOMY OF FORCE: the second echelon and the shoulders are paid from the quiet stretches too: one that a held
  // neighbour watches stands empty for them; never from the reserve, never under a floor that has no watcher)
  if (second) fill(second, second.want, true, false, [3]);
  for (const n of holds) if (!n.hot) fill(n, n.want, false);
  // (escorts: only what the economy of force leaves over; hard needs may take them back first)
  for (const n of escorts) fill(n, n.want, false);
  noTanksAlone(); // (another need took the foot)
  const rest = needs.find((n) => n.open);
  // THE RESERVE IS ITS SHARE. Beyond it, and with no effort that could use them, the free groups stand ON THE LINE, where most of him faces
  // least of us, and not round the capital: there they meet him, and from there the next effort begins.
  const lines = rest ? [] : holds.filter((n) => n.stretch! >= 0);
  const faces = new Map(lines.map((n) => [n, Math.max(n.want, lineOf(n).reduce((x, s) => x + s.enemy, 0))]));
  // (a row is full when its groups side by side, each at the width it fights at, fill its length, to the nearest group: beyond that they would only stand behind one another)
  const fits = (n: Need, g: BattleGroup): boolean => [...n.groups, g].reduce((x, y) => x + Math.max(1, inp.frontage?.(y) ?? 200), 0) - Math.max(1, inp.frontage?.(g) ?? 200) / 2 <= lineOf(n).reduce((x, s) => x + lenOf(s.area), 0);
  const thin = (n: Need, plus = 0): number => (1 + faces.get(n)!) / (1 + n.got + plus);
  for (const g of left.splice(0)) {
    if (waits && m.given[g.id] === waits.key && m.goal!.stand![g.id]) { give(waits, g); continue; }
    const to = rest ?? (reserve.got < reserve.want - slack ? undefined : lines.filter((n) => cost(g, n) < Infinity && fits(n, g)).sort((p, q) => thin(q) - thin(p) || cost(g, p) - cost(g, q) || p.stretch! - q.stretch!)[0]);
    give(to ?? reserve, g);
  }
  // (WHO STANDS THERE STAYS UNTIL THE BALANCE HAS CHANGED: one group a look goes over to the row beside his, when he faces that one more thinly
  // even with the group there than ours without it. The way back asks for the same again the other way round, so equal rows never trade)
  let shift: { g: BattleGroup; from: Need; to: Need; by: number } | null = null;
  for (const from of lines) for (const g of from.hot ? [] : from.groups) {
    if (onWay(g) || g.state === 'engaged' || from.got - w(g) < Math.max(from.want, slack)) continue;
    for (const to of lines) {
      if (to === from || cost(g, to) === Infinity || !fits(to, g)) continue;
      const by = thin(to, w(g)) - thin(from, -w(g));
      if (by > 1e-6 && (!shift || by > shift.by + 1e-6)) shift = { g, from, to, by };
    }
  }
  if (shift) { takeFrom(shift.from, shift.g); give(shift.to, shift.g); }

  // an operation whose arms cannot all be given their least is not begun: the next best option, or none
  if (op && assault && op.since === inp.now && !(inp.prefer?.force && inp.prefer.option === op.option.id && firstNeeds.every((n) => n.got > 0)) && firstNeeds.some((n) => n.got < n.least! || alone(n))) {
    m.op = null;
    // (the same look again, so with what the look before left: whom that alarm fetched counted as the standing garrison, and stayed when it was over)
    if (fetched.size > 0) m.fetched = [...fetched]; else delete m.fetched;
    if (tried) { m.given = tried.given; for (const k of Object.keys(onRec).map(Number)) if (tried.keys[k] !== undefined) onRec[k].key = tried.keys[k]; }
    const again = planForce({ ...inp, events: [], options: inp.options.filter((o) => o.id !== op.option.id) }, m);
    const mine = `#${op.option.id} its first echelon cannot be found: ${firstNeeds.map((n) => `${Math.round(n.got)} of ${Math.round(n.least!)}${alone(n) ? ', no foot with the tanks' : ''}`).join(', ')}`;
    return { ...again, refused: [...refused, mine, ...again.refused], idle: again.main ? '' : 'no force' };
  }
  if (op && assault && !op.first) { op.force = firstNeeds.reduce((x, n) => x + n.got, 0); op.first = firstNeeds.map((n) => ids(n)); op.areas = firstNeeds.map((n) => n.area); op.facings = firstNeeds.map((n) => n.facing); for (const n of firstNeeds) n.fixed = true; }

  // WHEN THE ASSAULT GOES: one flag for the groups that attack side by side. It is given when all of them stand ready,
  // or one of them is stuck (the others must not wait for it for ever); with guns behind the lead arm, when the
  // preparation is over as well. Gone stays gone.
  const lead = firstNeeds.find((n) => n.groups.length > 0);
  for (const n of [...firstNeeds, ...feeds]) {
    if (n.groups.length === 0) continue;
    const upOf = (x: Need): boolean => x.groups.length > 0 && (x.groups.every((g) => { const st = sOf(g, x.key); return st === 'ready' || st === 'engaged' || st === 'done'; }) || x.groups.some((g) => sOf(g, x.key) === 'blocked'));
    // (THE ARMS OF A PINCER GET ONE GO: the later arm sets it)
    const pair = op?.option.kind === 'envelop' && firstNeeds.includes(n);
    // (ONE GO PER OPERATION: who is fed in goes on the go of those he makes whole; with a go of his own he waited behind an effort that had long gone in)
    const up = !!op?.judgedReady || (pair ? firstNeeds.every(upOf) : upOf(n));
    let fired = true;
    if (n === lead && guns.length > 0) {
      const prep = inp.preparation?.(ids(n)[0]) ?? 'none';
      // ('none' before the guns were dealt out with this attack in the plan: they have not looked yet; after: they fire nothing for it, or none of them supports it)
      fired = prep === 'over' || (prep === 'none' && m.dealtFor === n.key);
    }
    if (up && fired) m.went[n.key] = true;
    n.go = !!m.went[n.key];
  }
  // (ONE GO for the arms of a planned envelopment in every respect: the lead arm waiting for its guns holds the other back too)
  if (op && assault && op.option.kind === 'envelop' && firstNeeds.some((n) => n.groups.length > 0 && !n.go)) for (const n of firstNeeds) { n.go = false; delete m.went[n.key]; }
  if (second && op?.through && lead) second.go = !!lead.go;
  // (the shoulders go with the first echelon of the entry, and stay gone)
  for (const n of shoulders) { if (op?.through || firstNeeds.some((f) => f.go)) m.went[n.key] = true; n.go = !!m.went[n.key]; }

  // the risk taken, and the holding attacks beside the entry
  const risk = new Map<number, number>();
  for (const n of holds) {
    const r = Math.max(0, n.want - n.got);
    risk.set(n.stretch!, r);
    if (r > slack && n.want > 0) n.why = `plan.hold.risk:${(r / n.want).toFixed(1)}`;
  }
  for (const s of entries) if (assault) risk.set(s.id, 0);
  if (op && assault) {
    for (const n of holds) {
      // (THE PINS OF AN ENVELOPMENT are part of its plan: every held stretch between the two entries pins what stands
      // opposite it — it goes at once, before the arms; what it holds cannot turn and march when the arms break through)
      const o2 = op.option;
      const amid = !!o2.pins?.some((id) => (runLead.get(id) ?? id) === n.stretch);
      if (n.hot || n.groups.length === 0 || (!amid && (n.got < n.want - slack || !entries.some((s) => beside(s.area, n.area))))) continue;
      const c = mid(n.area);
      n.kind = 'pin';
      n.level = 0;
      n.opId = op.option.id;
      const fx = Math.cos(n.facing) * FORCE.pinM;
      const fz = Math.sin(n.facing) * FORCE.pinM;
      n.axis = [c, { x: c.x + fx, z: c.z + fz }];
      // (its area is the enemy's ground opposite; the group fires at it from our stretch, where the axis starts)
      n.area = { a: { x: n.area.a.x + fx, z: n.area.a.z + fz }, b: { x: n.area.b.x + fx, z: n.area.b.z + fz }, depthM: n.area.depthM };
      n.why = 'plan.pin';
    }
  }

  // EVERY GROUP ON THE LINE OWNS ITS SECTOR (ownSectors.ts). The rows above say how much of the force the line gets
  // and who goes to it; WHERE each of them stands is its sector: the line's stretches in their order, the groups on
  // them side by side, the boundaries at the equal load. A stretch nobody was given lies in somebody's sector all the
  // same; the cut of the line changing moves boundaries by lanes and no task.
  const sectorOf = new Map<number, OwnSector>();
  {
    const own = (m.own ??= newOwnMemory());
    own.ends ??= {}; // (a save from before)
    const chains: { line: LinePiece[]; rows: Set<Need> }[] = [];
    // (in the order of the line, which is the order the cut gives it in: a new cut numbers its new stretches last)
    for (const s of inp.stretches) {
      const n = rowOf(s.id);
      const area = fell[s.id] ?? s.area;
      if (!n || s.id < 0 || dist(area.a, area.b) < 1) continue;
      // (a quiet stretch of a run asks for its own floor; a stretch that is a row of its own, for what its row wants; and never for less than
      // who stands opposite: who comes to the line comes to where he is)
      const piece = (a: V2, b: V2): LinePiece => ({ id: s.id, a, b, depthM: area.depthM, facing: s.facing, load: Math.max(runOf.has(n.stretch!) ? s.floor : n.want, s.enemy), attacked: n.hot });
      const c = chains[chains.length - 1];
      const end = c ? c.line[c.line.length - 1].b : null;
      if (c && end && Math.min(dist(end, area.a), dist(end, area.b)) <= FORCE.besideM) { c.line.push(dist(end, area.a) <= dist(end, area.b) ? piece(area.a, area.b) : piece(area.b, area.a)); c.rows.add(n); }
      else chains.push({ line: [piece(area.a, area.b)], rows: new Set([n]) });
    }
    // (the first piece of a chain is turned like the second)
    for (const c of chains) if (c.line.length > 1 && dist(c.line[0].a, c.line[1].a) < dist(c.line[0].b, c.line[1].a)) { const p = c.line[0]; c.line[0] = { ...p, a: p.b, b: p.a }; }
    const on = new Set<number>();
    const off = (c: { line: LinePiece[] }, p: V2, ids?: ReadonlySet<number>): number => { const l = ids ? c.line.filter((x) => ids.has(x.id)) : c.line; return l.length > 0 ? offLine(l, p) : Infinity; };
    const hs = new Map<(typeof chains)[number], Holder[]>();
    const stood = new Set<number>();
    for (const n of new Set(chains.flatMap((c) => [...c.rows]))) {
      const pieces = new Set(lineOf(n).map((s) => s.id));
      const mine = chains.filter((c) => c.rows.has(n)); // (the gap of an entry can cut a run in two)
      for (const g of n.groups) {
        // (he keeps his ground while he is counted where he stands; called to a row beside it he is new there)
        const stays = holderAt.get(g.id) === n && onRec[g.id]?.part === `hold:g${g.id}` && !!own.ends[g.id];
        const p = stays ? own.mids[g.id] : g.centre;
        const c = mine.reduce((b, x) => (off(x, p, pieces) < off(b, p, pieces) - 1e-6 ? x : b));
        if (stays) stood.add(g.id);
        hs.set(c, [...(hs.get(c) ?? []), { id: g.id, weight: w(g), contact: g.state === 'engaged', at: n.hot ? mid(n.area) : nearOn(g.centre, n.area), pieces }]);
        on.add(g.id);
      }
    }
    for (const c of chains) for (const sec of dealSectors(c.line, hs.get(c) ?? [], own, stood)) sectorOf.set(sec.group, sec);
    m.held = [...new Set([...sectorOf.values()].flatMap((x) => x.pieces))].sort((a, b) => a - b);
    // (who left the line has no sector: when he comes back he is new on it)
    for (const k of Object.keys(own.mids).map(Number)) if (!on.has(k)) delete own.mids[k];
    for (const k of Object.keys(own.wide ?? {}).map(Number)) if (!on.has(k)) delete own.wide![k];
    for (const k of Object.keys(own.ends).map(Number)) if (!on.has(k)) delete own.ends[k];
  }

  // the table
  // SEVERAL GROUPS ON ONE NEED each get a part of its ground, by width. An attack's ground is as wide as the force on it
  // (each group the lanes it can fill, side by side across the axis), not as wide as the stretch it starts from — AND NEVER WIDER THAN
  // THE CORRIDOR IT WAS PRICED FOR (corridorOf): more than fits side by side goes in DEEP, the groups' lanes over one another. (Nine
  // groups side by side against one body: the outer ones went for ground 1,100 m beside it, across his whole line, and stood blocked there.)
  const onMap = (p: V2): V2 => inp.onLand?.(p) ?? { ...p };
  const front = (g: BattleGroup): number => Math.max(1, inp.frontage?.(g) ?? 200);
  const told = new Map<number, { key: string; part: string; id: number; i?: number; k?: number; rev?: number }>();
  const churn = (m.churn ??= { unitLooks: 0, by: {} });
  const row = (key: string): string => key.split(':')[0];
  const note = (g: BattleGroup, key: string, part: string, t: GroupTask, whyKey: string): void => {
    const was = onRec[g.id];
    const u = g.members.length;
    churn.unitLooks += u;
    // (a sector is the same task in whatever row its group is counted: only a new number or revision is a change)
    const cause = !was ? 'first' : was.part === part && part.startsWith('hold:g') ? (was.id !== t.id ? `id ${row(key)}` : was.rev !== t.revision ? `revision ${row(key)}` : '') : was.key !== key ? `need ${row(was.key)}>${row(key)}` : was.part !== part ? `part ${row(key)}` : was.id !== t.id ? `id ${row(key)}` : was.rev !== t.revision ? `revision ${row(key)}` : '';
    if (cause) { const c = `${cause} (${whyKey})`; churn.by[c] = (churn.by[c] ?? 0) + u; }
  };
  for (const n of needs) {
    if (n.groups.length === 0) continue;
    if (n.groups.some((g) => sectorOf.has(g.id))) {
      // A SECTOR: one task for as long as its group holds the line, whatever row of the table the group stands in.
      // It screens what is wider than it can stand on, holds what is not, and what is attacked in it.
      for (const g of n.groups) {
        const sec = sectorOf.get(g.id)!;
        const part = `hold:g${g.id}`;
        const pin = n.kind === 'pin';
        const attacked = sec.attacked;
        const stand = inp.standM?.(g) ?? front(g) * 4;
        // (its width is counted in whole lanes: an end of the line that trembles by less changes nothing)
        const len = dist(sec.area.a, sec.area.b);
        const own = m.own!;
        const jw = (own.wide ??= {})[g.id];
        const judged = jw && Math.abs(len - jw.len) < LANE_M ? jw : (own.wide[g.id] = { len, screen: len > stand });
        // (a change of kind is a new deal of the seats below: a group in contact keeps the kind it fights in)
        const stood = g.state === 'engaged' && !pin ? judged.kind : undefined;
        const kind: GroupTaskKind = pin ? 'pin' : stood ?? (attacked || !judged.screen ? 'hold' : 'screen');
        if (kind !== 'pin') judged.kind = kind;
        const c = mid(sec.area);
        const fx = Math.cos(sec.facing) * FORCE.pinM;
        const fz = Math.sin(sec.facing) * FORCE.pinM;
        // (a pin's area is the enemy's ground opposite; the group fires at it from its sector, where the axis starts)
        const area: Area = pin ? { a: { x: sec.area.a.x + fx, z: sec.area.a.z + fz }, b: { x: sec.area.b.x + fx, z: sec.area.b.z + fz }, depthM: sec.area.depthM } : sec.area;
        const whyKey = pin ? 'plan.pin' : kind === 'screen' ? 'plan.screen' : n.why;
        const t = taskOf(m, part, { ...n, kind, area, facing: sec.facing, level: pin ? 0 : attacked ? 2 : n.hot ? 1 : n.level, fallback: back(sec.area, sec.facing), ...(pin ? { axis: [c, { x: c.x + fx, z: c.z + fz }] } : { axis: undefined }) }, true);
        tasks.set(g.id, t);
        m.given[g.id] = n.key;
        note(g, n.key, part, t, whyKey);
        told.set(g.id, { key: n.key, part, id: t.id, rev: t.revision });
        why.set(g.id, whyKey);
      }
      continue;
    }
    const whole: Need = n;
    const k = n.groups.length;
    const len = dist(whole.area.a, whole.area.b);
    const across = isOp(n) && !counters.includes(n) && len < 1 && (n.echelon === 0 || n === reduce);
    let parts: { g: BattleGroup; part: string; area: Area; i?: number }[];
    if (n === waits) parts = n.groups.map((g) => { const p = m.goal!.stand![g.id]; return { g, part: `${n.key}/g${g.id}`, area: { a: { ...p }, b: { ...p }, depthM: whole.area.depthM } }; });
    else if (n === reserve) {
      // ONE POST EACH: the first where most races are won (resAt), the others behind the other parts of the line, each behind
      // the one it is soonest at, those that are being lost first. A post stands for as long as it serves a stretch nobody else does.
      const posts = (m.posts ??= {});
      const line = line0;
      const has = new Map<Stretch, number>(line.map((s) => [s, 0]));
      const ground = groundOf;
      const lost = new Map(answer.open.map((sid, i) => [sid, answer.open.length - i]));
      const given = new Map<number, V2>();
      // (who is at the first post, or soonest there)
      const first = [...n.groups].sort((p, q) => (posts[p.id] && dist(posts[p.id], resAt) <= FORCE.sameAreaM ? 0 : 1) - (posts[q.id] && dist(posts[q.id], resAt) <= FORCE.sameAreaM ? 0 : 1) || arrive(p, resAt) - arrive(q, resAt) || p.id - q.id)[0];
      given.set(first.id, resAt);
      if (behind && has.has(behind)) has.set(behind, 1);
      const others = n.groups.filter((g) => g !== first).sort((p, q) => p.id - q.id);
      const fewest = (): number => Math.min(...has.values());
      for (const g of others) {
        const p = posts[g.id];
        const s = p ? line.filter((x) => has.get(x) === fewest() && servesAt(x, p)).sort((x, y) => toSeg(p, ground(x)) - toSeg(p, ground(y)) || x.id - y.id)[0] : undefined;
        if (p && s) { given.set(g.id, p); has.set(s, has.get(s)! + 1); }
      }
      for (const g of others) {
        if (given.has(g.id)) continue;
        const s = line.filter((x) => has.get(x) === fewest()).sort((x, y) => (lost.get(y.id) ?? 0) - (lost.get(x.id) ?? 0) || arrive(g, mid(ground(x))) - arrive(g, mid(ground(y))) || x.id - y.id)[0];
        given.set(g.id, s ? postOf(s, ground(s)) : resAt);
        if (s) has.set(s, has.get(s)! + 1);
      }
      for (const id of Object.keys(posts).map(Number)) if (!given.has(id)) delete posts[id];
      for (const [id, p] of given) posts[id] = { ...p };
      parts = n.groups.map((g) => ({ g, part: `${n.key}/g${g.id}`, area: { a: { ...posts[g.id] }, b: { ...posts[g.id] }, depthM: whole.area.depthM } }));
    } else if (!across && (k === 1 || len < 1)) parts = n.groups.map((g) => ({ g, part: n.key, area: whole.area }));
    else {
      // (who stood where stays there; else in the order in which they stand along the ground)
      const c = mid(whole.area);
      const ux = across ? -Math.sin(n.facing) : (whole.area.b.x - whole.area.a.x) / len;
      const uz = across ? Math.cos(n.facing) : (whole.area.b.z - whole.area.a.z) / len;
      const was = (g: BattleGroup): number => { const r = onRec[g.id]; return r && r.key === n.key && r.k === k && r.i !== undefined ? r.i : -1; };
      const kept = n.groups.every((g) => was(g) >= 0) && new Set(n.groups.map(was)).size === k;
      let order = [...n.groups].sort((p, q) => (kept ? was(p) - was(q) : (p.centre.x - c.x) * ux + (p.centre.z - c.z) * uz - ((q.centre.x - c.x) * ux + (q.centre.z - c.z) * uz)) || p.id - q.id);
      // SOMEBODY TAKES THE PLACE: once the entry is taken the ground is the objective itself, and only infantry can take it. The part
      // with the place, in the middle, is an infantry group's: whose it is keeps it until it is out or blocked, then the nearest that
      // can. (Before, the ground was dealt by position alone: tanks stood `done` at the place, the infantry went by on either side.)
      const placeOf = (g: BattleGroup): string => `${n.key}/place${g.id}`;
      let taker: BattleGroup | undefined;
      if (across && op?.through && n.key.startsWith(`attack:${op.option.id}:`)) {
        const foot = order.filter((g) => g.kind === 'infantry' && !out(g));
        const can = foot.filter((g) => sOf(g, n.key) !== 'blocked').sort((p, q) => dist(p.centre, c) - dist(q.centre, c) || p.id - q.id);
        const had = foot.find((g) => onRec[g.id]?.part === placeOf(g));
        taker = had && can.includes(had) ? had : can[0] ?? had;
        // (handed over: the two change places, the others stay)
        if (taker && had && had !== taker && kept) { const i = order.indexOf(had); order[order.indexOf(taker)] = had; order[i] = taker; }
      }
      const widthOf = (g: BattleGroup): number => (across ? front(g) : len / k);
      const sum = (gs: readonly BattleGroup[]): number => gs.reduce((x, g) => x + widthOf(g), 0);
      // (as far as the map goes from the place along the front: nobody is sent off it)
      const room = (dir: 1 | -1): number => (across ? roomM(c, ux * dir, uz * dir) : Infinity);
      // (the corridor is where the groups' middles lie: the outermost reaches half its width beyond)
      const wide = across && n.axis && n.axis.length >= 2 ? corridorOf(n.axis[0], c) + Math.max(...n.groups.map(widthOf)) / 2 : Infinity;
      const lo = -Math.min(wide, room(-1));
      const hi = Math.min(wide, room(1));
      // (where each of `gs` begins, between `from` and `to`: side by side, against the objective's part when they lie `before` or `after` it, else
      // about the middle. No room for that: over one another, each at its own width, evenly from edge to edge)
      const lay = (gs: readonly BattleGroup[], from: number, to: number, side?: 'before' | 'after'): number[] => {
        const all = sum(gs);
        const last = gs.length > 0 ? widthOf(gs[gs.length - 1]) : 0;
        const deep = all > to - from;
        const step = deep ? Math.max(0, to - from - last) / Math.max(1, all - last) : 1;
        const first = side === 'after' ? from : side === 'before' ? (deep ? Math.min(from, to - last) : to - all) : deep ? from : Math.max(from, Math.min(to - all, -all / 2));
        let x = 0;
        return gs.map((g) => { const r = first + x * step; x += widthOf(g); return r; });
      };
      const starts: number[] = [];
      if (taker) {
        const half = widthOf(taker) / 2;
        let i = order.indexOf(taker);
        if (!kept || onRec[taker.id]?.part !== placeOf(taker)) {
          // (as many on either side as the map has room for, then as even as they come)
          const rest = order.filter((g) => g !== taker);
          const cost = (j: number): number => { const l = half + sum(rest.slice(0, j)), r = half + sum(rest.slice(j)); return (Math.max(0, l + lo) + Math.max(0, r - hi)) * 1e6 + Math.abs(l - r); };
          i = 0;
          for (let j = 1; j <= rest.length; j++) if (cost(j) < cost(i) - 1e-6) i = j;
          order = [...rest.slice(0, i), taker, ...rest.slice(i)];
        }
        starts.push(...lay(order.slice(0, i), lo, -half, 'before'), -half, ...lay(order.slice(i + 1), half, hi, 'after'));
      } else starts.push(...lay(order, lo, hi));
      const on = (d: number): V2 => { const q = Math.max(lo, Math.min(hi, d)); return { x: c.x + ux * q, z: c.z + uz * q }; };
      parts = order.map((g, i) => {
        const a = on(starts[i]);
        // (a part is its group's: the task keeps its number when the number of groups beside it changes; only its ground moves)
        return { g, part: g === taker ? placeOf(g) : `${n.key}/g${g.id}`, i, area: { a, b: on(starts[i] + widthOf(g)), depthM: whole.area.depthM } };
      });
    }
    for (const { g, part, area, i } of parts) {
      // (`go` reaches a group only on a task it already had: never at the look the task is given)
      const had = onRec[g.id]?.part === part;
      // (THE WAY OF A RING TASK IS PART OF THE ORDER: in at its arm's break-in, along the arm's axis behind the
      // spearhead, to its own ground — never straight from home through the body that still stands between)
      // (A START LINE, NOT A START POINT: of an effort straight at its ground every group sets out opposite its own part. All of them had the
      // entry's one point to gather at, ten groups in a circle of 150 m: who had to come up to it crawled, and the go waited four minutes)
      const aside = { x: mid(area).x - mid(whole.area).x, z: mid(area).z - mid(whole.area).z };
      const way = across && n.echelon === 0 && op?.option.kind === 'single' && n.axis && n.axis.length === 2 ? { axis: [onMap({ x: n.axis[0].x + aside.x, z: n.axis[0].z + aside.z }), mid(area)] } : {};
      const t = taskOf(m, part, { ...whole, area, ...way, ...(whole.go !== undefined ? { go: whole.go && had } : {}), ...(isOp(n) && op?.stops?.[g.id]?.n ? { again: (whole.again ?? 0) + op.stops[g.id].n } : {}) });
      tasks.set(g.id, t);
      m.given[g.id] = n.key;
      note(g, n.key, part, t, n.why);
      told.set(g.id, { key: n.key, part, id: t.id, rev: t.revision, ...(i !== undefined ? { i, k } : {}) });
      why.set(g.id, n.why);
    }
  }
  // BREAK-OUT AND RELIEF STRIKE TOGETHER. A cut group somebody is on his way to holds where it stands until he is in the fight (or can go
  // no further): then it breaks out toward him. Nobody comes: at once, to the stretch of ours it has the least before (`homeward`). Begun, it goes on.
  // ONLY FOOT WITH ROUNDS WAITS: tanks run out of fuel where they stand, and who has nothing to fire holds nothing.
  // THE ARM OF A PINCER that has the greater part of its way behind it, and rounds, breaks out FORWARD: the junction is nearer than home.
  const homeward = (g: BattleGroup): V2 => {
    const own = Math.max(1, w(g));
    let best = g.centre;
    let least = Infinity;
    for (const s of stretches) {
      if (s.id < 0) continue;
      const p = nearOn(g.centre, s.area);
      const foe = inp.common?.([[g.centre, p]], [[g.centre, p]]) ?? 0;
      const c = dist(g.centre, p) * (1 + foe / own);
      if (c < least - 1e-6) { least = c; best = p; }
    }
    return { ...best };
  };
  const junction = (g: BattleGroup, home: V2): V2 | null => {
    const arm = op?.option.kind === 'envelop' && !inp.dry?.(g) ? /^attack:(-?\d+):(\d)/.exec(m.given[g.id] ?? '') : null;
    if (!arm || Number(arm[1]) !== op!.option.id) return null;
    const ax = arm[2] === '1' ? op!.option.axis2! : op!.option.axis;
    const to = ax[ax.length - 1];
    return dist(g.centre, to) < dist(g.centre, home) ? { ...to } : null;
  };
  const reliefs = relieving?.groups ?? [];
  const met = reliefs.find((g) => onRec[g.id]?.key === 'relief' && (g.state === 'engaged' || g.state === 'done' || g.state === 'blocked'));
  // (WHERE IT BREAKS OUT TO is asked anew when that is no way out any more: the line has moved, that pincer is over, nobody comes to relieve it, or it has arrived and is still cut off)
  const lineM = (p: V2): number => stretches.reduce((d, s) => (s.id < 0 ? d : Math.min(d, dist(p, nearOn(p, s.area)))), Infinity);
  for (const id of Object.keys(m.outward ?? {}).map(Number)) {
    const g = groups.find((x) => x.id === id && x.state === 'cut');
    const o = m.outward![id];
    const good = o.op !== undefined ? op?.option.id === o.op : o.relief ? reliefs.length > 0 : lineM(o.to) <= FORCE.attackDepthM;
    if (!g || !good || dist(g.centre, o.to) <= FORCE.sameAreaM) delete m.outward![id];
  }
  // ONE OF THOSE WHO REFIT DOES IT AT THE COMMAND POST: it stands still anyway, and no group fit to fight need man the post while it mends
  // (mendsAtPost). The nearest that has no place yet and has a way there; who is stopped on the way or cut off leaves it to the next.
  if (inp.home) {
    const home = inp.home;
    const mend = (m.refitAt ??= {});
    const mending = fighting.filter((g) => !!refit[g.id] && !tasks.has(g.id));
    const holder = mending.find((g) => mend[g.id] && dist(mend[g.id], home) < 1);
    if (holder && (holder.state === 'cut' || (holder.state === 'blocked' && dist(holder.centre, home) > FORCE.refitDepthM))) delete mend[holder.id];
    else if (!holder) {
      const next = mending.filter((g) => !mend[g.id] && g.state !== 'cut' && g.state !== 'blocked' && (!inp.way || inp.way(g, { a: home, b: home, depthM: FORCE.refitDepthM }))).sort((p, q) => arrive(p, home) - arrive(q, home) || p.id - q.id)[0];
      if (next) mend[next.id] = { ...home };
    }
  }
  for (const g of fighting) {
    if (tasks.has(g.id)) continue;
    // (by its own state: a spent group refits where it stands, a cut one breaks out toward the nearest stretch of ours)
    const cut = g.state === 'cut';
    const waits = cut && g.kind === 'infantry' && !inp.dry?.(g) && relief?.of === g.id && reliefs.length > 0 && !met && !m.outward?.[g.id];
    if (cut && !waits && !m.outward?.[g.id]) {
      const toRelief = relief?.of === g.id && met;
      const home = toRelief ? { ...met.centre } : homeward(g);
      const on = junction(g, home);
      // (no line to go to: it holds where it stands, and asks again)
      if (on || toRelief || dist(home, g.centre) > FORCE.sameAreaM) (m.outward ??= {})[g.id] = { from: { ...g.centre }, to: on ?? home, ...(on ? { op: op!.option.id } : toRelief ? { relief: true } : {}) };
    }
    if (waits) {
      keyed.push([g, `awaits:${g.id}`, need({ key: '', kind: 'hold', area: { a: { ...g.centre }, b: { ...g.centre }, depthM: 200 }, facing: Math.atan2(resAt.z - g.centre.z, resAt.x - g.centre.x), level: 3, why: 'plan.awaitsRelief' })]);
      continue;
    }
    const way = cut ? m.outward?.[g.id] : null;
    const to = way?.to ?? (cut ? g.centre : undefined);
    // (a refit goes where its replacements reach it: where it stands, or toward the capital until it is within their reach; the place is
    // named once)
    const mend = (m.refitAt ??= {});
    if (!cut && !mend[g.id]) { const b = inp.base; const d = b ? dist(g.centre, b.at) : 0; mend[g.id] = b && d > b.reachM ? { x: b.at.x + ((g.centre.x - b.at.x) * b.reachM) / d, z: b.at.z + ((g.centre.z - b.at.z) * b.reachM) / d } : { ...g.centre }; }
    const area: Area = { a: { ...(to ?? mend[g.id]) }, b: { ...(to ?? mend[g.id]) }, depthM: FORCE.refitDepthM };
    const atPost = !cut && !!inp.home && dist(mend[g.id], inp.home) < 1;
    keyed.push([g, cut ? `breakout:${g.id}` : `refit:${g.id}`, need({ key: '', kind: cut ? 'breakout' : atPost ? 'hold' : 'reserve', area, facing: to ? Math.atan2(to.z - g.centre.z, to.x - g.centre.x) : 0, level: cut ? 3 : 0, ...(way ? { axis: [{ ...way.from }, { ...way.to }] } : {}), why: cut ? 'plan.breakout' : 'plan.refit' })]);
  }
  // the guns go where fire is needed (gunsDeal.ts); before a fact speaks, to the main effort, else the attack the player ordered himself, else the most threatened stretch; their area is where they stand to fire (groupFires.firingArea)
  const his = groups.filter((g) => g.task?.byPlayer && g.task.kind === 'attack' && g.kind !== 'artillery' && g.state !== 'done' && g.state !== 'spent' && g.state !== 'cut').sort((p, q) => q.task!.level - p.task!.level || p.id - q.id)[0];
  // (a line by its stretches, not by the plan's rows: a row may be a run of them, or be held by a neighbour's group, and the enemy stands before one)
  const told1 = (n: Need): GroupTask => tasks.get(n.groups[0].id)!;
  const fireRows: (FireRow & { level: Level; opId?: number; by: number; ground: Pick<GroupTask, 'kind' | 'area' | 'facing' | 'axis'> })[] = [];
  if (inp.inReach && inp.firingArea) {
    const place = (ground: (typeof fireRows)[number]['ground']) => (g: BattleGroup, on: boolean): Area | null => inp.firingArea!(ground as GroupTask, g, on);
    for (const n of [...firstNeeds, ...counters]) if (n.groups.length > 0) {
      const formsIn = Math.max(...n.groups.map((g) => { const from = tasks.get(g.id)?.axis?.[0] ?? n.axis?.[0]; return from ? arrive(g, from) : 0; }));
      fireRows.push({ key: n.key, level: n.level, opId: n.opId, by: ids(n)[0], ground: told1(n), line: false, main: firstNeeds.includes(n), now: !!n.go, formsIn, area: place(told1(n)) });
    }
    if (his) fireRows.push({ key: `player:${his.task!.id}`, level: his.task!.level, by: his.id, ground: his.task!, line: false, now: true, his: true, formsIn: 0, area: place(his.task!) });
    const holders = fighting.filter((g) => { const k = tasks.get(g.id)?.kind; return k === 'hold' || k === 'screen'; });
    for (const n of holds) for (const id of runOf.get(n.stretch!) ?? [n.stretch!]) {
      const s = inp.stretches.find((x) => x.id === id);
      const c = mid(s?.area ?? n.area);
      const off = (g: BattleGroup): number => dist(nearOn(c, tasks.get(g.id)!.area), c);
      const by = holders.reduce<BattleGroup | null>((x, g) => (!x || off(g) < off(x) ? g : x), null);
      if (!by) continue;
      const ground = { kind: 'hold' as const, area: s?.area ?? n.area, facing: s?.facing ?? n.facing };
      fireRows.push({ key: `hold:${id}`, level: n.level, by: by.id, ground, line: true, now: !!(s?.attacked ?? n.hot), soon: !!s?.threatened, formsIn: 0, area: place(ground) });
    }
  }
  const dealt = dealGuns(guns, fireRows, { mass: lead && op ? Math.max(1, Math.min(gunMass(guns.length, inp.style?.reserve), batteriesFor(op.option.axisEnemy ?? op.option.enemy, 4))) : 1, had: (g) => (m.given[g.id]?.startsWith(`support:${g.id}:`) ? m.given[g.id].slice(`support:${g.id}:`.length) : undefined), called: (g) => m.called?.[g.id], inReach: inp.inReach ?? (() => 0), arrive: (g, a) => arrive(g, mid(a)), clear: inp.gunsWay });
  m.called = Object.fromEntries([...dealt].filter(([, r]) => r.called).map(([id, r]) => [id, r.key]));
  m.dealtFor = lead?.key;
  const standing = (g: BattleGroup): Area => ({ a: { ...g.centre }, b: { ...g.centre }, depthM: 200 });
  // (no ground of ours to fire from, or no way there: they stay where they are)
  const forGuns = (t: GroupTask, g: BattleGroup): Area => { const a = inp.firingArea?.(t, g); return a && (inp.gunsWay?.(g, a, false) ?? true) ? a : standing(g); };
  for (const g of guns) {
    if (his && !lead && !dealt.has(g.id)) {
      const t = his.task!;
      keyed.push([g, `support:${g.id}:player:${t.id}`, need({ key: '', kind: 'support', area: forGuns(t, g), facing: t.facing, level: t.level, supports: his.id, why: 'plan.support' })]);
      continue;
    }
    const row = fireRows.find((x) => x.key === dealt.get(g.id)?.key);
    const what = lead ?? holds.find((n) => n.hot && n.groups.length > 0) ?? holds.find((n) => n.groups.length > 0);
    const supported = !row && what ? tasks.get(what.groups[0].id) : undefined;
    const area = row ? dealt.get(g.id)!.area : supported ? forGuns(supported, g) : standing(g);
    keyed.push([g, row || what ? `support:${g.id}:${row?.key ?? what!.key}` : `support:${g.id}`, need({ key: '', kind: 'support', area, facing: row?.ground.facing ?? what?.facing ?? 0, level: row?.level ?? what?.level ?? 0, opId: row ? row.opId : what?.opId, supports: row?.by ?? (what ? ids(what)[0] : undefined), why: 'plan.support' })]);
  }
  for (const [g, key, n] of keyed) { const t = taskOf(m, key, n); tasks.set(g.id, t); m.given[g.id] = key; note(g, key, key, t, n.why); told.set(g.id, { key, part: key, id: t.id, rev: t.revision }); why.set(g.id, n.why); }
  for (const k of Object.keys(onRec)) delete onRec[Number(k)];
  for (const [id, r] of told) onRec[id] = r;
  for (const id of Object.keys(m.given).map(Number)) if (!tasks.has(id) || tasks.get(id)!.byPlayer) delete m.given[id];
  // (by the kind and level of the task, whoever gave it. WHO IS OUT OF THE FIGHT COMES WITH THE MAIN EFFORT, the player's group too: it fights again only
  // once it is full, and with less weight it waited as long as the effort lost anybody)
  const refill = new Map<number, number>();
  const worn = new Set(groups.filter((g) => g.state === 'spent' || refit[g.id]).map((g) => g.id));
  const atSea = new Map(groups.filter((g) => g.sea).map((g) => [g.id, g.sea!.stage === 'port' ? FORCE.refillHot : 0])); // (nobody can come after them; who waits at the quay fills up)
  for (const [id, t] of tasks) refill.set(id, atSea.get(id) ?? (worn.has(id) ? FORCE.refillMain : t.kind === 'attack' && t.level >= 2 ? FORCE.refillMain : t.kind === 'exploit' || ((t.kind === 'hold' || t.kind === 'block') && t.level >= 2) ? FORCE.refillHot : t.kind === 'garrison' ? FORCE.refillGuard : 1));
  // (WHO COULD RAID AS WELL: an effort is under way, it and the reserve have what they want, and a row has fast groups beyond its own need)
  delete m.over;
  m.short = !op || firstNeeds.some((n) => n.got < n.want - slack);
  if (op && [...firstNeeds, ...feeds, ...blocks, reserve].every((n) => n.got >= n.want - slack)) {
    m.over = [reserve, op.through ? null : second, ...holds.filter((n) => !n.hot && n.kind !== 'pin')].flatMap((n) => {
      let more = n ? n.got - n.want : 0;
      return (n?.groups ?? []).filter((g) => g.kind === 'armour' && more >= w(g) && ((more -= w(g)), true)).map((g) => g.id);
    });
  }
  const account: Record<string, number> = {};
  const add = (k: string, v: number): void => { if (v > 0) account[k] = Math.round((account[k] ?? 0) + v); };
  for (const n of holds) { if (n.stretch !== undefined && n.stretch < 0) add('home', n.got); else if (n.kind === 'pin') add('pin', n.got); else { add('floor', Math.min(n.got, n.floor)); add('holdAbove', Math.max(0, n.got - n.floor)); } }
  add('first', [...firstNeeds, ...feeds].reduce((x, n) => x + n.got, 0));
  add('second', second?.got ?? 0);
  add('shoulder', shoulders.reduce((x, n) => x + n.got, 0));
  add('reserve', reserve.got + meets.reduce((x, n) => x + n.got, 0));
  add('counter', counters.reduce((x, n) => x + n.got, 0));
  add('ring', blocks.reduce((x, n) => x + n.got, 0) + (reduce?.got ?? 0));
  add('take', takes.reduce((x, n) => x + n.got, 0));
  add('raid', groups.reduce((x, g) => x + (g.kind === 'raiders' ? w(g) : 0), 0)); // (beside the total: it is none of the army the plan deals)
  add('escort', escorts.reduce((x, n) => x + n.got, 0));
  add('refit', fighting.filter((g) => !fit.includes(g)).reduce((x, g) => x + w(g), 0));
  add('total', fighting.reduce((x, g) => x + w(g), 0));
  const main = op ? { option: op.option, phase: op.phase, ratio: firstNeeds.map((n, k) => n.got / (enemyOf(op.option, k) * mul(op.option))), first: firstNeeds.map((n) => ids(n)), second: second ? ids(second) : [], entries: entries.map((s) => s.id) } : null;
  m.still = !m.op;
  return { tasks, main, reserve: ids(reserve), risk, why, refill, refused, account, idle: main ? '' : idle };
}

/** Is `key` a row `word` of operation `id` (the number whole: 1 is not 10)? */
const ofOp = (key: string, word: string, id: number): boolean => key === `${word}:${id}` || key.startsWith(`${word}:${id}:`);

/** The task of a need: the same number while it is the same task; its revision counts up when its area, kind or supported group changed. `go` is a flag: it does not. */
function taskOf(m: PlanMemory, key: string, n: Need, live = false): GroupTask {
  const old = m.tasks[key];
  // (the same area: its ends moved little, or — a stretch that follows the cut of the line — the new ground lies along the old for most of its length)
  const lenNew = dist(n.area.a, n.area.b);
  const along = !!old && lenNew > 1 && (n.kind === 'hold' || n.kind === 'screen' || n.kind === 'pin') && shared({ a: n.area.a, b: n.area.b, facing: 0 }, { a: old.a, b: old.b, facing: 0 }) >= lenNew * FORCE.sameShare && dist(old.a, old.b) <= lenNew / FORCE.sameShare;
  // (ground that moved by less than its own depth is the same ground for those who stand in it)
  const same = Math.max(FORCE.sameAreaM, n.area.depthM);
  const moved = !old || (!along && (dist(old.a, n.area.a) > same || dist(old.b, n.area.b) > same));
  // (hold and screen are one standing on the same ground: the kind is read live by those who stand there, like the level. A PIN names
  // the enemy's ground and has an axis from ours: a revision of its own, so its row of fire is laid anew, before our line)
  const sig = `${n.kind === 'hold' || n.kind === 'screen' ? 'line' : n.kind}:${n.supports ?? ''}${n.again ? `:again${n.again}` : ''}`;
  const rec = !old ? { id: m.seq++, revision: 1, a: { ...n.area.a }, b: { ...n.area.b }, sig } : moved || old.sig !== sig ? { id: old.id, revision: old.revision + 1, a: moved ? { ...n.area.a } : old.a, b: moved ? { ...n.area.b } : old.b, sig } : old;
  // (A SECTOR'S GROUND IS GIVEN AS IT IS: its boundaries move by whole lanes, and those below follow a ground that
  // slides under one number and one revision; a new revision is a jump — somebody came beside it, or left)
  if (live) { rec.a = { ...n.area.a }; rec.b = { ...n.area.b }; }
  m.tasks[key] = rec;
  // (an area that only trembled is given as it was: those below compare revisions, not coordinates)
  return { id: rec.id, kind: n.kind, area: { a: rec.a, b: rec.b, depthM: n.area.depthM }, facing: n.facing, ...(n.axis ? { axis: n.axis } : {}), ...(n.opId !== undefined ? { opId: n.opId } : {}), ...(n.echelon !== undefined ? { echelon: n.echelon } : {}), ...(n.go !== undefined ? { go: n.go } : {}), ...(n.supports !== undefined ? { supports: n.supports } : {}), ...(n.fallback && (n.kind === 'hold' || n.kind === 'screen') ? { fallback: n.fallback } : {}), level: n.level, byPlayer: false, revision: rec.revision };
}
