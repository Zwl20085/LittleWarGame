import { captureStand } from './captureStand';
import { goalState } from './goalState';
import { traceRear } from './rearTrace';
import { takeable } from './rearSet';
import { CAPTURE_TASK } from './rearTable';
import { strengthAt, unitValue } from './strength';
import { closeTask, leaveTask, NO_WAY_YET, releaseSquad, setTask, taskOf, type Task } from './tasks';
import type { Faction, Objective, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 a capture is a contract: the task ends when the place is ours, or it says why not. A squad that cannot get in is
 * sent to another point, then the place is left alone for a while; nothing expires silently and nothing is handed out
 * again unchanged. Shared by SECURE-REAR (rearTask.ts) and the HQ's ordinary occupations (command.ts).
 */

/** Squads wanted against `theirs` (strength.strengthAt) at a place of this kind. */
export function squadsNeeded(world: World, kind: Objective['kind'], theirs: number): number {
  const rifle = world.data.units.get('infantry');
  const each = rifle ? rifle.costP + rifle.costM : 80;
  return Math.max(CAPTURE_TASK.baseSquads[kind], Math.ceil((theirs * CAPTURE_TASK.overmatch) / each));
}

/** Tanks to send along against `theirs`. */
export const supportNeeded = (theirs: number): number => Math.min(CAPTURE_TASK.maxSupport, Math.ceil(theirs / CAPTURE_TASK.supportPerValue));

/** Still on the errand (a routed or badly hurt squad goes its own way and is replaced)? */
export const fitForTask = (u: Unit): boolean => !u.routing && !u.manual && u.behavior !== 'retreat' && u.behavior !== 'recover' && u.behavior !== 'evacuate';

const fighting = (world: World, u: Unit): boolean => world.time - Math.max(u.lastFiredAt, u.lastDamagedAt) < CAPTURE_TASK.contactS;

/** No squad can get to its point: every one reports it. */
function stuck(squads: readonly Unit[]): boolean {
  return squads.every((u) => {
    const s = goalState(u).state;
    return s === 'unreachable' || s === 'blocked' || u.pathFailed;
  });
}

function fail(world: World, f: Faction, t: Task, squads: readonly Unit[], reason: 'unreachable' | 'stalled' | 'outmatched'): void {
  traceRear(world, f.id, t.target, 'failed');
  closeTask(t, squads, 'failed', reason, world.time + (reason === 'outmatched' ? CAPTURE_TASK.outmatchedRetryS : CAPTURE_TASK.retryS));
}

/** Another point for everybody, or (tried enough) the task fails. */
function reroute(world: World, f: Faction, t: Task, squads: readonly Unit[], reason: 'unreachable' | 'stalled'): void {
  if (t.reroutes >= CAPTURE_TASK.reroutes) return fail(world, f, t, squads, reason);
  t.reroutes++;
  t.standTry++;
  t.bestM = NO_WAY_YET;
  t.progressAt = world.time;
  for (const u of squads) u.opTarget = null;
  setTask(t, 'blocked', reason);
}

/** One HQ look at a capture task and its `squads`: need, risk, state; closes it when done, gone, outmatched or stuck. */
export function reviewCapture(world: World, f: Faction, t: Task, squads: readonly Unit[]): void {
  const now = world.time;
  t.reviewAt = now;
  const o = world.objectives.find((x) => x.id === t.target);
  if (!o || !takeable(world, f.id, o)) return closeTask(t, squads, o?.owner === f.id ? 'done' : 'failed', o?.owner === f.id ? '' : 'gone', now);
  const theirs = strengthAt(world, f.id, o.pos, CAPTURE_TASK.threatM);
  t.need = squadsNeeded(world, o.kind, theirs);
  if (t.need > CAPTURE_TASK.abortNeed) return fail(world, f, t, squads, 'outmatched');
  const fit = squads.filter(fitForTask);
  for (const u of squads) if (!fit.includes(u)) releaseSquad(u);
  const foot = fit.filter((u) => u.def.kind === 'infantry');
  const had = t.assigned;
  t.assigned = foot.length;
  t.risk = theirs / Math.max(1, theirs + fit.reduce((a, u) => a + unitValue(u), 0));
  if (foot.length === 0) {
    // Nobody found a way in (refuseTask), or none came back from the second try.
    if (t.state === 'blocked' && t.reason === 'unreachable') return fail(world, f, t, fit, 'unreachable');
    for (const u of fit) releaseSquad(u);
    t.bestM = NO_WAY_YET;
    t.progressAt = now;
    if (had > 0) setTask(t, 'forming', 'lost');
    else if (t.state !== 'blocked') setTask(t, 'forming', t.reason || 'noForce');
    return;
  }
  const near = Math.min(...foot.map((u) => dist(u.pos, o.pos)));
  const inside = near <= o.radius;
  if (inside || near < t.bestM - CAPTURE_TASK.progressM || fit.some((u) => fighting(world, u))) {
    t.bestM = Math.min(t.bestM, near);
    t.progressAt = now;
  }
  const idle = now - t.progressAt;
  if (!inside && idle > CAPTURE_TASK.graceS && stuck(foot)) return reroute(world, f, t, fit, 'unreachable');
  if (idle > CAPTURE_TASK.stallS) return reroute(world, f, t, fit, 'stalled');
  setTask(t, inside ? 'active' : 'enRoute');
}

/** The stand point of task squad `u` at `o`, dealt once (null = it cannot get in). */
export function dealStand(world: World, u: Unit, o: Objective): Unit['opTarget'] {
  const mates: { x: number; z: number }[] = [];
  for (const m of world.unitsOf(u.owner)) if (m.id !== u.id && m.hp > 0 && m.opRole === 'occupy' && m.opObjective === o.id && m.opTarget) mates.push(m.opTarget);
  return captureStand(world, u, o, mates, taskOf(world.factions[u.owner], u)?.standTry ?? 0);
}

/** Squad `u` found no way in: it goes back to its front and its task is told. */
export function refuseTask(world: World, u: Unit): void {
  leaveTask(world.factions[u.owner], u, 'unreachable');
  traceRear(world, u.owner, u.opObjective, 'failed');
  releaseSquad(u);
}
