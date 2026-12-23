import { CROSSING } from './crossingTable';
import { DEFENCE, DEFENCE_AB, isCounterAxis, threatLevel } from './defenceTable';
import { cancelAxisTask, openAxisTask, reinforceAxis } from './drawnAxis';
import { DRAWN_AB } from './drawnOrders';
import { shifted } from './sectorContact';
import { countSector, SECTOR_AB, SECTORS } from './sectorTable';
import { attackForce, sectorsOf, type AxisOp, type Sector } from './sectors';
import { strengthAt, unitValue } from './strength';
import { distToRoute, enemyFeedRoute, feedRoute } from './supplyLines';
import { openTask, setTask, taskOver, type Task } from './tasks';
import { firstCrossing } from './terrainai';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, second round: THE HQ's ATTACKS ARE AXIS TASKS (docs/V6_DESIGN.md section 3.1).
 *
 * An AI HQ (and the player's auto-HQ) commits its attack force (sectors.attackForce: what the budget leaves after the
 * screens and the reserves) at one or two points, as attack axes on its task board (drawnAxis.openAxisTask,
 * `manual: false`): from behind a sector of its line to an enemy-held place near it, the place with the least known
 * enemy for its distance. The rest of the line holds. At most `AXES.max` at a time; an axis that is blocked for
 * `blockedCancelS` is recalled, and all are when the HQ goes over to the defence. The player's own axes are not
 * counted and not touched. Switch: SECTOR_AB.axes.
 *
 * Third round: OPERATIONS. An operation is ONE parent task (kind `operation`) with child axis tasks (`AxisOp` on the
 * sector board). `single` is the axis above; `pincer` is two arms that enter at the two weakest known sectors on the
 * flanks of a stretch of the enemy line and meet at a junction behind it (an enemy-held place, valued by whether it
 * lies on the road that feeds that stretch: supplyLines.ts). The arms assemble, wait for each other (Task.hold /
 * ready) and start together; states forming -> breaking -> closing -> closed -> reducing -> done. One arm stalled or
 * lost: the other goes on as a single axis; both: recalled. Every arm is checked against the crossing on its way
 * (its force is cut to what the crossing passes in `crossMaxS`) and needs a road that feeds its tail. The defender's
 * ladder holds, reduces or recalls the HQ's own axes by the level of the threat against it (defenceTable.ts).
 * Switches: SECTOR_AB.axes, SECTOR_AB.pincer. Table: AXES, PINCER.
 */
export const AXES = {
  /** Axes of one HQ at a time: one, and a second with at least `secondAtUnits` in the attack force. */
  max: 2,
  secondAtUnits: 24,
  /** No axis with fewer units than this; an axis takes this share of the attack force near its tail, at most maxUnits. */
  minUnits: 6,
  forceShare: 0.6,
  maxUnits: 30,
  /** The force is taken within this of the tail (m); the tail lies this far behind the sector's stand line. */
  pickWithinM: 900,
  tailBackM: 60,
  /** Objectives: enemy-held places within this of a sector (m); known enemy there costs this many metres per unit of value; the finish target's places count this x nearer. */
  targetMaxM: 1300,
  enemyCostM: 0.6,
  finishMul: 0.8,
  /** Two axes start at least this far apart (m). */
  apartM: 500,
  /** A new axis at the earliest this long after the last was opened or refused (s); a blocked one is recalled after this long blocked. */
  everyS: 30,
  blockedCancelS: 60,
  /** A live axis below this share of the force it set out with is made up from the attack force near its tail. */
  reinforceBelow: 0.6,
} as const;

export const PINCER = {
  /** A pincer needs this many units in the attack force; each arm takes armShare of it (the rest stays as the operation's reserve). */
  atUnits: 20,
  armShare: 0.45,
  /** The junction: an enemy-held place between junctionMinM and junctionMaxM beyond our line; one on the feed route of the stretch counts cutBonusM nearer. */
  junctionMinM: 150,
  junctionMaxM: 1300,
  cutBonusM: 400,
  onFeedM: 150,
  /** The two entries: the sector with the least known enemy among entrySpan sectors on each side; their middles minApartM … maxApartM apart. */
  entrySpan: 3,
  minApartM: 450,
  maxApartM: 1700,
  /** Each arm must be worth this x the known enemy opposite its entry. */
  superiority: 1.2,
  /** Both arms start when both are assembled, at the latest after formMaxS; the second this long after the first (0: together; > 0: the first is a feint that draws the reserve). */
  formMaxS: 110,
  feintDelayS: 0,
  /** closing: both arms within closingM of the junction; closed: the arms within linkM of each other, or both at the junction. */
  closingM: 450,
  linkM: 260,
  /** An arm blocked this long (after the axis's own stall time) is given up. No new operation for restS after one failed. */
  armStallS: 30,
  restS: 90,
  /** An arm whose way crosses water takes no more units than its crossing passes in this many seconds (crossingTable.ts). */
  crossMaxS: 150,
  /** A finished operation stays on the board this long (s). */
  keepS: 20,
} as const;

const NOT_ASSAULT = new Set(['howitzer', 'mortar', 'recon']);
const fit = (u: Unit): boolean => (u.behavior === 'advance' || u.behavior === 'rally') && u.fortId === null && !NOT_ASSAULT.has(u.def.id) && u.hp >= u.def.maxHp * SECTORS.dealMinHp;
/** Armour and motorised infantry go to the arms first. */
const mobile = (u: Unit): number => (u.def.kind === 'vehicle' ? 0 : u.def.id === 'motor_inf' ? 1 : 2);

const opsOf = (f: Faction): AxisOp[] => f.command.sectors?.ops ?? [];
const orderedArm = (f: Faction, id: number): boolean => opsOf(f).some((o) => o.ordered && o.arms.includes(id));
const aiAxes = (f: Faction): Task[] => f.command.tasks.list.filter((t) => t.kind === 'axis' && t.manual === false && !taskOver(t) && !isCounterAxis(f, t.id) && !orderedArm(f, t.id));

/** May this HQ attack now? Not while it defends, contracts or has the enemy at its capital. */
function attacking(f: Faction): boolean {
  const k = f.directive.kind;
  return (k === 'advance' || k === 'offensive') && !f.command.homeThreat.active;
}

/** How many units an arm from `tail` to `head` may take: all, or what the crossing on its way passes in crossMaxS. */
export function crossingLimit(world: World, tail: V2, head: V2, n: number): number {
  const c = firstCrossing(world, tail, head);
  return c ? Math.min(n, Math.floor(PINCER.crossMaxS / CROSSING.squad.releaseS)) : n;
}

/** Is there a road that feeds `tail` from the capital (a map without roads: yes)? */
const fed = (world: World, f: Faction, tail: V2): boolean => world.map.roads.length === 0 || feedRoute(world, f.id, tail).ok;

interface AxisPick { tail: V2; head: V2; score: number }

function pickAxis(world: World, f: Faction, live: readonly Task[]): AxisPick | null {
  const heads: { pos: V2; owner: number }[] = [];
  for (const o of world.objectives) if (o.owner >= 0 && o.owner !== f.id && world.isHostile(f.id, o.owner)) heads.push({ pos: o.pos, owner: o.owner });
  for (const e of world.factions) if (e.alive && e.id !== f.id && world.isHostile(f.id, e.id)) heads.push({ pos: world.hqPos(e.id), owner: e.id });
  const usedTails = live.map((t) => t.axis?.[0]).filter((p): p is V2 => !!p);
  const usedHeads = live.map((t) => t.pos).filter((p): p is V2 => !!p);
  const cost = new Map<V2, number>();
  let best: AxisPick | null = null;
  for (const s of sectorsOf(f) as readonly Sector[]) {
    if (s.threat === 2 || s.lineId !== null || s.state === 'unmanned') continue;
    const tail = shifted(s, s.standMid, -AXES.tailBackM);
    if (usedTails.some((p) => dist(p, tail) < AXES.apartM)) continue;
    for (const h of heads) {
      const d = dist(s.standMid, h.pos);
      if (d > AXES.targetMaxM || d < 120 || usedHeads.some((p) => dist(p, h.pos) < 150)) continue;
      let c = cost.get(h.pos);
      if (c === undefined) cost.set(h.pos, (c = strengthAt(world, f.id, h.pos, 250) * AXES.enemyCostM));
      const score = (d + c) * (h.owner === f.command.finishTarget ? AXES.finishMul : 1);
      if (!best || score < best.score) best = { tail, head: h.pos, score };
    }
  }
  return best;
}

// ---------------------------------------------------------------- the pincer

export interface PincerPlan { junction: V2; tails: [V2, V2]; arms: [Unit[], Unit[]]; score: number }

/** Split `force` between two tails: armour first, each unit to the nearer tail, `n` a side. */
export function splitArms(force: readonly Unit[], tails: [V2, V2], n: number): [Unit[], Unit[]] {
  const order = [...force].sort((p, q) => mobile(p) - mobile(q) || p.id - q.id).slice(0, Math.min(force.length, Math.ceil(n * 2.2)));
  order.sort((p, q) => (dist(p.pos, tails[0]) - dist(p.pos, tails[1])) - (dist(q.pos, tails[0]) - dist(q.pos, tails[1])) || p.id - q.id);
  return [order.slice(0, n), order.slice(order.length - n)];
}

/**
 * Plan a pincer for `force`: the junction behind the enemy line that costs least for what it cuts, and an entry on
 * each side of it at the weakest known sector. Null with the reason counted when there is none.
 */
export function planPincer(world: World, f: Faction, force: readonly Unit[]): PincerPlan | null {
  const list = sectorsOf(f) as readonly Sector[];
  const n0 = Math.floor(force.length * PINCER.armShare);
  if (force.length < PINCER.atUnits || n0 < AXES.minUnits || list.length < 3) return null;
  let best: PincerPlan | null = null;
  let why = 'noJunction';
  for (const o of world.objectives) {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner)) continue;
    let k = -1;
    let kd = Infinity;
    list.forEach((s, i) => { const d = dist(s.standMid, o.pos); if (d < kd) { kd = d; k = i; } });
    if (k < 0 || kd < PINCER.junctionMinM || kd > PINCER.junctionMaxM) continue;
    const run = Math.floor(list[k].ord / 1e6);
    const entry = (dir: -1 | 1): Sector | null => {
      let pick: Sector | null = null;
      for (let j = 1; j <= PINCER.entrySpan; j++) {
        const s = list[k + dir * j];
        if (!s || Math.floor(s.ord / 1e6) !== run) break;
        if (s.threat === 2 || s.lineId !== null || s.state === 'unmanned') continue;
        if (!pick || s.enemy < pick.enemy) pick = s;
      }
      return pick;
    };
    const L = entry(-1);
    const R = entry(1);
    if (!L || !R) { why = 'noEntries'; continue; }
    const apart = dist(L.standMid, R.standMid);
    if (apart < PINCER.minApartM || apart > PINCER.maxApartM) { why = 'entriesApart'; continue; }
    const tails: [V2, V2] = [shifted(L, L.standMid, -AXES.tailBackM), shifted(R, R.standMid, -AXES.tailBackM)];
    // Every arm over the crossing on its way in time, and fed by a road.
    const n = Math.min(crossingLimit(world, tails[0], o.pos, n0), crossingLimit(world, tails[1], o.pos, n0), AXES.maxUnits);
    if (n < AXES.minUnits) { why = 'crossing'; continue; }
    if (!fed(world, f, tails[0]) || !fed(world, f, tails[1])) { why = 'noFeed'; continue; }
    const arms = splitArms(force, tails, n);
    const value = (us: readonly Unit[]): number => us.reduce((v, u) => v + unitValue(u), 0);
    if (value(arms[0]) < L.enemy * PINCER.superiority || value(arms[1]) < R.enemy * PINCER.superiority) { why = 'noSuperiority'; continue; }
    // What it cuts: the road that feeds the enemy's stretch in front of us, as the map shows it.
    const front = shifted(list[k], list[k].standMid, 200);
    const cut = distToRoute(enemyFeedRoute(world, f.id, o.owner, front), o.pos) <= PINCER.onFeedM;
    const score = kd + strengthAt(world, f.id, o.pos, 250) * AXES.enemyCostM + (L.enemy + R.enemy) * AXES.enemyCostM - (cut ? PINCER.cutBonusM : 0);
    if (!best || score < best.score) best = { junction: o.pos, tails, arms, score };
  }
  if (!best) countSector(`pincerRefused:${why}`);
  return best;
}

/** Open a pincer: the parent `operation` task and its two arms, held at their tails until both are assembled. `ordered`: not the HQ's own choice (a scripted or player's operation: its posture does not recall it). */
export function openPincer(world: World, f: Faction, plan: Pick<PincerPlan, 'junction' | 'tails' | 'arms'>, ordered = false): AxisOp | null {
  const b = f.command.sectors;
  if (!b) return null;
  const arms: Task[] = [];
  for (const k of [0, 1] as const) {
    const r = openAxisTask(world, f, { points: [plan.tails[k], plan.junction], unitIds: plan.arms[k].map((u) => u.id), manual: false });
    if (!r.ok) { countSector(`pincerRefused:${r.reason}`); for (const t of arms) cancelAxisTask(world, f, t.id); return null; }
    r.task.hold = true;
    arms.push(r.task);
  }
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'operation', target: `op:${board.seq}`, pos: plan.junction, value: 0, need: arms[0].need + arms[1].need, owner: 'hq' }, world.time);
  t.assigned = t.need;
  setTask(t, 'forming');
  const op: AxisOp = { id: t.id, taskId: t.id, kind: 'pincer', arms: arms.map((x) => x.id), junction: { ...plan.junction }, state: 'forming', since: world.time, stateAt: world.time, startedAt: 0, closedAt: 0, ordered };
  b.ops.push(op);
  countSector('pincerOpened');
  world.note(f.id, 'log.pincerOrdered', { n: t.need }, 'info');
  return op;
}

/** Open a single axis as an operation of its own (a scripted or ordered thrust: the HQ's posture does not recall it). */
export function openSingle(world: World, f: Faction, tail: V2, head: V2, units: readonly Unit[], ordered = true): AxisOp | null {
  const b = f.command.sectors;
  if (!b) return null;
  const r = openAxisTask(world, f, { points: [tail, head], unitIds: units.map((u) => u.id), manual: false });
  if (!r.ok) { countSector(`axisRefused:${r.reason}`); return null; }
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'operation', target: `op:${board.seq}`, pos: head, value: 0, need: r.task.need, owner: 'hq' }, world.time);
  t.assigned = t.need;
  setTask(t, 'forming');
  const op: AxisOp = { id: t.id, taskId: t.id, kind: 'single', arms: [r.task.id], junction: { ...head }, state: 'forming', since: world.time, stateAt: world.time, startedAt: 0, closedAt: 0, ordered };
  b.ops.push(op);
  return op;
}

function centroid(world: World, t: Task): V2 | null {
  let x = 0;
  let z = 0;
  let n = 0;
  for (const id of t.force ?? []) { const u = world.unitAlive(id); if (u) { x += u.pos.x; z += u.pos.z; n++; } }
  return n > 0 ? { x: x / n, z: z / n } : null;
}

/** Every HQ think: the states of the operations under way. */
function stepOps(world: World, f: Faction): void {
  const b = f.command.sectors;
  if (!b || b.ops.length === 0) return;
  const now = world.time;
  const board = f.command.tasks;
  const set = (op: AxisOp, s: AxisOp['state']): void => { if (op.state !== s) { op.state = s; op.stateAt = now; countSector(`op:${s}`); } };
  for (const op of b.ops) {
    const parent = board.list.find((t) => t.id === op.taskId);
    if (op.state === 'done' || op.state === 'failed') continue;
    const arms = op.arms.map((id) => board.list.find((t) => t.id === id));
    const live = arms.filter((t): t is Task => !!t && !taskOver(t));
    const done = arms.filter((t) => !!t && t.state === 'done').length;
    const bad = (t: Task | undefined): boolean => !t || t.state === 'failed' || (t.state === 'blocked' && now - t.progressAt >= PINCER.armStallS + 120);
    if (op.kind === 'single' && op.state === 'forming' && live.some((t) => t.state !== 'forming')) set(op, 'breaking');
    if (op.kind === 'pincer') {
      if (op.state === 'forming') {
        const ready = live.length === 2 && live.every((t) => t.ready);
        if (op.startedAt === 0 && (ready || now - op.since >= PINCER.formMaxS)) { op.startedAt = now; if (live[0]) live[0].hold = false; }
        if (op.startedAt > 0 && now - op.startedAt >= PINCER.feintDelayS) for (const t of live) t.hold = false;
        if (live.length === 2 && live.every((t) => t.state !== 'forming')) set(op, 'breaking');
      }
      const cs = live.map((t) => centroid(world, t));
      const near = (p: V2 | null, m: number): boolean => !!p && dist(p, op.junction) <= m;
      if (op.state === 'breaking' && live.length + done === 2 && cs.every((p) => near(p, PINCER.closingM))) set(op, 'closing');
      if ((op.state === 'breaking' || op.state === 'closing') && (done === 2 || (cs.length === 2 && !!cs[0] && !!cs[1] && dist(cs[0], cs[1]) <= PINCER.linkM) || (done === 1 && cs.some((p) => near(p, PINCER.linkM))))) {
        set(op, 'closed');
        op.closedAt = now;
        world.note(f.id, 'log.pincerClosed', {}, 'info');
      }
      // The pocket is reduced by the arms themselves and the fronts behind them; the line is cut afresh round the junction when it changes hands (sectors.ts).
      if (op.state === 'closed') set(op, 'reducing');
      if (op.state !== 'reducing' && op.state !== 'forming' || (op.state === 'forming' && now - op.since > PINCER.formMaxS + 60)) {
        const nb = arms.filter(bad).length;
        if (nb === 2) {
          for (const t of live) cancelAxisTask(world, f, t.id);
          set(op, 'failed');
          b.axisNextAt = now + PINCER.restS;
          countSector('pincerRecalled');
        } else if (nb === 1 && op.state !== 'closed') {
          // One arm is spent or stuck: the other goes on as a single axis.
          for (const t of live) if (bad(t)) cancelAxisTask(world, f, t.id);
          op.kind = 'single';
          for (const t of live) t.hold = false;
          countSector('pincerToSingle');
        }
      }
    }
    const st = (): AxisOp['state'] => op.state;
    if (st() !== 'failed' && live.length === 0) set(op, done > 0 ? 'done' : 'failed');
    if (parent) {
      parent.assigned = live.reduce((n, t) => n + t.assigned, 0);
      const over = st() === 'done' || st() === 'failed';
      if (over) { parent.reviewAt = now + PINCER.keepS; setTask(parent, st() === 'done' ? 'done' : 'failed', st() === 'done' ? '' : 'recalled'); }
      else setTask(parent, op.state === 'forming' ? 'forming' : 'active');
    }
  }
  const gone = b.ops.filter((o) => (o.state === 'done' || o.state === 'failed') && now - o.stateAt >= PINCER.keepS);
  if (gone.length > 0) {
    board.list = board.list.filter((t) => !gone.some((o) => o.taskId === t.id));
    b.ops = b.ops.filter((o) => !gone.includes(o));
  }
}

/** Recall an operation (its arms go back to their owners). */
function recallOp(world: World, f: Faction, op: AxisOp): void {
  for (const id of op.arms) cancelAxisTask(world, f, id);
  op.state = 'failed';
  op.stateAt = world.time;
}

/** Every HQ think, after the sectors' budget (command.thinkHighCommand). */
export function thinkAxes(world: World, f: Faction): void {
  const b = f.command.sectors;
  const dealt = !f.isPlayer || f.autoCommand;
  stepOps(world, f);
  const live = aiAxes(f);
  if (!SECTOR_AB.on || !SECTOR_AB.axes || !DRAWN_AB.axes || !b || !dealt || !attacking(f)) {
    for (const t of live) cancelAxisTask(world, f, t.id);
    return;
  }
  // The defender's ladder, rung f: the threat against our own line holds, reduces or recalls our axes (never an ordered operation).
  const level = DEFENCE_AB.on ? threatLevel(f) : 0;
  if (level >= DEFENCE.axisReduceLevel) {
    const old = live.filter((t) => level >= DEFENCE.axisRecallLevel || world.time - t.issuedAt >= DEFENCE.axisMinLifeS);
    const forming = old.filter((t) => t.state === 'forming');
    const active = old.filter((t) => t.state !== 'forming').sort((p, q) => q.issuedAt - p.issuedAt || q.id - p.id);
    const drop = level >= DEFENCE.axisRecallLevel ? old : [...forming, ...(live.length - forming.length >= 2 ? active.slice(0, 1) : [])];
    for (const t of drop) {
      const op = b.ops.find((o) => o.arms.includes(t.id));
      if (op && op.kind === 'pincer') recallOp(world, f, op);
      else cancelAxisTask(world, f, t.id);
      countSector('axisRecalledForThreat');
      if (live.includes(t)) live.splice(live.indexOf(t), 1);
    }
  }
  for (const t of [...live]) {
    if (b.ops.some((o) => o.arms.includes(t.id) && o.kind === 'pincer')) continue;
    if (t.state === 'blocked' && world.time - t.progressAt >= AXES.blockedCancelS + 120) {
      cancelAxisTask(world, f, t.id);
      countSector('axisBlockedRecalled');
      live.splice(live.indexOf(t), 1);
    } else if (t.state === 'active' && t.axis && t.assigned < t.need * AXES.reinforceBelow && level < DEFENCE.axisHoldLevel) {
      const more = attackForce(world, f, t.axis[0], AXES.pickWithinM).filter(fit).slice(0, t.need - t.assigned);
      if (more.length > 0) reinforceAxis(world, f, t.id, more.map((u) => u.id));
    }
  }
  if (world.time < b.axisNextAt || level >= DEFENCE.axisHoldLevel) return;
  const force = attackForce(world, f).filter(fit);
  const max = force.length >= AXES.secondAtUnits ? AXES.max : 1;
  if (live.length >= max || force.length < AXES.minUnits) return;
  b.axisNextAt = world.time + AXES.everyS;
  // A pincer when there is force for two arms and a junction to close on; else one axis.
  if (SECTOR_AB.pincer && live.length === 0 && !b.ops.some((o) => o.state !== 'done' && o.state !== 'failed')) {
    const plan = planPincer(world, f, force);
    if (plan && openPincer(world, f, plan)) return;
  }
  const p = pickAxis(world, f, live);
  if (!p) return;
  const near = force.filter((u) => dist(u.pos, p.tail) <= AXES.pickWithinM).sort((x, y) => dist(x.pos, p.tail) - dist(y.pos, p.tail) || x.id - y.id);
  // (not more than the crossing on its way passes in time, and only where a road feeds the tail)
  const n = crossingLimit(world, p.tail, p.head, Math.min(AXES.maxUnits, Math.ceil(force.length * AXES.forceShare)));
  const units = near.slice(0, n);
  if (units.length < AXES.minUnits) return;
  if (!fed(world, f, p.tail)) { countSector('axisRefused:noFeed'); return; }
  const r = openAxisTask(world, f, { points: [p.tail, p.head], unitIds: units.map((u) => u.id), manual: false });
  countSector(r.ok ? 'axisOpened' : `axisRefused:${r.reason}`);
}
