import { DRAWN, DRAWN_AB, polyLength } from './drawnOrders';
import { BYPASS, marching } from './bypassTable';
import { isCombatant } from './formulas';
import { groupGoals } from './groupOrder';
import { enemyNear } from './structures';
import { openTask, setHold, setTask, taskOver, unblock, type Task, type TaskReason } from './tasks';
import type { Faction, Front, ManualTask, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { onRelease, ownedBy, playerTakes, transfer } from './unitIntent';
import { drawnMayTake, hqLevel, levelNum, ORDER_AB, ORDER_COUNT, type Level } from './orderPriority';
import { setParty } from './frontref';
import { hqParty } from './frontslots';
import { bold } from './hqOps';
import { issueFrontOrder, newFront } from './fronts';

/**
 * 6.0 attack axis (docs/V6_DESIGN.md 3.2): an arrow drawn on the map becomes a task of kind `axis` on the HQ's task
 * board (tasks.ts): polyline tail -> objective, a force, and a state reported up (docs/AI_DESIGN.md axiom 2):
 *   forming  the force goes to the tail (group slots, groupOrder.ts) and waits there for the body;
 *   active   it advances along the axis by attack-move legs, slots again at the objective;
 *   blocked  no progress for `stallS` (reason `stalled`); it goes on when the advance moves again;
 *   done     the body stands on the objective and no known enemy is on it; the units go back to their owners;
 *   failed   the force is spent (`lost`), none could reach the axis (`unreachable`), or it was recalled.
 * Two modes, one task shape (`openAxisTask` serves both):
 *   the PLAYER's arrow (`manual: true`)  a party too (owner `arrow`, DRAWN_AB.arrowParty), under the one ladder;
 *     with the switch off, the 6.0 stage B way: binding manual orders (behavior.runManual: move-and-hold to assemble,
 *     attack-move legs to advance), which return before the reflex ladder (no fire groups, close assault, breach);
 *   every planner's axis (`manual: false`)  the party described below.
 * Neither changes a unit's home front: it gets the unit back when the axis ends (`release`).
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
  /**
   * ...or, for a task of the HQ (the player's arrow forms up as before), as soon as the body is GATHERED: `formBodyShare` of it within `formBodyR` of the tail. The party's block
   * (frontslots.partyBlock) deals each squad its place by where it stands, so the last 100 m to an exact assembly
   * slot are walked forward, in the block, not at the tail (a main effort of 30 squads stood 90 s at its tail with
   * 32 % of its squad-time on the slot: lab arm trace). 0: off.
   */
  formBodyR: 160,
  formBodyShare: 0.6,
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
  /** orderPriority.ts: the command's level (default: normal for the player's, `hqLevel` for the HQ's). */
  readonly level?: Level;
  /** Who owns the force of an intent-mode axis (unitIntent.OWNER_PRIORITY): an arm of an operation, or a counter-stroke of the defender's ladder. */
  readonly mission?: 'axis' | 'counter';
  /** The party goes in as an assault (it pushes at even odds); else it is cautious. */
  readonly press?: boolean;
  /** A standing party at the last point (a shoulder of arm `shoulderOf`): it holds there until its operation ends it. */
  readonly shoulderOf?: number;
  /** The reason the missions that lose a unit to this axis are told (unitIntent.transfer); default: the axis's owner. A reserve's own counter-stroke says `reserve`: its units going over to it is not a take. */
  readonly by?: string;
}

/** What the axis ordered of a unit: its slot at the tail and its legs. Sim-side; a unit carries one at most. */
interface Rec { readonly taskId: number; slot: V2; legs: V2[]; arrived: boolean }
/** Carried out by intents and a party (every planner's axis; the player's arrow too, DRAWN_AB.arrowParty), not by manual orders. */
const byIntent = (t: Task): boolean => t.manual === false || !!t.party;
const ownerOf = (t: Task): 'axis' | 'counter' | 'arrow' => t.mission ?? 'axis';
onRelease('axis', (u: Unit) => { recs.delete(u); setParty(u, null); });
onRelease('arrow', (u: Unit) => { recs.delete(u); setParty(u, null); });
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
  !!u && u.owner === f.id && u.hp > 0 && !u.fixed && !u.routing && !u.rail && isCombatant(u.def) && (u.primary !== null || u.def.id === 'engineer');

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

/**
 * orderPriority.ts: a unit the player named for a new arrow stays on the arrow it is on when that one's level is HIGHER
 * (the newer of two arrows of the same level gets the units he names for it: naming them is his newer word).
 */
function staysOnArrow(f: Faction, u: Unit, level: Level | undefined): boolean {
  if (!ORDER_AB.on) return false;
  const r = recs.get(u);
  const old = r ? f.command.tasks.list.find((x) => x.id === r.taskId) : undefined;
  if (!old || !old.manual || taskOver(old) || levelNum(old.level) <= levelNum(level)) return false;
  ORDER_COUNT.keptByLevel++;
  return true;
}

/** Send `units` to assemble at the tail (group slots). Returns those that can get there. */
function assemble(world: World, t: Task, units: readonly Unit[], tail: V2, by?: string): Unit[] {
  const g = groupGoals(world, units, tail);
  const out: Unit[] = [];
  for (const u of units) {
    const slot = g.goals.get(u.id);
    if (!slot) continue;
    if (byIntent(t)) {
      // A mission's unit: an intent, not an order. One that a mission of higher priority holds does not come.
      // (the player's arrow is the player's new order to it: its direct order ends and whatever mission held it is told)
      // (orderPriority.ts: an arrow under `high` leaves the capital's last guard; a unit of another arrow of a HIGHER level was struck off the list by `staysOnArrow`)
      if (t.manual && !drawnMayTake(u, t.level)) continue;
      if (t.manual) { playerTakes(u); u.manual = null; u.queue = []; }
      if (!transfer(u, { owner: ownerOf(t), missionId: t.id, goal: slot, stance: 'march', mayHalt: 'bounds', successM: AXIS.formR, level: hqLevel(t), orderAt: t.issuedAt }, by ?? ownerOf(t))) continue;
      recs.set(u, { taskId: t.id, slot, legs: [], arrived: false });
      if (u.behavior === 'rally') u.behavior = 'advance';
      if (t.party) { setParty(u, t.party); t.party.slots[u.id] = slot; }
      u.thinkAt = 0;
      out.push(u);
      continue;
    }
    // The player's own axis: a direct order, which beats every mission (unitIntent.ts).
    if (!drawnMayTake(u, t.level)) continue;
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
  const units = (named ? named.filter((u): u is Unit => eligible(f, u)) : forceUnderTail(world, f, pts[0])).filter((u) => !(spec.manual && staysOnArrow(f, u, spec.level)));
  if (units.length === 0) return { ok: false, reason: 'NO_FORCE' };
  for (const u of units) leaveAxis(f, u);
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'axis', target: `axis:${board.seq}`, pos: pts[pts.length - 1], value: 0, need: units.length, owner: 'hq' }, world.time);
  t.axis = pts;
  t.manual = spec.manual;
  if (spec.level) t.level = spec.level;
  if (!spec.manual || DRAWN_AB.arrowParty) {
    // (the player's arrow: owner `arrow`, above every planner and below a direct order; it goes in as an assault)
    t.mission = spec.manual ? 'arrow' : spec.mission ?? 'axis';
    t.press = spec.manual ? true : !!spec.press;
    if (spec.shoulderOf !== undefined) { t.shoulderOf = spec.shoulderOf; setHold(t, 'shoulder', true); }
    t.leg = 1;
    t.party = makeParty(world, f, t, pts[0], pts[1]);
  }
  const going = assemble(world, t, units, pts[0], spec.by);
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
  const units = [...new Set(ids)].map((id) => world.unitAlive(id)).filter((u): u is Unit => eligible(f, u) && !have.has(u!.id) && !(t.manual && staysOnArrow(f, u, t.level)));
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

/**
 * The operation gives a live party a new last point (the inner ring of a closed pincer turns on the pocket; an
 * exploitation goes on): the axis is lengthened and the party aimed at it. False: no such live intent-mode axis.
 */
export function extendAxis(world: World, f: Faction, taskId: number, point: V2, opts: { press?: boolean; tempo?: 'deliberate' | 'fast'; via?: V2 | null } = {}): boolean {
  const t = f.command.tasks.list.find((x) => x.id === taskId && x.kind === 'axis');
  if (!t || taskOver(t) || !t.party || !t.axis || t.state === 'forming') return false;
  const nav = world.nav(false, 35);
  const p = nav.nearestPassable(point, 80);
  if (!p) return false;
  const via = opts.via ? nav.nearestPassable(opts.via, 80) : null;
  const from = t.axis.length;
  t.axis = [...t.axis, ...(via ? [{ x: via.x, z: via.z }] : []), { x: p.x, z: p.z }];
  (t as { pos: V2 | null }).pos = { x: p.x, z: p.z };
  t.leg = from;
  if (t.party) marching.delete(t.party); // (a new objective: whatever waypoint it was marching to is behind it)
  if (opts.press !== undefined) t.press = opts.press;
  if (opts.tempo) t.tempo = opts.tempo;
  t.bestM = 1e9;
  t.progressAt = world.time;
  const live = forceOf(world, t).filter((u) => ours(u, t));
  for (const u of live) { const r = recs.get(u); if (r) r.arrived = false; }
  aimParty(world, f, t, live);
  unblock(t, 'march');
  return true;
}

/** How long the planner of this party has held at the contact line instead of pushing (s; 0 when it pushes). */
export const partyHeldFor = (t: Task, now: number): number => (heldSince.has(t) ? now - heldSince.get(t)! : 0);

/**
 * BYPASS (bypassTable.ts): the party goes by `via` to the point it was bound for. The waypoint goes into its axis
 * before the current point; until its body is there it marches (takes up no contact on the way).
 */
export function rerouteAxis(world: World, f: Faction, taskId: number, via: V2): boolean {
  const t = f.command.tasks.list.find((x) => x.id === taskId && x.kind === 'axis');
  if (!t || taskOver(t) || !t.party || !t.axis || t.state === 'forming' || t.ring) return false;
  const p = world.nav(false, 35).nearestPassable(via, 80);
  if (!p) return false;
  const leg = Math.min(t.axis.length - 1, t.leg ?? 1);
  t.axis = [...t.axis.slice(0, leg), { x: p.x, z: p.z }, ...t.axis.slice(leg)];
  t.leg = leg;
  t.bestM = 1e9;
  t.progressAt = world.time;
  heldSince.delete(t);
  marching.add(t.party);
  const live = forceOf(world, t).filter((u) => ours(u, t));
  aimParty(world, f, t, live);
  unblock(t, 'march');
  return true;
}

/**
 * ALL-ROUND DEFENCE (a pocket: pocketCommand.ts). The party of `taskId` stands in a ring round `centre`, every unit
 * facing outward, from now on (no assembly: they are where they are); `null` ends the ring (the party is planned as
 * any other again). A ring is a standing party: never done, never stalled; its operation ends it.
 */
export function standRing(world: World, f: Faction, taskId: number, ring: { centre: V2; r: number } | null): boolean {
  const t = f.command.tasks.list.find((x) => x.id === taskId && x.kind === 'axis');
  if (!t || taskOver(t) || !t.party) return false;
  t.ring = ring ? { centre: { ...ring.centre }, r: ring.r } : undefined;
  setHold(t, 'ring', !!ring);
  if (ring && t.state === 'forming') {
    t.hold = false;
    startParty(world, f, t, forceOf(world, t).filter((u) => ours(u, t)));
    t.progressAt = world.time;
    setTask(t, 'active');
  }
  return true;
}

/** The ring's places: the units in the order of their bearing from the centre, evenly round it, each on ground it can stand on. */
function planRing(world: World, t: Task, s: Front, units: readonly Unit[]): void {
  const ring = t.ring!;
  const nav = world.nav(false, 35);
  const by = [...units].sort((a, b) => Math.atan2(a.pos.z - ring.centre.z, a.pos.x - ring.centre.x) - Math.atan2(b.pos.z - ring.centre.z, b.pos.x - ring.centre.x) || a.id - b.id);
  const a0 = by.length > 0 ? Math.atan2(by[0].pos.z - ring.centre.z, by[0].pos.x - ring.centre.x) : 0;
  s.mode = 'hold';
  s.posture = 'hold';
  s.front = { ...ring.centre };
  by.forEach((u, i) => {
    const a = a0 + (i / by.length) * Math.PI * 2;
    const want = { x: ring.centre.x + Math.cos(a) * ring.r, z: ring.centre.z + Math.sin(a) * ring.r };
    const p = nav.nearestPassable(want, 40) ?? ring.centre;
    const goal = { x: p.x, z: p.z };
    s.slots[u.id] = goal;
    const r = recs.get(u);
    if (r) r.slot = goal;
    if (u.intent) Object.assign(u.intent, { goal, stance: 'hold', mayHalt: 'free', successM: AXIS.slotR, facing: a, tempo: 'deliberate' });
  });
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
  if (live.length < t.need * (t.bold ? bold('lostShare', t.bold) : AXIS.lostShare)) return end(world, f, t, 'failed', 'lost');

  if (t.state === 'forming') {
    const present = live.filter((u) => dist(u.pos, recs.get(u)!.slot) <= AXIS.formR).length;
    const tail = t.axis?.[0];
    const gathered = AXIS.formBodyShare > 0 && t.manual === false && !!tail && !t.ring && live.filter((u) => dist(u.pos, tail) <= AXIS.formBodyR).length >= live.length * AXIS.formBodyShare * (t.bold ? bold('formShare', t.bold) : 1);
    const ready = present >= live.length * AXIS.formShare || gathered || world.time - t.issuedAt >= (t.bold ? bold('formMaxS', t.bold) : AXIS.formMaxS);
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
  // (a party marches without a contact line only toward a waypoint: on its last leg it always takes up the contact)
  if (t.party && (t.leg ?? 1) >= pts.length - 1) marching.delete(t.party);
  if (t.party && (t.leg ?? 1) < pts.length - 1) {
    const at = pts[t.leg ?? 1];
    if (live.filter((u) => dist(u.pos, at) <= AXIS.doneR + 12 * Math.sqrt(live.length)).length >= live.length * AXIS.doneShare) {
      t.leg = (t.leg ?? 1) + 1;
      marching.delete(t.party); // (the bypass waypoint is reached: from here the party takes up the contact on its way again)
      aimParty(world, f, t, live);
    }
  }
  // A standing party (a shoulder, a block: `shoulderOf`) is never done: its operation ends it. It does not stall either.
  // (so is a probe or a holding attack: it stands in contact until its time is up — sectorAxis.planOps ends it —, it is not "done" on arrival)
  if (t.shoulderOf !== undefined || t.ring || t.holding) { unblock(t, 'march'); t.progressAt = world.time; return; }
  const near = live.filter((u) => recs.get(u)!.arrived || dist(u.pos, obj) <= AXIS.doneR + 12 * Math.sqrt(live.length)).length;
  if (near >= live.length * AXIS.doneShare && !enemyNear(world, f.id, obj, AXIS.clearR)) {
    // (an arm its operation has a sequel for stays on its objective and says so: `stay`, `reached`)
    if (t.stay) { t.reached = true; t.progressAt = world.time; return; }
    return end(world, f, t, 'done', '');
  }
  t.reached = false;
  // (an arm its operation has halted to consolidate is not stalled)
  if (t.defensive) { t.progressAt = world.time; return; }
  const mean = live.reduce((s, u) => s + dist(u.pos, obj), 0) / live.length;
  if (mean < t.bestM - AXIS.progressM) {
    t.bestM = mean;
    t.progressAt = world.time;
    unblock(t, 'march');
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
    if (t.ring) { planRing(world, t, s, units); continue; }
    if (t.state === 'forming') {
      // Assembling: every unit on its slot at the tail (the block the body sets out in).
      for (const u of units) { const r = recs.get(u); if (r) s.slots[u.id] = r.slot; }
      continue;
    }
    if (units.length === 0) continue;
    if (s.posture !== 'withdraw') s.posture = t.defensive ? 'hold' : t.press ? 'assault' : 'cautious';
    // (the planner writes the mode only in contact: a party that has no contact on its way marches, it does not keep the `hold` of its last contact)
    s.mode = t.defensive ? 'hold' : 'advance';
    hqParty(s, t.manual === false, t.bold ? bold('goRatio', t.bold) : 0, t.bold ? Math.round(bold('cols', t.bold)) : 0);
    plan(world, f, s, units, !!t.defensive);
    const holds = s.mode === 'hold';
    if (holds && !t.defensive) { if (!heldSince.has(t)) heldSince.set(t, world.time); } else heldSince.delete(t);
    const last = (t.leg ?? 1) >= (t.axis?.length ?? 2) - 1;
    // (BYPASS.marchThrough: a party on its way to a bypass waypoint MARCHES: its units go to their places and return
    // fire only (unitIntent.withdrawing, mayHalt never), they do not settle into a fire fight with the body they are
    // going round — its screen faces that. Lab pocket-held: the northern arm of the pincer, 250 m from the body it
    // had just left a screen on, stood in that fire fight for 160 s with its party "advancing", 300 m short of its waypoint.)
    const through = BYPASS.marchThrough && marching.has(s) && !holds;
    const stance = holds ? 'hold' : through ? 'march' : t.press || (last && dist(s.front, s.targetPos) <= AXIS.doneR * 3) ? 'assault' : 'advance';
    for (const u of units) {
      const goal = s.slots[u.id] ?? s.front;
      if (u.intent) Object.assign(u.intent, { goal: { x: goal.x, z: goal.z }, stance, mayHalt: holds ? 'free' : through ? 'never' : 'bounds', successM: AXIS.slotR, facing: s.facing, tempo: t.tempo ?? 'deliberate' });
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
