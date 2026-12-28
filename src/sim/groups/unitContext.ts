import { isTube } from '../indirectTable';
import { onCrossing } from '../column';
import { selectTarget } from '../combat';
import { groupOrder, reportContact, type GroupOrder } from '../fireGroups';
import { garrisonCover } from '../structures';
import { ROLES, type Aggression } from '../squadTable';
import { applyPosture } from '../tacticsMarch';
import { sense, type Sense } from '../tacticsSense';
import { TACTICS } from '../tacticsTable';
import type { Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import type { ActionEnd, Area, Proposal, UnitTask } from './contracts';
import { inArea } from './groupExec';

/** What a unit is doing (Unit.act6): the proposal it carries out, since when, and what it knows of its place. Plain data. */
export interface Act6 {
  p: Proposal;
  revision: number;
  since: number;
  /** An enemy was already near when it began (closeEnemy tells of one that came since). */
  close: boolean;
  /** The place it chose in its area for task `postFor`; `settled`: it has been there, and need not go back to it. */
  post: V2 | null;
  postFor: number;
  settled: boolean;
  /** What it chose that place for: while its next order is of the same sort and its ground still covers the place, it keeps it (proposePlace.keepsPlace). */
  chosen?: { purpose: UnitTask['purpose']; facing: number };
  /** Places it could not get to for this task. */
  lost: V2[];
  /** Where it stands without a task. */
  home: V2;
  /** Where it last looked for cover and found none. */
  bareAt: V2 | null;
  /** Driven back by fire, and not itself again yet. */
  driven: boolean;
  /** The player sent it back to the capital, and it is not mended yet. */
  sentBack: boolean;
  /** The tank it went out of the way of, when that is what drove it. */
  tankId?: number;
  /** ... and where it was going then: it goes on when the way there is clear. */
  bound?: V2;
  /** The tank this gun has taken a place for (proposeFight `fight.tankGun`): it stays with that until the tank is gone from there, whoever else has him under fire by then. */
  gunFor?: number;
  /** Where it last began to dig, or found no ground for it (proposeWork.ts). */
  dugAt?: V2;
  /** Where the nearest enemy in reach of its area was when it last looked for a place to fire from (proposePlace.outOfReach). */
  lookedAt?: V2;
}

/** A newer order of the player to this unit: that he had sent it back to be mended is over (badly hurt, it still goes back by the ordinary rule). */
export function endSentBack(u: Unit): void {
  if (u.act6?.sentBack) u.act6 = undefined;
}

/** What one think knows. */
export interface Ctx {
  readonly world: World;
  readonly u: Unit;
  readonly act: Act6 | null;
  readonly task: UnitTask | null;
  readonly area: Area;
  readonly facing: number;
  readonly inside: boolean;
  /** On its way for its group: it fights only when it is shot at. */
  readonly passing: boolean;
  readonly sn: Sense;
  readonly target: Unit | null;
  readonly threat: V2;
  /** Shot at hard enough to do something about it. */
  readonly hit: boolean;
  readonly role: Aggression;
  readonly order: GroupOrder;
  /** Its turn to go in on the enemy its fire group holds down. */
  readonly goes: boolean;
  /** On a deck or in a ford: it goes on, whoever shoots. */
  readonly crossing: boolean;
  /** In a pillbox or bunker. */
  readonly housed: boolean;
}

/** A piece of fighting knowledge: what it wants, or null. */
export interface Proposer {
  readonly by: string;
  readonly kind: Proposal['kind'];
  /** It follows something that moves or does its work step by step: asked again at every think while it is the action. */
  readonly live?: boolean;
  propose(c: Ctx): Want | null;
  /** The reason for the running action is gone (ActionEnd `jobDone`). */
  over?(c: Ctx): boolean;
}
export interface Want { readonly to: V2 | null; readonly status: string; readonly worth: number; readonly endsOn: readonly ActionEnd[]; /** Left out: the target it has. */ readonly targetId?: number; readonly holdsFire?: boolean }
/** The target the old rules left it with, or none: it holds its fire. */
export const aims = (id: number | null): { targetId?: number; holdsFire?: boolean } => (id === null ? { holdsFire: true } : { targetId: id });

const AHEAD_M = 250;
export const middle = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
export const isFoot = (o: Unit | null): o is Unit => o !== null && o.def.kind !== 'vehicle';
export const isTank = (u: Unit): boolean => u.def.kind === 'vehicle';
export const isCrew = (u: Unit): boolean => u.def.id === 'mg' || u.def.id === 'at_gun';
/** It shoots indirectly at targets of its own choosing (a rocket launcher never chooses: groups/salvoPlan.ts). */
export const isGun = (u: Unit): boolean => isTube(u.def);

export function look(world: World, u: Unit): Ctx {
  const act = u.act6 ?? null;
  const task = u.order6 ?? null;
  const home = act?.home ?? { x: u.pos.x, z: u.pos.z };
  const area: Area = task?.area ?? { a: home, b: home, depthM: TACTICS.coverReachM };
  const facing = task?.facing ?? u.heading;
  const scratch = sense(world, u);
  const sn: Sense = { ...scratch, threat: { x: scratch.threat.x, z: scratch.threat.z } };
  applyPosture(u, sn);
  const mid = middle(area);
  const inside = inArea(u.pos, area);
  const purpose = task?.purpose ?? 'hold';
  if (u.routing || u.mounted || (!sn.contact && !sn.quarry && !isGun(u))) u.targetId = null;
  else selectTarget(world, u, purpose === 'take' ? mid : null);
  const target = world.unitAlive(u.targetId);
  const role = purpose === 'take' ? ROLES.spearhead : ROLES.hold;
  const hit = sn.underFire && (u.suppression >= TACTICS.groundSuppression || u.moraleState !== 'normal');
  const foe = isFoot(target) ? target : target === null && isFoot(sn.nearest) ? sn.nearest : null;
  const armed = u.primary !== null && (u.def.kind === 'infantry' || u.def.id === 'mg') && !u.routing && !u.mounted;
  if (armed && foe && (target || sn.underFire)) reportContact(world, u, foe, u.def.kind === 'infantry' && role.presses && !act?.driven);
  const order = groupOrder(world, u);
  return {
    world, u, act, task, area, facing, inside, sn, target, hit, role, order,
    passing: purpose === 'move' || (purpose === 'withdraw' && !inside),
    threat: target ? { x: target.pos.x, z: target.pos.z } : sn.nearest !== null ? sn.threat : { x: mid.x + Math.cos(facing) * AHEAD_M, z: mid.z + Math.sin(facing) * AHEAD_M },
    goes: u.def.kind === 'infantry' && role.presses && order.role === 'assault' && order.go && u.moraleState !== 'pinned' && isFoot(order.target),
    crossing: onCrossing(world, u),
    housed: garrisonCover(u) !== null,
  };
}
