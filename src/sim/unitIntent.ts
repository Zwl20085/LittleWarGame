import { clearReflex, mayTake, ORDER_COUNT, ORDER_PRIORITY, tenureHolds, type Level } from './orderPriority';
import { sectorHeld, sectorScreen } from './sectorTable';
import type { V2 } from './vec';

/**
 * 6.0 UnitIntent and ownership (docs/AI_DESIGN.md sections 1 and 2, package P1).
 *
 * A MISSION (a sector, a reserve, an arm of an operation) gives its units an INTENT: where to be, in what stance,
 * whether it may halt to fight, until when it holds. The unit stays under the one reflex ladder (behavior.decide,
 * squadLadder): the intent is what the ladder and the front's slot machinery read in place of the front's posture.
 * It is NOT a manual order: `Unit.manual` is the player's direct order only.
 *
 * ONE door for ownership: `transfer(unit, mission, reason)`. A unit with an intent belongs to that mission and is
 * marked so that no other planner draws on it (sectorTable.sectorScreen, which every planner that takes line units
 * already asks through onScreen()). A mission of higher priority may take it; the loser is told (`onRelease`).
 */
export type Stance = 'march' | 'advance' | 'assault' | 'hold' | 'delay' | 'withdraw';
export type MissionOwner = 'sector' | 'reserve' | 'fire' | 'axis' | 'counter' | 'arrow';

export interface UnitIntent {
  owner: MissionOwner;
  /** The mission's task id on the HQ's board. */
  missionId: number;
  goal: V2;
  /** Within this of the goal the unit is there (m). */
  successM: number;
  stance: Stance;
  /** free: it fights from where it is when it meets the enemy; bounds: it halts only at its goal; never: it does not stop to fight (a withdrawal). */
  mayHalt: 'free' | 'bounds' | 'never';
  /** It does not go forward from its goal before this (game s). */
  holdUntil: number;
  facing: number | null;
  /** deliberate: it waits for support and for its group (the default); fast: it does not wait after a check and marches in column when no enemy is near (a pursuit, an exploitation, a reserve on its way). */
  tempo: 'deliberate' | 'fast';
  /** orderPriority.ts: the level of the command this unit is on (absent: normal), since when the mission has it (game s), when that command was given, and whom it was taken from (`owner#mission`; absent: from nobody). */
  level?: Level;
  since?: number;
  orderAt?: number;
  from?: string;
}

/** Who may take a unit from whom: the higher number wins; equal does not. The player's direct order beats all: a unit under one is struck off by its mission at that mission's next look. */
export const OWNER_PRIORITY: Record<MissionOwner | Claimant | WorksKind | 'front' | 'player', number> = { front: 0, detach: 30, sector: 40, rear: 45, reserve: 50, works: 55, fire: 58, axis: 60, crossing: 65, counter: 70, home: 80, arrow: 90, player: 100 };

/**
 * Planners that take units WITHOUT a mission intent of their own (they write `opRole`, `spearhead` or a task): `detach`
 * = garrisons, occupations, raids, hunts, screens, rear guards, manoeuvre / infiltration / siege parties, spearheads;
 * `rear` = the answer to a raid behind the line: it may draw on a sector's squads (infiltration.ts takes them from quiet
 * sectors only), not on a reserve or an operation;
 * `home` = the defence of the capital. They ask `claim()` before they write.
 */
export type Claimant = 'detach' | 'rear' | 'home';

/**
 * ENGINEERS AT WORK are inside the door too. An engineer on a live works job (structures.assignJob, a road / rail job)
 * is held as `works`; one on a crossing errand (charges on a bridge, an ordered pontoon, a breach for an attack, the
 * repair of a fallen bridge) as `crossing`. The registries that give those jobs call `holdWorks` when they assign and
 * renew; the hold lapses with the job. `takeable` and `transfer` refuse a taker of the same or a lower priority
 * (a detachment, a sector, a reserve never get an engineer at work; an axis gets one off a works job, not off a
 * crossing; a counter-stroke, the home guard and the player get any), and a taker that wins has the job dropped
 * (`onWorksRelease`). The job-givers themselves take only FREE engineers (`freeForWorks`) unless the order named one.
 */
export type WorksKind = 'works' | 'crossing';
interface WorksHold { kind: WorksKind; until: number }
const worksHolds = new WeakMap<object, WorksHold>();
/** The sim time the door reads holds by: set at every planner entry and unit think (the world being stepped). */
/** The works clock. Written by sim.step at its start and after its tick (the one regular writer); the planners' entries that tests call without a step set it too. */
let ownNow = 0;
export const setOwnClock = (now: number): void => { ownNow = now; };
export function holdWorks(u: object, kind: WorksKind, until: number): void {
  const h = worksHolds.get(u);
  // (a crossing errand is not downgraded by a works job renewed beside it)
  if (h && h.kind === 'crossing' && kind === 'works' && h.until >= ownNow) return;
  worksHolds.set(u, { kind, until });
}
/** The registry's own end of a job (no one is told). `kind`: only a hold of that kind. */
export function endWorks(u: object, kind?: WorksKind): void {
  if (!kind || worksHolds.get(u)?.kind === kind) worksHolds.delete(u);
}
export function worksOf(u: object, now: number = ownNow): WorksKind | null {
  const h = worksHolds.get(u);
  return h && now <= h.until ? h.kind : null;
}
const worksReleases: ((u: never, reason: string) => void)[] = [];
/** A job registry says how it is told that a higher owner took its engineer. */
export function onWorksRelease<U>(fn: (u: U, reason: string) => void): void {
  worksReleases.push(fn as (u: never, reason: string) => void);
}
function releaseWorks(u: object, reason: string): void {
  if (!worksHolds.delete(u)) return;
  OWN_COUNT.worksReleased++;
  for (const fn of worksReleases) fn(u as never, reason);
}
/** May a job-giver take `u` for works: nobody's (no mission, no role, no spearhead, no direct order, no crossing errand)? */
export const freeForWorks = (u: Owned & { opRole: string; spearhead: unknown }): boolean =>
  !u.manual && !u.intent && u.opRole === 'line' && !u.spearhead && worksOf(u) !== 'crossing';

/** Lab / test counters of the ownership door (reset by the caller). `takenWithoutTransfer` must stay 0. */
export const OWN_COUNT = { takenWithoutTransfer: 0, claimRefused: 0, claimed: 0, transfers: 0, released: 0, worksRefused: 0, worksReleased: 0 };

interface Owned { intent?: UnitIntent; manual: unknown; hp: number; orderLevel?: Level }

type Release = (u: never, reason: string) => void;
const releases = new Map<MissionOwner, Release>();
/** A mission kind says how it is told that it lost a unit (called once, by its module). */
export function onRelease<U extends Owned>(owner: MissionOwner, fn: (u: U, reason: string) => void): void {
  releases.set(owner, fn as unknown as Release);
}

/**
 * Give `u` to a mission (or, with `to` null, back to its front). False when the unit is under the player's direct
 * order or belongs to a mission of the same or a higher priority. The mission it leaves is told why.
 */
export function transfer<U extends Owned>(u: U, to: Omit<UnitIntent, 'holdUntil' | 'facing' | 'mayHalt' | 'successM' | 'tempo'> & Partial<UnitIntent> | null, reason: string): boolean {
  const cur = u.intent;
  if (to) {
    if (u.manual || u.hp <= 0) return false;
    if (cur && (cur.owner !== to.owner || cur.missionId !== to.missionId)) {
      // orderPriority.ts, THE comparison: band, then level, then the older command keeps the unit; and tenure
      if (!mayTake({ band: OWNER_PRIORITY[to.owner], level: to.level, at: to.orderAt }, { band: OWNER_PRIORITY[cur.owner], level: cur.level, at: cur.orderAt })) return false;
      // (a higher BAND takes at once; tenure holds only against a command of the same band that wins by its level)
      if (OWNER_PRIORITY[cur.owner] === OWNER_PRIORITY[to.owner]) {
        if (tenureHolds(to.owner, to.level, cur.since ?? -1e9, ownNow)) { ORDER_COUNT.tenureRefused++; return false; }
        ORDER_COUNT.levelTakes++;
      }
    }
    // An engineer at work: a mission of the same or a lower priority does not get it; a higher one has the job dropped.
    // (a mission's own engineer given an errand by that mission keeps both: the mission's renewals pass)
    const w = worksOf(u);
    if (w && !(cur && cur.owner === to.owner && cur.missionId === to.missionId)) {
      if (OWNER_PRIORITY[w] >= OWNER_PRIORITY[to.owner]) { OWN_COUNT.worksRefused++; return false; }
      releaseWorks(u, reason);
    }
  }
  const changes = !!cur && (!to || cur.owner !== to.owner || cur.missionId !== to.missionId);
  if (changes) {
    if (ownNow - (cur!.since ?? -1e9) < ORDER_PRIORITY.tenureS) ORDER_COUNT.shortStays++;
    // (the intent is gone before the loser is told: its own clean-up may ask who owns the unit)
    u.intent = undefined;
    OWN_COUNT.released++;
    (releases.get(cur!.owner) as ((u: U, reason: string) => void) | undefined)?.(u, reason);
  }
  if (!to) {
    u.intent = undefined;
    sectorHeld.delete(u);
    sectorScreen.delete(u);
    return true;
  }
  if (!cur || changes) OWN_COUNT.transfers++;
  // (a renewal by the unit's own mission keeps since when it has it and from whom; a handover goes from owner to owner)
  const kept = cur && !changes;
  u.intent = {
    successM: 30, mayHalt: 'free', holdUntil: 0, facing: null, tempo: 'deliberate', ...to, goal: { ...to.goal },
    since: kept ? cur.since ?? ownNow : ownNow, from: kept ? cur.from : changes ? `${cur!.owner}#${cur!.missionId}` : undefined,
  };
  sectorHeld.add(u);
  // (a sector keeps its own roll of who is its SCREEN: squads above the screen may be drawn on by the attack force)
  if (to.owner !== 'sector') sectorScreen.add(u);
  return true;
}

/**
 * May a planner without a mission of its own (`by`) take `u` now? The ONE predicate every such taker asks before it
 * writes `opRole`, `spearhead` or its task (docs/AI_DESIGN.md axiom 1). False for a unit under the player's direct
 * order and for a unit of a mission of the same or a higher priority.
 */
export function takeable(u: Owned, by: Claimant): boolean {
  if (u.manual) return false;
  const w = worksOf(u);
  if (w && OWNER_PRIORITY[w] >= OWNER_PRIORITY[by]) return false;
  return !u.intent || OWNER_PRIORITY[u.intent.owner] < OWNER_PRIORITY[by];
}

/** `takeable`, and the mission the unit leaves is told (transfer). Call it where the unit is taken. */
export function claim<U extends Owned>(u: U, by: Claimant): boolean {
  if (!takeable(u, by)) { if (u.intent) OWN_COUNT.claimRefused++; else if (worksOf(u)) OWN_COUNT.worksRefused++; return false; }
  if (u.intent) { OWN_COUNT.claimed++; transfer(u, null, by); }
  releaseWorks(u, by);
  return true;
}

/** An order NAMED `u` for an errand (the engineers of a demolition or pontoon order): its mission, if it has one, is told. */
export function takeNamed<U extends Owned>(u: U): void {
  if (u.intent) transfer(u, null, 'named');
}

/** The player gives `u` a direct order: whatever mission holds it is told at once (commands/units.ts). */
export function playerTakes<U extends Owned>(u: U): void {
  clearReflex(u);
  if (u.intent) transfer(u, null, 'player');
  releaseWorks(u, 'player');
}

/**
 * The audit of axiom 1, at every unit think (behavior.thinkUnit): a mission's unit that somebody gave another role or a
 * spearhead target without asking was TAKEN WITHOUT TRANSFER. It is counted (tests assert 0) and the mission is told,
 * so that the state is whole again.
 */
export function auditOwned<U extends Owned & { opRole: string; spearhead: unknown }>(u: U): void {
  // (an engineer at work that somebody gave a spearhead target or an errand role past the door: the same fault)
  if (worksOf(u) && (u.spearhead || (u.opRole !== 'line' && u.opRole !== 'garrison'))) {
    OWN_COUNT.takenWithoutTransfer++;
    releaseWorks(u, 'takenWithoutTransfer');
  }
  if (!u.intent || (u.opRole === 'line' && !u.spearhead)) return;
  OWN_COUNT.takenWithoutTransfer++;
  transfer(u, null, 'takenWithoutTransfer');
}

/**
 * What the unit panel shows of the door (snapshot.ts packs it into one number and two more): the band of who commands the
 * unit now (0: its front), the level, the mission, since when, and the band it was taken from (0: nobody).
 */
export interface OrderView { band: number; level: number; mission: number; since: number; from: number; /** the level of the player's direct orders to this unit (1: normal) */ own: number }
export const bandName = (band: number): string => (Object.keys(OWNER_PRIORITY) as (keyof typeof OWNER_PRIORITY)[]).find((k) => OWNER_PRIORITY[k] === band) ?? 'front';
export function orderView(u: Owned): OrderView {
  const own = ORDER_PRIORITY.level[u.orderLevel ?? 'normal'];
  if (u.manual) return { band: OWNER_PRIORITY.player, level: own, mission: -1, since: -1, from: 0, own };
  const i = u.intent;
  if (!i) { const w = worksOf(u); return { band: w ? OWNER_PRIORITY[w] : 0, level: 1, mission: -1, since: -1, from: 0, own }; }
  const from = i.from ? OWNER_PRIORITY[i.from.split('#')[0] as MissionOwner] ?? 0 : 0;
  return { band: OWNER_PRIORITY[i.owner], level: ORDER_PRIORITY.level[i.level ?? 'normal'], mission: i.missionId, since: i.since ?? -1, from, own };
}
export const packOrder = (v: OrderView): number => v.band + 1000 * v.level + 10000 * v.from + 1e6 * v.own;
export const unpackOrder = (n: number, mission: number, since: number): OrderView => ({ band: n % 1000, level: Math.floor(n / 1000) % 10, from: Math.floor(n / 10000) % 100, own: Math.floor(n / 1e6), mission, since });

/** The owner as a number, for state hashes (0: none). */
export const ownerCode = (u: { intent?: UnitIntent }): number => (u.intent ? OWNER_PRIORITY[u.intent.owner] : 0);

/** Is `u` a mission's (not its front's to plan with, not anybody's to take)? */
export const owned = (u: Owned): boolean => !!u.intent;
export const ownedBy = (u: Owned, owner: MissionOwner, missionId?: number): boolean => !!u.intent && u.intent.owner === owner && (missionId === undefined || u.intent.missionId === missionId);

/**
 * READERS of the intent's fields (every field has one; a field nobody reads is deleted):
 *   goal, successM  behavior.decide (through the front's / the party's slot overlay), squadLadder.anchorOf, `withdrawing`
 *   stance          squadLadder.roleOf (assault: spearhead row; advance / march: line row; hold, delay, withdraw: hold row)
 *   mayHalt         never: `withdrawing` (it does not stop to fight on its way: behavior.decide, squadLadder.leaving);
 *                   bounds: `byBounds` (fireHalt.forwardOrder: from the first contact on it goes on by bounds, it does
 *                   not settle into a fire fight short of its goal); free: the ladder's own choice
 *   holdUntil       a `delay` (a rearguard) stands and fights where it is until then: `standsFast` (squadLadder.beatenOff:
 *                   it does not back out of a fire fight it is losing); its mission then sends it after the others
 *   facing          crew weapons set up at the goal turn their gun to it (behaviorCrew); rifle squads deploy their
 *                   frontage across it (sectors.ts, squadFrontage.ts)
 *   tempo           fast: `hurries` (fireHalt.presses: it does not wait out a check before it bounds on)
 */
const away = (u: { intent?: UnitIntent; pos: V2 }): boolean => !!u.intent && Math.hypot(u.pos.x - u.intent.goal.x, u.pos.z - u.intent.goal.z) > u.intent.successM;

/** On its way and not to stop for a fight until it is at its goal: a withdrawal, or any mission that may never halt. */
export function withdrawing(u: { intent?: UnitIntent; pos: V2 }): boolean {
  const i = u.intent;
  return !!i && (i.stance === 'withdraw' || i.mayHalt === 'never') && away(u);
}

/** Going forward for a mission that halts only at its goal: by bounds from the first contact on. */
export function byBounds(u: { intent?: UnitIntent; pos: V2 }): boolean {
  const i = u.intent;
  return !!i && i.mayHalt === 'bounds' && (i.stance === 'advance' || i.stance === 'assault' || i.stance === 'march') && away(u);
}

/** A rearguard whose time is not up: it stands. */
export const standsFast = (u: { intent?: UnitIntent }, now: number): boolean => !!u.intent && u.intent.stance === 'delay' && now < u.intent.holdUntil;

/** A mission in a hurry (a pursuit, an exploitation, a reserve on its way). */
export const hurries = (u: { intent?: UnitIntent }): boolean => u.intent?.tempo === 'fast';
