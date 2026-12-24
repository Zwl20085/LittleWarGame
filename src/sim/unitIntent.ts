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
export type MissionOwner = 'sector' | 'reserve' | 'axis' | 'counter';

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
}

/** Who may take a unit from whom: the higher number wins; equal does not. The player's direct order beats all: a unit under one is struck off by its mission at that mission's next look. */
export const OWNER_PRIORITY: Record<MissionOwner | Claimant | 'front' | 'player', number> = { front: 0, detach: 30, sector: 40, reserve: 50, axis: 60, counter: 70, home: 80, player: 100 };

/**
 * Planners that take units WITHOUT a mission intent of their own (they write `opRole`, `spearhead` or a task): `detach`
 * = garrisons, occupations, raids, hunts, screens, rear guards, manoeuvre / infiltration / siege parties, spearheads;
 * `home` = the defence of the capital. They ask `claim()` before they write.
 */
export type Claimant = 'detach' | 'home';

/** Lab / test counters of the ownership door (reset by the caller). `takenWithoutTransfer` must stay 0. */
export const OWN_COUNT = { takenWithoutTransfer: 0, claimRefused: 0, claimed: 0, transfers: 0, released: 0 };

interface Owned { intent?: UnitIntent; manual: unknown; hp: number }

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
    if (cur && (cur.owner !== to.owner || cur.missionId !== to.missionId) && OWNER_PRIORITY[cur.owner] >= OWNER_PRIORITY[to.owner]) return false;
  }
  const changes = !!cur && (!to || cur.owner !== to.owner || cur.missionId !== to.missionId);
  if (changes) {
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
  u.intent = { successM: 30, mayHalt: 'free', holdUntil: 0, facing: null, tempo: 'deliberate', ...to, goal: { ...to.goal } };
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
  return !u.intent || OWNER_PRIORITY[u.intent.owner] < OWNER_PRIORITY[by];
}

/** `takeable`, and the mission the unit leaves is told (transfer). Call it where the unit is taken. */
export function claim<U extends Owned>(u: U, by: Claimant): boolean {
  if (!takeable(u, by)) { if (u.intent) OWN_COUNT.claimRefused++; return false; }
  if (u.intent) { OWN_COUNT.claimed++; transfer(u, null, by); }
  return true;
}

/** The player gives `u` a direct order: whatever mission holds it is told at once (commands/units.ts). */
export function playerTakes<U extends Owned>(u: U): void {
  if (u.intent) transfer(u, null, 'player');
}

/**
 * The audit of axiom 1, at every unit think (behavior.thinkUnit): a mission's unit that somebody gave another role or a
 * spearhead target without asking was TAKEN WITHOUT TRANSFER. It is counted (tests assert 0) and the mission is told,
 * so that the state is whole again.
 */
export function auditOwned<U extends Owned & { opRole: string; spearhead: unknown }>(u: U): void {
  if (!u.intent || (u.opRole === 'line' && !u.spearhead)) return;
  OWN_COUNT.takenWithoutTransfer++;
  transfer(u, null, 'takenWithoutTransfer');
}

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
