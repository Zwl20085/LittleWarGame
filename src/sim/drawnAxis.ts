import { DRAWN, DRAWN_AB, polyLength } from './drawnOrders';
import { isCommander } from './formulas';
import { groupGoals } from './groupOrder';
import { enemyNear } from './structures';
import { openTask, setTask, taskOver, type Task, type TaskReason } from './tasks';
import type { Faction, Front, ManualTask, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { onRelease, ownedBy, playerTakes, transfer } from './unitIntent';
import { setParty } from './frontref';
import { issueFrontOrder, newFront } from './fronts';

/**
 * 6.0 attack axis (docs/V6_DESIGN.md 3.2): an arrow drawn on the map becomes a task of kind `axis` on the HQ's task
 * board (tasks.ts): polyline tail -> objective, a force, and a state reported up (docs/AI_DESIGN.md axiom 2):
 *   forming  the force goes to the tail (group slots, groupOrder.ts) and waits there for the body;
 *   active   it advances along the axis by attack-move legs, slots again at the objective;
 *   blocked  no progress for `stallS` (reason `stalled`); it goes on when the advance moves again;
 *   done     the body stands on the objective and no known enemy is on it; the units go back to their owners;
 *   failed   the force is spent (`lost`), none could reach the axis (`unreachable`), or it was recalled.
 * No new attack AI: the units carry the binding manual orders the player's own attack-move gives (behavior.runManual:
 * move-and-hold to assemble, attack-move legs to advance), so the one reflex ladder, fire groups and close assault
 * apply unchanged. A binding order does not change a unit's owner: its front / task keeps it on its roll and gets it
 * back when the axis ends (`release`). The same `openAxisTask` serves the player's command and an AI planner.
 * 6.0 P1 (docs/AI_DESIGN.md): an axis that is NOT the player's (`manual: false`: the HQ's axes, the arms of a pincer,
 * a counter-stroke) gives no manual orders. Its force is a PARTY (frontref.ts): the task carries a Front object of its
 * own (`Task.party`, not on the faction's roll) and the ONE front planner plans it (fronts.planParty, every front
 * think). The operation says WHERE and WHEN (tail, objective, `hold`, `press`, `defensive`); the front machinery says
 * HOW: the party assembles at its tail, then pushes by the planner's own rule (local ratio at the contact line, the
 * massing gate, bounded steps of the line, the armour block in front, crossing staging, capture slots on the
 * objective, the batteries' shared target). Its units get a UnitIntent (unitIntent.ts) that mirrors the party's plan
 * (goal = the unit's slot; stance march while assembling, advance / assault while the party pushes, hold while it
 * holds), read by the one reflex ladder: fire groups, close assault, rearming, retreat, breaching and zone of control
 * all apply, and a squad that broke rejoins its party. There is no phase-line machine any more: the phases of an
 * operation are its own states (sectorAxis.ts), and between them the party moves as a front does.
 * There is no HQ artillery group yet (stage E): guns put on the axis go with it; nothing else supports it.
 */
export const AXIS = {
  /** Step cadence (s). */
  everyS: 1,
  /** A unit this near its assembly slot (m) is present; the body goes at this share present, or after `formMaxS`. */
  formR: 45,
  formShare: 0.7,
  formMaxS: 90,
  /** Done: this share of the force within `doneR` (+ a little per unit) of the objective, no known armed enemy within `clearR`. */
  doneShare: 0.5,
  doneR: 90,
  clearR: 150,
  /** Blocked after this long without the mean distance to the objective falling by `progressM`. */
  stallS: 120,
  progressM: 15,
  /** Failed (`lost`) when fewer than this share of the force it set out with is left. */
  lostShare: 0.25,
  /** No units named: the line units of the fronts within `tailFrontM` of the tail, the nearest `frontShare` of them. */
  tailFrontM: 450,
  frontShare: 0.5,
  /** A finished task stays on the board this long (the map shows how it ended), then is dropped. */
  keepS: 20,
  /** A party's unit is at its place within this (m). */
  slotR: 45,
  /** A party whose planner holds (outmatched at the contact line) this long is `blocked: outmatched` (s). */
  heldS: 60,
} as const;

export type AxisOrderFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'AXIS_SHORT' | 'UNREACHABLE' | 'NO_FORCE' | 'DRAW_OFF';

export interface AxisSpec {
  /** Tail (start line position), optional waypoints, head (objective). */
  readonly points: readonly V2[];
  /** The force (unit ids); none = from the fronts under the tail. */
  readonly unitIds?: readonly number[];
  readonly manual: boolean;
  /** Who owns the force of an intent-mode axis (unitIntent.OWNER_PRIORITY): an arm of an operation, or a counter-stroke of the defender's ladder. */
  readonly mission?: 'axis' | 'counter';
  /** The party goes in as an assault (it pushes at even odds); else it is cautious. */
  readonly press?: boolean;
  /** A standing party at the last point (a shoulder of arm `shoulderOf`): it holds there until its operation ends it. */
  readonly shoulderOf?: number;
}

/** What the axis ordered of a unit: its slot at the tail and its legs. Sim-side; a unit carries one at most. */
interface Rec { readonly taskId: number; slot: V2; legs: V2[]; arrived: boolean }
const byIntent = (t: Task): boolean => t.manual === false;
const ownerOf = (t: Task): 'axis' | 'counter' => t.mission ?? 'axis';
onRelease('axis', (u: Unit) => { recs.delete(u); setParty(u, null); });
onRelease('counter', (u: Unit) => { recs.delete(u); setParty(u, null); });
const recs = new WeakMap<Unit, Rec>();

const same = (a: V2 | undefined, b: V2): boolean => !!a && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.z - b.z) < 0.01;
const destOf = (m: ManualTask | null): V2 | undefined => (!m ? undefined : m.type === 'move' || m.type === 'attackMove' ? m.dest : m.type === 'hold' ? m.pos : undefined);

/** Is the unit still under this axis's order (its manual task is one the axis gave)? */
function ours(u: Unit, t: Task): boolean {
  const r = recs.get(u);
  if (!r || r.taskId !== t.id || u.hp <= 0) return false;
  if (byIntent(t)) return !u.manual && ownedBy(u, ownerOf(t), t.id);
  const d = destOf(u.manual);
  return !!d && (same(d, r.slot) || r.legs.some((l) => same(d, l)));
}

/** Units that can go on an axis: own, alive, mobile, armed or engineers; no trucks, no commanders, nobody routing. */
const eligible = (f: Faction, u: Unit | null | undefined): u is Unit =>
  !!u && u.owner === f.id && u.hp > 0 && !u.fixed && !u.routing && !u.rail && u.def.id !== 'supply_truck' && !isCommander(u.def) && (u.primary !== null || u.def.id === 'engineer');

/** A front's line unit free to be taken (as frontAssembly.assemblyLiner, and those still marching up): no guns, no scouts. */
const NOT_ASSAULT = new Set(['howitzer', 'mortar', 'recon']);
const liner = (u: Unit): boolean => (u.behavior === 'advance' || u.behavior === 'rally') && !u.manual && !u.spearhead && u.opRole === 'line' && u.fortId === null && !NOT_ASSAULT.has(u.def.id);

/** Default force: line units of the fronts whose battle line is within `tailFrontM` of the tail, the nearest share. */
function forceUnderTail(world: World, f: Faction, tail: V2): Unit[] {
  const fronts = new Set(f.fronts.filter((s) => dist(s.front, tail) <= AXIS.tailFrontM).map((s) => s.id));
  const pool = world.unitsOf(f.id).filter((u) => fronts.has(u.frontId) && liner(u) && eligible(f, u) && !recs.has(u));
  pool.sort((a, b) => dist(a.pos, tail) - dist(b.pos, tail) || a.id - b.id);
  return pool.slice(0, Math.ceil(pool.length * AXIS.frontShare));
}

const finite = (p: V2 | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Shape, map and length of an axis (before the ground and the force are asked). */
export function checkAxis(world: World, points: readonly V2[]): AxisOrderFail | null {
  if (!Array.isArray(points) || points.length < 2 || points.length > DRAWN.maxAxisPoints || !points.every(finite)) return 'BAD_VALUE';
  if (!DRAWN_AB.axes) return 'DRAW_OFF';
  if (points.some((p) => !world.terrain.inBounds(p.x, p.z))) return 'OUT_OF_BOUNDS';
  if (polyLength(points) < DRAWN.minAxisM) return 'AXIS_SHORT';
  return null;
}

/** Give a unit back to its owner: the axis's binding order ends (the unit's front / task never lost it). */
function release(u: Unit, t: Task): void {
  if (byIntent(t)) {
    if (ownedBy(u, ownerOf(t), t.id)) { transfer(u, null, 'released'); u.thinkAt = 0; }
    if (recs.get(u)?.taskId === t.id) recs.delete(u);
    setParty(u, null);
    return;
  }
  if (ours(u, t)) {
    u.manual = null;
    u.queue = [];
    if (u.behavior !== 'recover' && u.behavior !== 'evacuate') u.behavior = 'advance';
    u.thinkAt = 0;
  }
  if (recs.get(u)?.taskId === t.id) recs.delete(u);
}

/** Take a unit off whatever axis it is on (it gets another order). */
function leaveAxis(f: Faction, u: Unit): void {
  const r = recs.get(u);
  if (!r) return;
  const t = f.command.tasks.list.find((x) => x.id === r.taskId);
  if (t?.force) {
    t.force = t.force.filter((id) => id !== u.id);
    t.assigned = t.force.length;
  }
  recs.delete(u);
}

/** Send `units` to assemble at the tail (group slots). Returns those that can get there. */
function assemble(world: World, t: Task, units: readonly Unit[], tail: V2): Unit[] {
  const g = groupGoals(world, units, tail);
  const out: Unit[] = [];
  for (const u of units) {
    const slot = g.goals.get(u.id);
    if (!slot) continue;
    if (byIntent(t)) {
      // A mission's unit: an intent, not an order. One that a mission of higher priority holds does not come.
      if (!transfer(u, { owner: ownerOf(t), missionId: t.id, goal: slot, stance: 'march', mayHalt: 'bounds', successM: AXIS.formR }, ownerOf(t))) continue;
      recs.set(u, { taskId: t.id, slot, legs: [], arrived: false });
      if (u.behavior === 'rally') u.behavior = 'advance';
      if (t.party) { setParty(u, t.party); t.party.slots[u.id] = slot; }
      u.thinkAt = 0;
      out.push(u);
      continue;
    }
    // The player's own axis: a direct order, which beats every mission (unitIntent.ts).
    playerTakes(u);
    recs.set(u, { taskId: t.id, slot, legs: [], arrived: false });
    u.manual = { type: 'move', dest: slot, arrivedAt: null, hold: true };
    u.queue = [];
    u.thinkAt = 0;
    u.repathAt = 0;
    out.push(u);
  }
  return out;
}

/**
 * Open an attack axis: validate, find the force, put the task on the board in state `forming` and send the force to
 * the tail. The one way to make one (player command and AI alike). `skipped`: named units that cannot go.
 */
export function openAxisTask(world: World, f: Faction, spec: AxisSpec): { ok: true; task: Task; skipped: number } | { ok: false; reason: AxisOrderFail } {
  const bad = checkAxis(world, spec.points);
  if (bad) return { ok: false, reason: bad };
  const nav = world.nav(false, 35);
  const pts: V2[] = [];
  for (let i = 0; i < spec.points.length; i++) {
    // Tail and objective must be ground infantry can stand on; a waypoint in a lake is moved to the shore or dropped.
    const p = nav.nearestPassable(spec.points[i], 80);
    if (p) pts.push({ x: p.x, z: p.z });
    else if (i === 0 || i === spec.points.length - 1) return { ok: false, reason: 'UNREACHABLE' };
  }
  const named = spec.unitIds ? [...new Set(spec.unitIds)].map((id) => world.unitAlive(id)) : null;
  const units = named ? named.filter((u): u is Unit => eligible(f, u)) : forceUnderTail(world, f, pts[0]);
  if (units.length === 0) return { ok: false, reason: 'NO_FORCE' };
  for (const u of units) leaveAxis(f, u);
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'axis', target: `axis:${board.seq}`, pos: pts[pts.length - 1], value: 0, need: units.length, owner: 'hq' }, world.time);
  t.axis = pts;
  t.manual = spec.manual;
  if (!spec.manual) {
    t.mission = spec.mission ?? 'axis';
    t.press = !!spec.press;
    if (spec.shoulderOf !== undefined) { t.shoulderOf = spec.shoulderOf; t.defensive = true; }
    t.leg = 1;
    t.party = makeParty(world, f, t, pts[0], pts[1]);
  }
  const going = assemble(world, t, units, pts[0]);
  if (going.length === 0) {
    board.list = board.list.filter((x) => x !== t);
    return { ok: false, reason: 'UNREACHABLE' };
  }
  t.force = going.map((u) => u.id);
  t.need = t.assigned = going.length;
  setTask(t, 'forming');
  world.note(f.id, 'log.axisOrdered', { n: t.id, units: going.length }, 'info');
  return { ok: true, task: t, skipped: (named?.length ?? units.length) - going.length };
}

/** More units for a live axis (the sector code's force budget, or the player): they assemble at the tail, or join the advance. */
export function reinforceAxis(world: World, f: Faction, taskId: number, ids: readonly number[]): number {
  const t = f.command.tasks.list.find((x) => x.id === taskId && x.kind === 'axis');
  if (!t || taskOver(t) || !t.axis) return -1;
  const have = new Set(t.force ?? []);
  const units = [...new Set(ids)].map((id) => world.unitAlive(id)).filter((u): u is Unit => eligible(f, u) && !have.has(u!.id));
  for (const u of units) leaveAxis(f, u);
  const going = assemble(world, t, units, t.axis[0]);
  if (t.state !== 'forming') advance(world, t, going);
  t.force = [...(t.force ?? []), ...going.map((u) => u.id)];
  t.need = Math.max(t.need, t.force.length);
  t.assigned = t.force.length;
  return going.length;
}

/** Recall an axis: its units go back to their owners, the task leaves the board. False when there is none. */
export function cancelAxisTask(world: World, f: Faction, taskId: number): boolean {
  const board = f.command.tasks;
  const t = board.list.find((x) => x.id === taskId && x.kind === 'axis');
  if (!t) return false;
  end(world, f, t, 'failed', 'recalled');
  board.list = board.list.filter((x) => x !== t);
  return true;
}

function forceOf(world: World, t: Task): Unit[] {
  const out: Unit[] = [];
  for (const id of t.force ?? []) {
    const u = world.unitAlive(id);
    if (u) out.push(u);
  }
  return out;
}

function end(world: World, f: Faction, t: Task, state: 'done' | 'failed', reason: TaskReason): void {
  if (taskOver(t)) return;
  for (const u of forceOf(world, t)) release(u, t);
  t.assigned = 0;
  t.reviewAt = world.time + AXIS.keepS;
  setTask(t, state, reason);
  world.note(f.id, state === 'done' ? 'log.axisDone' : 'log.axisFailed', { n: t.id, why: reason }, state === 'done' ? 'info' : 'warn');
}

/** The body goes: attack-move legs along the axis, group slots at every point (the block keeps its shape). */
function advance(world: World, t: Task, units: readonly Unit[]): void {
  const pts = t.axis ?? [];
  if (units.length === 0 || pts.length < 2) return;
  const legs = pts.slice(1).map((p) => groupGoals(world, units, p).goals);
  for (const u of units) {
    const r = recs.get(u);
    if (!r) continue;
    const mine = legs.map((g, i) => g.get(u.id) ?? pts[i + 1]);
    r.legs = mine;
    if (byIntent(t)) continue; // (a party's units go where their party's plan puts them: planParties)
    const tasks: ManualTask[] = mine.map((dest) => ({ type: 'attackMove', dest, clearSince: null }));
    u.manual = tasks[0];
    u.queue = tasks.slice(1);
    u.thinkAt = 0;
    u.repathAt = 0;
  }
}

function stepTask(world: World, f: Faction, t: Task): void {
  const pts = t.axis ?? [];
  const obj = pts[pts.length - 1];
  const all = forceOf(world, t);
  // A unit whose last leg ended at the objective has arrived (its order is over, it stays on the roll until the end).
  for (const u of all) {
    const r = recs.get(u);
    if (r && r.taskId === t.id && !r.arrived && t.state !== 'forming' && !u.manual && dist(u.pos, obj) <= AXIS.doneR * 2 && (!byIntent(t) || (t.leg ?? 1) >= pts.length - 1)) r.arrived = true;
  }
  // Still ours: under the axis's order, or arrived. The others were given another order, or their order failed
  // (unreachable): they are struck off, and the task is short of them (axiom 1: the loser is told).
  const live = all.filter((u) => ours(u, t) || (recs.get(u)?.taskId === t.id && recs.get(u)!.arrived));
  for (const u of all) if (!live.includes(u) && recs.get(u)?.taskId === t.id) {
    recs.delete(u);
    setParty(u, null);
    if (ownedBy(u, ownerOf(t), t.id)) transfer(u, null, 'struck');
  }
  t.force = live.map((u) => u.id);
  t.assigned = live.length;
  if (live.length === 0) return end(world, f, t, 'failed', all.length > 0 ? 'unreachable' : 'lost');
  if (live.length < t.need * AXIS.lostShare) return end(world, f, t, 'failed', 'lost');

  if (t.state === 'forming') {
    const present = live.filter((u) => dist(u.pos, recs.get(u)!.slot) <= AXIS.formR).length;
    const ready = present >= live.length * AXIS.formShare || world.time - t.issuedAt >= AXIS.formMaxS;
    // An arm of an operation waits for the word (sectorAxis.ts): it reports ready and stays at its tail.
    t.ready = ready;
    if (ready && !t.hold) {
      if (t.party) startParty(world, f, t, live);
      advance(world, t, live);
      t.bestM = 1e9;
      t.progressAt = world.time;
      setTask(t, 'active');
    }
    return;
  }
  // A party with waypoints: on to the next point of the axis when its body is at this one.
  if (t.party && (t.leg ?? 1) < pts.length - 1) {
    const at = pts[t.leg ?? 1];
    if (live.filter((u) => dist(u.pos, at) <= AXIS.doneR + 12 * Math.sqrt(live.length)).length >= live.length * AXIS.doneShare) {
      t.leg = (t.leg ?? 1) + 1;
      aimParty(world, f, t, live);
    }
  }
  // A standing party (a shoulder, a block: `shoulderOf`) is never done: its operation ends it. It does not stall either.
  if (t.shoulderOf !== undefined) { if (t.state === 'blocked') setTask(t, 'active'); t.progressAt = world.time; return; }
  const near = live.filter((u) => recs.get(u)!.arrived || dist(u.pos, obj) <= AXIS.doneR + 12 * Math.sqrt(live.length)).length;
  if (near >= live.length * AXIS.doneShare && !enemyNear(world, f.id, obj, AXIS.clearR)) return end(world, f, t, 'done', '');
  // (an arm its operation has halted to consolidate is not stalled)
  if (t.defensive) { t.progressAt = world.time; return; }
  const mean = live.reduce((s, u) => s + dist(u.pos, obj), 0) / live.length;
  if (mean < t.bestM - AXIS.progressM) {
    t.bestM = mean;
    t.progressAt = world.time;
    if (t.state === 'blocked') setTask(t, 'active');
  } else if (t.state !== 'blocked' && (world.time - t.progressAt >= AXIS.stallS || (t.party && heldSince.has(t) && world.time - heldSince.get(t)! >= AXIS.heldS && world.time - t.progressAt >= AXIS.heldS))) {
    // (a party whose planner holds at the contact line says why: it is outmatched there)
    setTask(t, 'blocked', world.time - t.progressAt >= AXIS.stallS ? 'stalled' : 'outmatched');
    world.note(f.id, 'log.axisBlocked', { n: t.id }, 'warn');
  }
}

// ---------------------------------------------------------------- the party (intent mode)

/** Since when a party's planner has held its line instead of pushing (not data: a look that forgets it only delays the report). */
const heldSince = new WeakMap<Task, number>();

/** The party of an intent-mode axis: a front of its own, off the roll, assembled at the tail. */
function makeParty(world: World, f: Faction, t: Task, tail: V2, next: V2): Front {
  const s = newFront(world, f, { id: `axis:${t.id}`, pos: next }, 0, 0, -t.id);
  s.front = { ...tail };
  s.rally = { ...tail };
  s.facing = Math.atan2(next.z - tail.z, next.x - tail.x);
  s.posture = 'hold';
  s.mode = 'hold';
  s.commanderLostAt = -1;
  return s;
}

/** Aim the party at the current point of its axis (the objective, or a waypoint on the way). */
function aimParty(world: World, f: Faction, t: Task, units: Unit[]): void {
  const s = t.party;
  const pts = t.axis ?? [];
  if (!s || pts.length < 2) return;
  const at = pts[Math.min(pts.length - 1, t.leg ?? 1)];
  issueFrontOrder(world, f, s, { kind: 'attack', a: { ...at }, b: null, issuedAt: world.time, manual: false }, units);
  s.posture = t.press ? 'assault' : 'cautious';
  s.postureSince = world.time;
  s.crossing = null;
}

function startParty(world: World, f: Faction, t: Task, units: Unit[]): void {
  aimParty(world, f, t, units);
  heldSince.delete(t);
}

/**
 * Every front think (fronts.thinkFronts, with the front planner itself as `plan`): the parties of the side's
 * intent-mode axes are planned as fronts are, and their units' intents are made to say what the plan says.
 */
export function planParties(world: World, f: Faction, plan: (world: World, f: Faction, s: Front, units: Unit[], defensive: boolean) => void): void {
  for (const t of f.command.tasks.list) {
    const s = t.party;
    if (t.kind !== 'axis' || !s) continue;
    if (taskOver(t)) continue;
    const units = forceOf(world, t).filter((u) => ours(u, t));
    for (const u of units) { setParty(u, s); if (u.behavior === 'rally') u.behavior = 'advance'; }
    if (t.state === 'forming') {
      // Assembling: every unit on its slot at the tail (the block the body sets out in).
      for (const u of units) { const r = recs.get(u); if (r) s.slots[u.id] = r.slot; }
      continue;
    }
    if (units.length === 0) continue;
    if (s.posture !== 'withdraw') s.posture = t.defensive ? 'hold' : t.press ? 'assault' : 'cautious';
    plan(world, f, s, units, !!t.defensive);
    const holds = s.mode === 'hold';
    if (holds && !t.defensive) { if (!heldSince.has(t)) heldSince.set(t, world.time); } else heldSince.delete(t);
    const last = (t.leg ?? 1) >= (t.axis?.length ?? 2) - 1;
    const stance = holds ? 'hold' : t.press || (last && dist(s.front, s.targetPos) <= AXIS.doneR * 3) ? 'assault' : 'advance';
    for (const u of units) {
      const goal = s.slots[u.id] ?? s.front;
      if (u.intent) Object.assign(u.intent, { goal: { x: goal.x, z: goal.z }, stance, mayHalt: holds ? 'free' : 'bounds', successM: AXIS.slotR, facing: s.facing, tempo: t.tempo ?? 'deliberate' });
    }
  }
}

const steppedAt = new WeakMap<Faction, number>();

/** Every tick from sim.step (cheap: gated to once per `everyS` and to factions with an axis task). */
export function stepAxisTasks(world: World, f: Faction): void {
  const board = f.command.tasks;
  if (!board.list.some((t) => t.kind === 'axis')) return;
  if (world.time - (steppedAt.get(f) ?? -1e9) < AXIS.everyS) return;
  steppedAt.set(f, world.time);
  for (const t of board.list) if (t.kind === 'axis' && !taskOver(t)) stepTask(world, f, t);
  // Finished axes leave the board after `keepS` (the board's own pruning may drop them sooner).
  if (board.list.some((t) => t.kind === 'axis' && taskOver(t) && world.time >= t.reviewAt)) {
    board.list = board.list.filter((t) => !(t.kind === 'axis' && taskOver(t) && world.time >= t.reviewAt));
  }
}
