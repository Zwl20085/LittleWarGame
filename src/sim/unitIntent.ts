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
}

/** Who may take a unit from whom: the higher number wins; equal does not. The player's direct order beats all: a unit under one is struck off by its mission at that mission's next look. */
export const OWNER_PRIORITY: Record<MissionOwner | 'front' | 'player', number> = { front: 0, sector: 40, reserve: 50, axis: 60, counter: 70, player: 100 };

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
export function transfer<U extends Owned>(u: U, to: Omit<UnitIntent, 'holdUntil' | 'facing' | 'mayHalt' | 'successM'> & Partial<UnitIntent> | null, reason: string): boolean {
  const cur = u.intent;
  if (to) {
    if (u.manual || u.hp <= 0) return false;
    if (cur && (cur.owner !== to.owner || cur.missionId !== to.missionId) && OWNER_PRIORITY[cur.owner] >= OWNER_PRIORITY[to.owner]) return false;
  }
  if (cur && (!to || cur.owner !== to.owner || cur.missionId !== to.missionId)) (releases.get(cur.owner) as ((u: U, reason: string) => void) | undefined)?.(u, reason);
  if (!to) {
    u.intent = undefined;
    sectorHeld.delete(u);
    sectorScreen.delete(u);
    return true;
  }
  u.intent = { successM: 30, mayHalt: 'free', holdUntil: 0, facing: null, ...to, goal: { ...to.goal } };
  sectorHeld.add(u);
  sectorScreen.add(u);
  return true;
}

/** Is `u` a mission's (not its front's to plan with, not anybody's to take)? */
export const owned = (u: Owned): boolean => !!u.intent;
export const ownedBy = (u: Owned, owner: MissionOwner, missionId?: number): boolean => !!u.intent && u.intent.owner === owner && (missionId === undefined || u.intent.missionId === missionId);

/** On its way back on a withdrawal: it does not stop to fight until it is at its goal. */
export function withdrawing(u: { intent?: UnitIntent; pos: V2 }): boolean {
  const i = u.intent;
  return !!i && i.stance === 'withdraw' && Math.hypot(u.pos.x - i.goal.x, u.pos.z - i.goal.z) > i.successM;
}
