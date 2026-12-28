import type { V2 } from '../vec';

/**
 * 6.0 THE CONTRACTS OF THE COMMAND STRUCTURE (docs/ARCHITECTURE_6.md, sections 3 and 5).
 *
 *   HQ            the force plan      which battle group does which task           forcePlan.ts
 *   Battle group  a standing body     how: who of it does what, in which area      groupExec.ts   (register: battleGroups.ts)
 *   Unit          one action          where in its area it stands, whom it fights  unitAction.ts  (the only writer of moves)
 *   Movement      the way             movement.ts, crossingArbiter.ts
 *
 * Down goes a task with an AREA, never a point. Up goes a state with a reason. A level decides again only when an
 * event ends the reason for its last decision, not because time has passed.
 */

/** Ground a task covers: a stretch a - b with `depthM` behind it, or (a = b) a place of radius depthM, held all round with the weight toward `facing`. */
export interface Area { a: V2; b: V2; depthM: number }

/** `raiders`: the side's raiding groups (raiders.ts): in no other count of the force plan. */
/** `salvo`, `tactical`, `missile`: a rocket battery, a missile truck (salvoPlan.ts), in none of the plan's counts either. */
export type GroupKind = 'infantry' | 'armour' | 'raiders' | 'artillery' | 'salvo' | 'tactical' | 'missile' | 'guard';
export const batteryKind = (k: GroupKind): boolean => k === 'salvo' || k === 'tactical' || k === 'missile';
/**
 * No kind for small jobs: a group that holds or stands in reserve answers for ALL of its area. It mans the works and towns
 * inside it, digs in, and hunts what has slipped through, with detachments of its own members (UnitTask). A siege is an
 * operation of `block` tasks (the ring) and `attack` tasks in echelons (the storm); relief of a pocket is an `attack`
 * toward it. `raid`: against convoys, rails and economy behind the enemy's line, and back. `take`: walk into a place nobody holds and stay. `pin`: attack by fire only, to hold the enemy opposite where he is.
 */
export type GroupTaskKind = 'hold' | 'attack' | 'exploit' | 'block' | 'screen' | 'garrison' | 'reserve' | 'support' | 'withdraw' | 'breakout' | 'raid' | 'take' | 'pin';
/** The kinds that hold ground where they stand: ONE set for the executor, the fires, the works and the rear's answer. */
export const HOLDING: ReadonlySet<GroupTaskKind> = new Set<GroupTaskKind>(['hold', 'garrison', 'block', 'screen']);
export type Level = 0 | 1 | 2 | 3;

export interface GroupTask {
  id: number;
  kind: GroupTaskKind;
  area: Area;
  /** Toward the enemy (rad). */
  facing: number;
  /**
   * An attack: the way, from the start line to the objective, bends and all (every echelon follows them).
   * The first echelon (echelon 0 or none) of attack / exploit / breakout goes THROUGH along it: ground on the way is not
   * emptied, and it is `done` when its foremost lanes are through the depth of `area` (its far edge), enemies alive beside
   * them or not. An attack with echelon > 0 clears: `done` when `area` is empty. A group attacks as wide as it fills
   * (forcePlanInput `frontage`: lanes two squads deep), never as wide as `area` merely because it is.
   * A point of the way is taken by the foremost squads of the lanes, tanks and rifles alike; a group of armour alone is not
   * tied to the infantry on its strip.
   */
  axis?: V2[];
  /** The operation it belongs to (tasks.ts), and its place in it: echelon 0 goes first. */
  opId?: number;
  echelon?: number;
  /** `support`: the battle group it supports. Its own `area` is where the guns stand, not the ground they fire on. */
  supports?: number;
  /** `support` that supports no group (the player's order to his guns): the ground they are to reach from `area`. */
  at?: V2;
  /**
   * An assault (attack and exploit alike) with `go` undefined starts as soon as it is ready. With `go` false it waits until `go` is
   * set: by the force plan when its arms stand ready and the preparation has fallen (groupFires.preparationOf), by the player's arrow
   * (playerOrders.ts) when the group before it is through.
   */
  go?: boolean;
  /**
   * `hold`: the ground to go back to, chosen by the force plan beforehand. A group that is outweighed or turned goes there by
   * bounds of itself and says so, ONCE: it stays there while the task names the area it left, and a revision with a new `area`
   * is its new position (with a new fallback behind that).
   */
  fallback?: Area;
  level: Level;
  byPlayer: boolean;
  /** Counts up when the task itself changes; units and executors compare it, they do not compare coordinates. */
  revision: number;
}

/**
 * `engaged`: members have exchanged fire a moment ago (assault, hunt and pin as well: an assault that only walks is `moving`).
 * `blocked`: the assault makes no headway any more, or a holder's line cannot hold (a seat lost, nothing to send, nowhere to go
 * back to); a passing pin is not that. `spent`: under half of the most seats the group ever had, whatever its task; it ends when
 * the group is refilled, not when it has arrived somewhere. `done`: the purpose is met (`take`: the place is ours, not: we arrived).
 */
/** `spent` and `blocked`: the executor itself goes over to holding the ground it has, and the force plan gives the next task. */
export type GroupState = 'gathering' | 'moving' | 'ready' | 'engaged' | 'done' | 'blocked' | 'spent' | 'cut';

/**
 * A GROUP THAT GOES OVER THE SEA (landing.ts opens and ends it, naval/seaLift.ts carries it out): while it lasts the group belongs to its landing
 * and to no row of the force plan. The fleet reads it: where to clear the way and what to shell. One ship carries one group.
 */
export interface SeaDuty {
  /** `port`: it lies by the quay, fills up and waits for a goal (none yet, nor a ship); `gather`: it comes to the quay and boards; `sail`; `assault`: the craft are in the water; `ashore`: it fights for `goal`, and holds it until it is joined to the rest by land. */
  stage: 'port' | 'gather' | 'sail' | 'assault' | 'ashore';
  since: number;
  ship: number;
  /** The port it boards in and its quay. */
  from: string;
  quay: V2;
  /** Where the craft run ashore, and where the ship lies off it. */
  beach: V2;
  off: V2;
  /** Into a port of its own (no craft: the ship goes to the quay). */
  port: boolean;
  /** The place it is after (Place.id), where that is, and whether it is the side's now. */
  goal: string;
  to: V2;
  held: boolean;
  byPlayer: boolean;
}

export interface BattleGroup {
  id: number;
  owner: number;
  kind: GroupKind;
  name: string;
  /** Every living field unit is in exactly one group, from its arrival to its end. */
  members: number[];
  task: GroupTask | null;
  state: GroupState;
  /** Why it is in that state, for the HQ and the player (i18n key). */
  reason: string;
  stateAt: number;
  centre: V2;
  /** Strength now / at full establishment. */
  strength: number;
  /** Living members per slot of the establishment (squads, mg, at, mortar, engineer, tank, gun): the force plan needs to know what is missing, not only how much. */
  have: Record<string, number>;
  /** Share of the replacements the force plan wants it to have (1 = usual, 0 = none): the main effort is filled up first. */
  refill: number;
  /** The commander who leads it (groups/groupCommanders.ts); a side has few of them, most groups none. */
  commanderId?: number;
  /** For the group list (groups/groupFacts.ts); nothing in the simulation reads it. */
  facts?: import('./groupFacts').GroupFacts;
  /** The known tanks that reach its foot, and who deals with each (groups/tankDeal.ts). */
  tanks?: import('./tankDeal').TankDeal[];
  /** It goes over the sea, or fights where it landed. */
  sea?: SeaDuty;
  /** It took over these groups since the force plan last looked; the plan empties the list. */
  merged: number[];
  /** The executor's own plan (groupExec.ts), plain data for the save game; nobody else reads it. */
  exec?: import('./groupExec').GroupExec;
}

export type UnitRole = 'assault' | 'base' | 'line' | 'depth' | 'support' | 'reserve' | 'work';
export type UnitPurpose = 'move' | 'hold' | 'take' | 'denyArmour' | 'denyFoot' | 'fireSupport' | 'standBy' | 'build' | 'withdraw';

/**
 * What a group gives a member; kept at `Unit.order6`, so that it is in the save game. `move`: a leg of the group's march,
 * `area` is where the leg ends; fight only when shot at or blocked. Inside `area` the unit is free; standing elsewhere than its middle is not disobedience.
 */
export interface UnitTask {
  groupId: number;
  role: UnitRole;
  purpose: UnitPurpose;
  area: Area;
  facing: number;
  revision: number;
  /** How wide a squad deploys at its place (m); it digs over this width. */
  frontageM?: number;
}

export type ActionKind = 'surrender' | 'rout' | 'orders' | 'survive' | 'fight' | 'place' | 'march' | 'refit' | 'work' | 'idle';

/** `outOfReach`: it is to fire and has no enemy in reach from here; `turnOver`: its fire team's turn to go. */
/** Why an action ends. None of them is "some seconds have passed" alone. */
export type ActionEnd = 'arrived' | 'targetGone' | 'targetSeen' | 'shelled' | 'closeEnemy' | 'taskChanged' | 'blocked' | 'broken' | 'refilled' | 'jobDone' | 'outOfReach' | 'turnOver';

/** A behaviour proposes; `unitAction` chooses one, and it alone moves the unit. */
export interface Proposal {
  kind: ActionKind;
  /** The module that proposes (trace, tests, the unit panel). */
  by: string;
  /** Where to; null: stay. */
  to: V2 | null;
  targetId: number | null;
  /** Within its kind: the higher goes first. Between kinds the order of `ACTION_ORDER` rules. */
  worth: number;
  endsOn: readonly ActionEnd[];
  status: string;
}

/** Earlier wins. `orders`: the player's direct order. `refit` and `work` go before `place`: a squad without ammunition refills before it takes its post. */
export const ACTION_ORDER: readonly ActionKind[] = ['surrender', 'rout', 'orders', 'survive', 'fight', 'refit', 'work', 'place', 'march', 'idle'];

/** Do two units stand under the same battle group (or both under none yet)? */
export const sameGroup = (a: { readonly order6?: UnitTask }, b: { readonly order6?: UnitTask }): boolean => a.order6?.groupId === b.order6?.groupId;
