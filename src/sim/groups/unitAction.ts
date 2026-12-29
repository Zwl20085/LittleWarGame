import { faceDanger } from '../armourFacing';
import { goalLost } from '../behaviorUtil';
import { goalState } from '../goalState';
import { moveTo, stop } from '../movement';
import { FRONTAGE } from '../sectorTable';
import { undeploy } from '../squadFrontage';
import { mindOf } from '../squadMind';
import { updateState } from '../squadState';
import { ASSAULT, type CombatState } from '../squadTable';
import { burstsNear } from '../tacticsFire';
import { TACTICS } from '../tacticsTable';
import { commitFire } from '../tacticsTarget';
import { faceThreat } from '../tacticsThreat';
import type { Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { needsRetreat } from '../behavior';
import { ROUT, yields } from '../routTactics';
import { ACTION_ORDER, type ActionEnd, type ActionKind, type Proposal } from './contracts';
import { DUTY } from './proposeDuty';
import { FIGHT6 } from './proposeFight';
import { keepsPlace, outOfReach, PLACES } from './proposePlace';
import { WORK } from './proposeWork';
import { stillDriven, SURVIVE } from './proposeSurvive';
import { isVehicle, look, type Act6, type Ctx, type Proposer } from './unitContext';

/**
 * 6.0 THE UNIT'S ACTION (docs/ARCHITECTURE_6.md 3.3-3.5, contracts.ts). In: Unit.order6, an area with a purpose. The
 * proposers (propose*.ts) say what they would do and why; `thinkUnit6` picks one by ACTION_ORDER and worth, and it alone
 * moves the unit, gives it its target and its status.
 *
 * The chosen action (Unit.act6) goes on until one of the events it `endsOn`, or until a proposal of an earlier kind
 * appears. A think that comes round changes nothing. (A `live` proposer follows a thing that moves, or works step by
 * step: it is asked again, and ends when it has nothing more to say.)
 */
interface Table { readonly byName: ReadonlyMap<string, Proposer>; readonly byKind: ReadonlyMap<ActionKind, readonly Proposer[]> }
let made: Table | null = null;
/** (Built at the first think: the proposers and behavior.ts import each other.) */
function table(): Table {
  if (made) return made;
  const all: readonly Proposer[] = [...SURVIVE, ...FIGHT6, ...PLACES, ...DUTY, ...WORK];
  return (made = { byName: new Map(all.map((p) => [p.by, p])), byKind: new Map(ACTION_ORDER.map((k) => [k, all.filter((p) => p.kind === k)])) });
}

const ARRIVED_M = 4;
const BURST = { x: 0, z: 0 };

function ask(p: Proposer, c: Ctx): Proposal | null {
  const w = p.propose(c);
  return w && { kind: p.kind, by: p.by, to: w.to, targetId: w.holdsFire ? null : w.targetId ?? c.target?.id ?? null, worth: w.worth, endsOn: w.endsOn, status: w.status };
}

function bestOf(kind: ActionKind, c: Ctx): Proposal | null {
  let best: Proposal | null = null;
  for (const p of table().byKind.get(kind)!) {
    const q = ask(p, c);
    if (q && (!best || q.worth > best.worth)) best = q;
  }
  return best;
}

const closeFoe = (c: Ctx): boolean => c.sn.nearest !== null && c.sn.nearestD <= ROUT.closeM;

/** Has that event come for the running action? */
function ended(c: Ctx, act: Act6, e: ActionEnd): boolean {
  const { world, u } = c;
  const to = act.p.to;
  switch (e) {
    case 'arrived': return to !== null && (dist(u.pos, to) <= ARRIVED_M || (goalState(u).state === 'arrived' && dist(goalState(u).wanted ?? u.pos, to) < 1));
    case 'blocked': return to !== null && goalLost(u, to, 1);
    case 'targetGone': return c.target === null;
    case 'targetSeen': return c.target !== null;
    case 'shelled': return burstsNear(world, u.pos, TACTICS.beatenR, Math.min(TACTICS.beatenS, world.time - act.since), BURST) >= TACTICS.beatenBursts;
    case 'closeEnemy': return !act.close && closeFoe(c);
    case 'taskChanged': return (c.task?.revision ?? -1) !== act.revision;
    case 'broken': return u.routing || (!u.fixed && act.p.by !== 'survive.retire' && needsRetreat(world, u));
    case 'refilled': return u.ammo >= world.data.rules.supply.return_ammo_ratio;
    case 'jobDone': return table().byName.get(act.p.by)?.over?.(c) ?? false;
    case 'outOfReach': return outOfReach(c);
    case 'turnOver': return c.goes;
  }
}

/** The first event the running action ends on. */
function happened(c: Ctx, act: Act6): ActionEnd | null {
  for (const e of act.p.endsOn) if (ended(c, act, e)) return e;
  return null;
}

/** What follows from the end of an action for the ones after it. */
function closeAction(c: Ctx, act: Act6, why: ActionEnd): void {
  const own = act.p.kind === 'place' || act.p.kind === 'march';
  if (why === 'arrived' && own && !c.inside && act.p.to) {
    // (the ground moved its place out of the area: its group waits for it inside, so it takes another)
    act.lost.push(act.p.to);
    act.post = null;
  } else if (why === 'jobDone' && act.p.by === 'survive.tank' && act.tankId !== undefined) {
    act.driven = true; // (out of the tank's reach: that is no reason to walk back into it)
  } else if (why === 'arrived') {
    if (own || c.inside) act.settled = true;
    if (act.p.by === 'survive.fallBack' || act.p.by === 'survive.out' || act.p.by === 'survive.tank') act.driven = true;
  } else if (why === 'blocked' && own && act.p.to) {
    act.lost.push(act.p.to);
    act.post = null;
  }
}

function choose(c: Ctx, act: Act6): Proposal {
  const why = happened(c, act);
  if (why) closeAction(c, act, why);
  // (ON A DECK OR IN A FORD NOBODY CHANGES HIS MIND: what it was on its way to it goes on to, until it is there or as near as one can stand. Most proposals are not made there, and a unit at the
  // mouth stepped on and off the crossing, with another goal on every step)
  const goesOn = c.crossing && act.p.to !== null && !goalLost(c.u, act.p.to, 1) && !ended(c, act, 'arrived');
  const live = !goesOn && table().byName.get(act.p.by)?.live === true;
  for (const kind of ACTION_ORDER) {
    if (!why && !live && kind === act.p.kind) return act.p;
    const p = bestOf(kind, c);
    if (p) return p;
  }
  throw new Error('idle always proposes');
}

const newAct = (c: Ctx): Act6 => ({
  p: { kind: 'idle', by: 'idle', to: null, targetId: null, worth: 0, endsOn: ['taskChanged'], status: 'status.holding' },
  revision: -2, since: c.world.time, close: false, post: null, postFor: -2, settled: false, lost: [], home: { x: c.u.pos.x, z: c.u.pos.z }, bareAt: null, driven: false, sentBack: false,
});

const same = (p: Proposal, q: Proposal): boolean => p.by === q.by && (p.to === q.to || (p.to !== null && q.to !== null && dist(p.to, q.to) < 1));

function combatOf(p: Proposal, near: boolean): CombatState | null {
  if (p.kind === 'survive') return p.to ? 'withdraw' : null;
  if (p.by === 'fight.assault') return near ? 'assault' : 'bound';
  return p.kind === 'fight' ? (p.to ? 'bound' : 'fire') : null;
}

/** The one place where a unit's action reaches its movement, its target and its status. */
function carryOut(c: Ctx, act: Act6): void {
  const { world, u } = c;
  const p = act.p;
  // (moveTo takes a goal a few metres from the one it has reached for the same order: a squad stopped in the open that far short of the house it was to go into)
  if (p.to) moveTo(world, u, p.to, p.by === 'survive.shelter' && u.path.length === 0 && u.dest !== null && dist(u.pos, u.dest) < 3 && dist(u.dest, p.to) > 1);
  else if (u.dest) stop(u);
  u.targetId = p.kind === 'fight' || p.kind === 'orders' || p.targetId === null ? p.targetId : c.target?.id ?? null;
  if (u.behavior !== 'evacuate') u.behavior = u.routing ? 'routing' : p.by === 'survive.retire' ? (p.to ? 'retreat' : 'recover') : 'advance';
  u.status = p.status;
  u.fireHalt = false;
  // (on its way for its group it fires as it walks: it does not halt for whom it passes, and half of the squads near an enemy went by him without a shot. So does
  // whoever goes after a broken enemy)
  u.fireMove = c.crossing || c.task?.purpose === 'move' || (c.target !== null && yields(c.target)) || (p.by === 'fight.assault' && c.order.target !== null && dist(u.pos, c.order.target.pos) <= ASSAULT.startM);
  if (c.target || c.sn.underFire) mindOf(u).lastContact = world.time; // (closeAssault.closeDefence)
  if (c.hit && u.def.kind !== 'vehicle') u.groundUntil = world.time + TACTICS.groundHoldS;
  if (!p.to && u.setup === 'set' && u.targetId === null && !u.fireOrder && u.def.kind === 'crew') u.turret = c.facing;
  if (isVehicle(u) && !p.to) faceThreat(u, c.target, c.sn);
}

/** At its place on a line the squad deploys over the width its group gives it; it closes up to leave it. */
function deploy(c: Ctx, act: Act6): void {
  const { u, task } = c;
  const { kind, to } = act.p;
  const stands = (kind === 'fight' || kind === 'refit' || kind === 'work' || kind === 'idle') && (to === null || dist(u.pos, to) <= FRONTAGE.deployWithinM);
  if (u.def.kind === 'infantry' && task?.frontageM && act.settled && c.inside && !u.routing && !c.housed && stands) {
    u.frontageM = Math.min(task.frontageM, FRONTAGE.frontageM);
    u.frontDir = task.facing;
  } else undeploy(u);
}

/** One think of a unit under the new command structure (called by behavior.thinkUnit). */
export function thinkUnit6(world: World, u: Unit): void {
  if (u.hp <= 0) return;
  const c = look(world, u);
  if (u.fixed) return;
  if (u.behavior === 'evacuate') { undeploy(u); return stop(u); }
  let act = u.act6;
  if (!act) {
    act = newAct(c);
    u.act6 = act;
  }
  const mine: Ctx = { ...c, act };
  if (act.postFor !== (c.task?.revision ?? -1) && act.postFor !== -2 && keepsPlace(mine)) act.postFor = c.task!.revision;
  if (act.postFor !== (c.task?.revision ?? -1) && act.postFor !== -2) { act.settled = false; act.lost = []; act.post = null; act.postFor = -2; act.lookedAt = undefined; act.bound = undefined; act.gunFor = undefined; }
  if (act.driven && !stillDriven(mine)) { act.driven = false; act.tankId = undefined; act.bound = undefined; }
  const next = choose(mine, act);
  if (next !== act.p) {
    if (next.by === 'survive.tank' && next.to) {
      if (act.p.kind !== 'survive') act.bound = act.p.to ?? undefined;
      act.tankId = c.sn.tank?.id;
    }
    if (!same(next, act.p)) { act.since = world.time; act.close = closeFoe(c); }
    act.p = next;
  } else if (act.p.targetId !== null) act.p.targetId = c.target?.id ?? null;
  act.revision = c.task?.revision ?? -1;
  carryOut(mine, act);
  deploy(mine, act);
  const t = c.order.target;
  updateState(world, u, combatOf(act.p, t !== null && dist(u.pos, t.pos) <= ASSAULT.startM));
  faceDanger(world, u);
  commitFire(world, u);
}
