import { takeable as unitTakeable } from './unitIntent';
import { onDrawnLine } from './drawnOrders';
import { onScreen } from './sectorTable';
import { captureRoom } from './captureStand';
import { reviewCapture, squadsNeeded, supportNeeded } from './captureTask';
import { capitalUnderAssault } from './homeguard';
import { musterArrived } from './muster';
import { rearPlaces, takeable } from './rearSet';
import { CAPTURE_STAND, CAPTURE_TASK, REAR_FORCE } from './rearTable';
import { traceRear } from './rearTrace';
import { standPoint } from './standPoint';
import { strengthAt } from './strength';
import { closeTask, joinTask, liveTask, openTask, pruneTasks, setTask, standingTask, taskOver, taskRests, taskSquads, type Task } from './tasks';
import type { Faction, Objective, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 SECURE-REAR, the HQ's standing task (docs/AI_DESIGN.md section 3; the owner: "the AI does not even take the
 * resource points behind its own home"). In 5.1 one planner took all open places, two at a time in a duel and about ten
 * otherwise, dearest and most forward first, so the places behind the line waited for a turn that did not come (partial
 * runs, seeds 3 and 7: 'cap reached' 1,472 times against 50 parties sent). Now every place behind the front line is
 * this task's: a party each, nearest and dearest first, from a force of its own that no cut, binding order or standing
 * garrison draws on. Only an assault on the capital does; then the task says 'blocked'. All held: the squads go back to
 * their fronts and the task keeps watch.
 */

/** What the pass needs to know once. */
interface Pass {
  readonly world: World;
  readonly f: Faction;
  readonly squads: Map<number, Unit[]>;
  /** Squads released by a finished task this think: first choice for the next place. */
  readonly keep: ReadonlySet<Unit>;
  readonly foot: Unit[];
  readonly tanks: Unit[];
  /** Foot squads that may still join. */
  room: number;
}

const FOOT = new Set(['infantry', 'motor_inf', 'engineer']);
const TANKS = new Set(['light_tank', 'medium_tank']);

/** May the HQ send `u` to the rear? Any front's free squad out of contact, or one done mustering: binding orders do not matter. */
export function rearDrawable(world: World, u: Unit): boolean {
  if (u.hp < u.def.maxHp * REAR_FORCE.minHpShare || u.fixed || u.manual || u.routing || u.spearhead || u.rail || u.fortId !== null || u.buildTargetId !== null) return false;
  if (u.opRole !== 'line' || !unitTakeable(u, 'detach') || onScreen(u) || onDrawnLine(u) || (u.behavior !== 'advance' && u.behavior !== 'rally')) return false; // 6.0: not a sector's screen (sectors.ts), not an engineer the player put on a drawn line (drawnOrders.ts)
  if (u.ammo < REAR_FORCE.minAmmo || musterArrived(world, u) === false) return false;
  return world.time - Math.max(u.lastFiredAt, u.lastDamagedAt) >= CAPTURE_TASK.contactS;
}

/** Draw cost of `u` for the place at `o`: its way there, less for a fresh squad or one already on the task. */
export function drawCost(u: Unit, o: Pick<Objective, 'pos'>, kept: boolean): number {
  return dist(u.pos, o.pos) - (kept ? REAR_FORCE.keepBonusM : u.behavior === 'rally' ? REAR_FORCE.freshBonusM : 0)
    + (u.def.id === 'engineer' ? REAR_FORCE.engineerCostM : 0);
}

/** Take the `n` cheapest squads of `pool` that can get there for `t` (they leave the pool); marks `t` when some came into question and none can. */
function draw(p: Pass, pool: Unit[], t: Task, o: Objective, n: number): number {
  if (n <= 0) return 0;
  const order = pool.filter((u) => dist(u.pos, o.pos) <= REAR_FORCE.maxDrawM)
    .map((u) => ({ u, c: drawCost(u, o, p.keep.has(u)) })).sort((a, b) => a.c - b.c || a.u.id - b.u.id).slice(0, n + REAR_FORCE.extraLooks);
  let got = 0;
  for (const { u } of order) {
    if (got >= n) break;
    const withinM = u.def.kind === 'vehicle' ? o.radius + CAPTURE_STAND.outerFarM : captureRoom(o);
    if (standPoint(p.world, u, o.pos, { withinM }).verdict === 'unreachable') continue;
    pool.splice(pool.indexOf(u), 1);
    joinTask(t, u);
    got++;
  }
  if (got === 0 && order.length > 0 && t.assigned === 0 && order[0].u.def.kind === 'infantry') setTask(t, 'blocked', 'unreachable');
  return got;
}

/** Bring `t` up to its need. */
function fill(p: Pass, t: Task, o: Objective): number {
  const got = draw(p, p.foot, t, o, Math.min(p.room, t.need - t.assigned));
  p.room -= got;
  t.assigned += got;
  const theirs = got > 0 ? strengthAt(p.world, p.f.id, o.pos, CAPTURE_TASK.threatM) : 0;
  if (theirs > 0) {
    const have = (p.squads.get(t.id) ?? []).filter((u) => u.taskId === t.id && u.def.kind === 'vehicle').length;
    draw(p, p.tanks, t, o, supportNeeded(theirs) - have);
  }
  if (got > 0 && t.state !== 'active' && t.state !== 'enRoute') setTask(t, 'enRoute');
  return got;
}

/** Open places in the order they are taken: near the capital first, a dear one counts as nearer. Pure. */
export function rearOrder<T extends { readonly homeM: number; readonly value: number; readonly id: string }>(open: readonly T[]): T[] {
  const top = Math.max(1e-6, ...open.map((o) => o.value));
  const key = (o: T): number => o.homeM / (1 + (REAR_FORCE.valueWeight * o.value) / top);
  return [...open].sort((a, b) => key(a) - key(b) || (a.id < b.id ? -1 : 1));
}

/** Places worked at once with `open` of them to take. Pure. */
export const partiesFor = (open: number): number => (open <= 0 ? 0 : Math.max(1, Math.min(REAR_FORCE.maxParties, Math.ceil(open * REAR_FORCE.partiesShare))));

/** Foot squads the task may hold, of `foot` the side has. Pure. */
export const forceFor = (foot: number): number => Math.max(REAR_FORCE.floorSquads, Math.round(foot * REAR_FORCE.maxShare));

/** Look at every running party; returns the squads finished tasks set free. */
function reviewParties(world: World, f: Faction, squads: Map<number, Unit[]>): Set<Unit> {
  const freed = new Set<Unit>();
  for (const t of f.command.tasks.list) {
    if (t.kind !== 'occupy' || t.owner !== 'rear' || taskOver(t)) continue;
    const mine = squads.get(t.id) ?? [];
    reviewCapture(world, f, t, mine);
    if (t.state === 'done') for (const u of mine) freed.add(u);
  }
  return freed;
}

function newPass(world: World, f: Faction, squads: Map<number, Unit[]>, keep: ReadonlySet<Unit>): Pass {
  const storm = new Set(f.fronts.filter((s) => s.opPhase === 'assault').map((s) => s.id));
  const foot: Unit[] = [];
  const tanks: Unit[] = [];
  let all = 0;
  let out = 0;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.fixed) continue;
    const isFoot = FOOT.has(u.def.id);
    if (isFoot) {
      all++;
      if (u.taskId !== undefined && f.command.tasks.list.some((t) => t.id === u.taskId && t.owner === 'rear')) out++;
    }
    if ((!isFoot && !TANKS.has(u.def.id)) || storm.has(u.frontId) || !rearDrawable(world, u)) continue;
    (isFoot ? foot : tanks).push(u);
  }
  return { world, f, squads, keep, foot, tanks, room: forceFor(all) - out };
}

/** The task's word on itself: watching ('done'), at work, or blocked with the reason. */
function report(t: Task, open: number, working: number, assault: boolean): void {
  t.assigned = working;
  t.need = open;
  if (open === 0) setTask(t, 'done');
  else if (assault) setTask(t, 'blocked', 'capitalAssault');
  else if (working === 0) setTask(t, 'blocked', 'noForce');
  else setTask(t, 'active');
}

/** An occupation the HQ sent to a place that now lies behind the line goes on as a rear party. */
function adopt(f: Faction, rear: ReadonlySet<string>): void {
  for (const t of f.command.tasks.list) if (t.kind === 'occupy' && t.owner === 'hq' && !taskOver(t) && t.target && rear.has(t.target)) t.owner = 'rear';
}

/**
 * The SECURE-REAR pass (every HQ think, before any other planner draws). `value` = command.placeValue. Returns the
 * places it answers for: the ordinary occupations and attacks leave those alone (an outmatched one stays with the fronts).
 */
export function thinkSecureRear(world: World, f: Faction, value: (o: Objective) => number): Set<string> {
  const hc = f.command;
  const b = hc.tasks;
  const rear = rearPlaces(world, f, new Set(hc.rear));
  hc.rear = [...rear];
  adopt(f, rear);
  const byId = new Map(world.objectives.map((o) => [o.id, o]));
  const squads = taskSquads(world.unitsOf(f.id), f.command.tasks);
  const freed = reviewParties(world, f, squads);
  pruneTasks(b, (id) => { const o = byId.get(id); return !!o && takeable(world, f.id, o); });
  const standing = standingTask(b, 'secureRear') ?? openTask(b, { kind: 'secureRear', target: null, pos: null, value: 0, need: 0, owner: 'rear' }, world.time);
  const hq = world.hqPos(f.id);
  const open = world.objectives.filter((o) => takeable(world, f.id, o) && (rear.has(o.id) || liveTask(b, o.id)?.owner === 'rear'));
  const assault = capitalUnderAssault(f);
  const pass = newPass(world, f, squads, freed);
  if (!assault) sendParties(pass, rearOrder(open.map((o) => ({ id: o.id, o, homeM: dist(o.pos, hq), value: value(o) }))));
  const live = b.list.filter((t) => t.kind === 'occupy' && t.owner === 'rear' && !taskOver(t));
  standing.value = open.reduce((a, o) => a + value(o), 0);
  standing.reviewAt = world.time;
  report(standing, open.length, live.reduce((a, t) => a + t.assigned, 0), assault);
  const lost = new Set(b.list.filter((t) => t.state === 'failed' && t.reason === 'outmatched').map((t) => t.target));
  return new Set(open.filter((o) => !lost.has(o.id)).map((o) => o.id));
}

/** Running parties first (losses made good), then new ones in order while parties and squads last. */
function sendParties(p: Pass, order: readonly { readonly o: Objective; readonly value: number }[]): void {
  const { world, f } = p;
  const b = f.command.tasks;
  let parties = 0;
  for (const { o } of order) {
    const t = liveTask(b, o.id);
    if (!t) continue;
    parties++;
    traceRear(world, f.id, o.id, 'working');
    fill(p, t, o);
  }
  const max = partiesFor(order.length);
  for (const { o, value } of order) {
    if (liveTask(b, o.id)) continue;
    if (taskRests(b, o.id, world.time)) traceRear(world, f.id, o.id, 'skipRetry');
    else if (parties >= max) traceRear(world, f.id, o.id, 'skipCap');
    else if (p.room <= 0 || p.foot.length === 0) traceRear(world, f.id, o.id, 'skipPool');
    else if (send(p, o, value)) parties++;
  }
}

/** Open a party on `o`; false when it is outmatched or nobody can come. */
function send(p: Pass, o: Objective, value: number): boolean {
  const { world, f } = p;
  const need = squadsNeeded(world, o.kind, strengthAt(world, f.id, o.pos, CAPTURE_TASK.threatM));
  const t = openTask(f.command.tasks, { kind: 'occupy', target: o.id, pos: o.pos, value, need, owner: 'rear' }, world.time);
  if (need > CAPTURE_TASK.maxNeed) {
    closeTask(t, [], 'failed', 'outmatched', world.time + CAPTURE_TASK.outmatchedRetryS);
    traceRear(world, f.id, o.id, 'skipThreat');
    return false;
  }
  if (fill(p, t, o) === 0) {
    if (t.reason === 'unreachable') {
      closeTask(t, [], 'failed', 'unreachable', world.time + CAPTURE_TASK.retryS);
      traceRear(world, f.id, o.id, 'failed');
      return false;
    }
    f.command.tasks.list = f.command.tasks.list.filter((x) => x !== t);
    traceRear(world, f.id, o.id, 'skipRange');
    return false;
  }
  traceRear(world, f.id, o.id, 'issued');
  world.note(f.id, 'log.hqOccupy', { point: o.id, n: t.assigned }, 'info');
  return true;
}
