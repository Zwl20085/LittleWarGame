import { endSentBack } from './unitContext';
import { isDry } from './groupAmmo';
import { checkAxis, checkLine, lineSide, type LineOrderFail } from '../drawnAxis';
import { AXIS } from '../commandTable';
import { drawnOf, sideNormal, type DrawnLine } from '../drawnOrders';
import { levelNum, type Level } from '../orderPriority';
import { strengthAt, unitValue } from '../strength';
import { openTask, setTask as setBoardTask, type Task } from '../tasks';
import type { Faction, Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { fieldUnit, groupOf, groupsOf, GROUPS, registerOf, setTask } from './battleGroups';
import { type BattleGroup, type Level as TaskLevel } from './contracts';
import { sizeArrow } from './forcePlanInput';
import { GROUP_EXEC } from './groupExec';

/**
 * 6.0 THE PLAYER'S DRAWN COMMANDS IN THE STRUCTURE OF BATTLE GROUPS (docs/ARCHITECTURE_6.md section 5).
 *
 * The player's command stays what he drew: the arrow is a record on the task board (kind `axis`, `manual`), the line a
 * DrawnLine. Those records are what the lists, the ink, the level button and the recall button know. What is new is
 * who obeys: not units picked one by one, but BATTLE GROUPS, each with a task of the player's (`byPlayer`), which the
 * force plan leaves alone:
 *   arrow   the nearest groups he has not tasked, up to 2:1 at its tip (forcePlanInput.sizeArrow), or the groups of the
 *           units he named: `attack` with the
 *           arrow as axis, the group nearest the tail as echelon 0, the others behind it
 *   line    the infantry groups near it (or the nearest one): `hold`, each on its own part of the line
 * The register keeps who is bound to what (`bound`: group id -> the command), plain data in the save.
 * BETWEEN TWO COMMANDS OF THE PLAYER THAT WANT THE SAME GROUP THE LEVEL DECIDES: a group stays with the command of the
 * higher level; at the same level the newer command gets it.
 * A task given in the groups panel is the group's own and ends the binding.
 * Recall (cancel) takes the tasks away; the HQ's force plan then plans the groups again. An arrow ends by itself when
 * all its groups report `done`, or when it has no group left.
 */
export interface Bound { kind: 'arrow' | 'line'; id: number; level: TaskLevel }

const d2 = (a: V2, b: V2): number => Math.hypot(a.x - b.x, a.z - b.z);
const taskLevel = (l: Level | undefined): TaskLevel => levelNum(l) as TaskLevel;
const boundOf = (f: Faction): Record<number, Bound> => (registerOf(f).bound ??= {});

/** The level of the player's command `g` is under now (an arrow, a line, a task from the panel); -1: none of his. */
const heldAt = (f: Faction, g: BattleGroup): number => (g.task?.byPlayer ? boundOf(f)[g.id]?.level ?? g.task.level : -1);

/** May a new command of the player of `level` that NAMES `g` take it? Not from one of his commands of a higher level; at the same level the newer gets it. */
const mayBind = (f: Faction, g: BattleGroup, level: TaskLevel): boolean => heldAt(f, g) <= level;

/** Is `g` free for a command of `level` that names nobody? Not tasked by the player, or on a command of his of a LOWER level. */
const freeFor = (f: Faction, g: BattleGroup, level: TaskLevel): boolean => heldAt(f, g) < level;

/** (The command a group leaves counts its force anew at the next look.) */
const bind = (f: Faction, g: BattleGroup, b: Bound): void => { boundOf(f)[g.id] = b; };

/** The binding of `g` ends (a task from the panel, a recall): the task itself is the caller's to change. */
export function unbind(f: Faction, groupId: number): void {
  const m = f.groups?.bound;
  if (m) delete m[groupId];
}

const arrows = (f: Faction): Task[] => f.command.tasks.list.filter((t) => t.state !== 'done' && t.state !== 'failed');

function distToLine(p: V2, pts: readonly V2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t));
  }
  return pts.length === 1 ? d2(p, pts[0]) : best;
}

/** The groups of the units the player named (a group goes as a whole: it is the unit of command). */
function groupsOfUnits(world: World, f: Faction, ids: readonly number[], kinds: readonly string[]): BattleGroup[] {
  const out = new Set<BattleGroup>();
  for (const id of new Set(ids)) {
    const u = world.unitAlive(id) as Unit | undefined;
    if (!u || u.owner !== f.id || !fieldUnit(u)) continue;
    const g = groupOf(world, u);
    if (g && kinds.includes(g.kind)) out.add(g);
  }
  return [...out].sort((a, b) => a.id - b.id);
}

// ---------------------------------------------------------------- the arrow

const ARROW_KINDS = ['infantry', 'armour'] as const;
/**
 * `maxShare`: the most of the side's infantry and armoured groups an arrow that names nobody takes.
 * `tipM`: the enemy at the tip is what is known within this (m; forcePlanInput.sizeArrow counts the same).
 * `weakBelow`: under this ratio the plate warns (the plan asks FORCE.ratio, 2:1, before it begins an operation itself).
 */
export const ARROW6 = { maxShare: 0.5, tipM: 600, weakBelow: 1.6 } as const;

function giveArrow(world: World, f: Faction, t: Task, gs: readonly BattleGroup[]): void {
  const axis = t.axis!;
  const obj = axis[axis.length - 1];
  const prev = axis[axis.length - 2];
  const facing = Math.atan2(obj.z - prev.z, obj.x - prev.x);
  const level = taskLevel(t.level);
  // the nearest to the tail goes first
  const order = [...gs].sort((a, b) => d2(a.centre, axis[0]) - d2(b.centre, axis[0]) || a.id - b.id);
  order.forEach((g, i) => {
    const same = g.task?.byPlayer && g.task.opId === t.id && g.task.kind === 'attack';
    const echelon = same ? g.task!.echelon ?? 0 : i;
    // (who comes behind waits for `go`: thinkPlayerOrders gives it when those before him are through)
    const go = echelon === 0 ? undefined : same ? g.task!.go : false;
    setTask(world, g, {
      ...(same ? { id: g.task!.id } : {}),
      kind: 'attack', area: { a: { ...obj }, b: { ...obj }, depthM: GROUP_EXEC.areaMaxM }, facing, axis: axis.map((p) => ({ ...p })),
      opId: t.id, echelon, ...(go !== undefined ? { go } : {}), level, byPlayer: true,
    });
    bind(f, g, { kind: 'arrow', id: t.id, level });
  });
}

export type Arrow6Result = { ok: true; task: Task; groups: number; refused: number } | { ok: false; reason: 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'AXIS_SHORT' | 'TOO_LONG' | 'UNREACHABLE' | 'NO_FORCE' };

/**
 * The player draws an attack arrow. `refused`: groups that stayed with a command of his of a higher level.
 * NO_FORCE: no infantry or armoured group is free for it.
 */
export function openArrow6(world: World, f: Faction, spec: { points: V2[]; unitIds?: number[]; level?: Level }): Arrow6Result {
  const bad = checkAxis(world, spec.points);
  if (bad) return { ok: false, reason: bad as Exclude<Arrow6Result, { ok: true }>['reason'] };
  const nav = world.nav(false, 35);
  const pts: V2[] = [];
  for (let i = 0; i < spec.points.length; i++) {
    const p = nav.nearestPassable(spec.points[i], 80);
    if (p) pts.push({ x: p.x, z: p.z });
    else if (i === 0 || i === spec.points.length - 1) return { ok: false, reason: 'UNREACHABLE' };
  }
  const level = taskLevel(spec.level);
  const named = !!spec.unitIds && spec.unitIds.length > 0;
  // Units named: their groups, where no command of the player of a higher level holds them. None named: the force
  // plan sizes it (forcePlanInput.sizeArrow): the nearest groups that are free for it, up to 2:1 against what is known
  // at the arrow's tip, at least one. Free: not tasked by the player, or on a command of his of a LOWER level (an
  // arrow that names nobody does not take from a command of its own level; one that names units does).
  const want = named ? groupsOfUnits(world, f, spec.unitIds!, ARROW_KINDS) : sizeArrow(world, f, pts[0], pts[pts.length - 1], (g) => freeFor(f, g, level));
  let gs = want.filter((g) => mayBind(f, g, level));
  // (an arrow that names nobody never takes more than half of the side's infantry and armoured groups, whatever the
  // enemy at its tip: it must not strip the front. Its plate shows the ratio it has; the player names more himself.)
  if (!named) gs = gs.slice(0, Math.max(1, Math.floor(groupsOf(world, f.id).filter((g) => (ARROW_KINDS as readonly string[]).includes(g.kind)).length * ARROW6.maxShare)));
  if (gs.length === 0) return { ok: false, reason: 'NO_FORCE' };
  const board = f.command.tasks;
  const t = openTask(board, pts, world.time, spec.level);
  giveArrow(world, f, t, gs);
  // (the units he named: the arrow is his newest order, a retreat he gave before it is over, under way or arrived)
  for (const id of spec.unitIds ?? []) {
    const u = world.unitAlive(id);
    if (!u || u.owner !== f.id || !gs.some((g) => g.members.includes(id))) continue;
    if (u.manual?.type === 'retreat') { u.manual = null; u.queue = []; }
    endSentBack(u);
  }
  countArrow(world, f, t);
  world.note(f.id, 'log.axisOrdered', { n: t.id, units: t.force.length }, 'info');
  return { ok: true, task: t, groups: gs.length, refused: want.length - gs.length };
}

const groupsBound = (world: World, f: Faction, kind: Bound['kind'], id: number): BattleGroup[] => {
  const m = f.groups?.bound ?? {};
  return groupsOf(world, f.id).filter((g) => m[g.id]?.kind === kind && m[g.id].id === id);
};

/** The record's force for the lists: the members of its groups; and the ratio it has at its tip. */
function countArrow(world: World, f: Faction, t: Task): BattleGroup[] {
  const gs = groupsBound(world, f, 'arrow', t.id);
  t.force = gs.flatMap((g) => g.members);
  const tip = t.axis[t.axis.length - 1];
  const enemy = tip ? strengthAt(world, f.id, tip, ARROW6.tipM) : 0;
  let own = 0;
  for (const id of t.force) { const u = world.units.get(id); if (u && u.hp > 0) own += unitValue(u); }
  if (enemy > 0) t.ratio = Math.round((own / enemy) * 10) / 10;
  else delete t.ratio;
  return gs;
}

function release(world: World, f: Faction, kind: Bound['kind'], id: number): void {
  for (const g of groupsBound(world, f, kind, id)) { unbind(f, g.id); setTask(world, g, null); }
}

/** Recall an arrow: its groups' tasks are taken away, the record leaves the board. */
export function cancelArrow6(world: World, f: Faction, taskId: number): boolean {
  const board = f.command.tasks;
  const t = board.list.find((x) => x.id === taskId);
  if (!t) return false;
  release(world, f, 'arrow', t.id);
  board.list = board.list.filter((x) => x !== t);
  return true;
}

// ---------------------------------------------------------------- the line

/** A line is looked at every so many metres (m). */
const LINE_STEP_M = 40;

/** The stretch one infantry group holds: its squads at a seat each (the tables of the register and the executor). */
const groupLineM = (): number => (GROUPS.establishment.infantry.infantry ?? 1) * GROUP_EXEC.lineSeatM;

/** The part of a polyline between the lengths `from` and `to` along it, as a segment (its two ends). */
function partOf(pts: readonly V2[], from: number, to: number): { a: V2; b: V2 } {
  const at = (s: number): V2 => {
    let left = s;
    for (let i = 0; i + 1 < pts.length; i++) {
      const l = d2(pts[i], pts[i + 1]);
      if (left <= l || i + 2 === pts.length) { const k = l > 0 ? Math.min(1, left / l) : 0; return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, z: pts[i].z + (pts[i + 1].z - pts[i].z) * k }; }
      left -= l;
    }
    return { ...pts[pts.length - 1] };
  };
  return { a: at(from), b: at(to) };
}

function giveLine(world: World, f: Faction, line: DrawnLine, gs: readonly BattleGroup[]): void {
  const pts = line.points;
  let len = 0;
  for (let i = 0; i + 1 < pts.length; i++) len += d2(pts[i], pts[i + 1]);
  const level = taskLevel(line.level);
  // in the order they stand along the line, so that no two cross on the way to their parts
  const along = (g: BattleGroup): number => { const dx = pts[pts.length - 1].x - pts[0].x; const dz = pts[pts.length - 1].z - pts[0].z; return (g.centre.x - pts[0].x) * dx + (g.centre.z - pts[0].z) * dz; };
  const order = [...gs].sort((a, b) => along(a) - along(b) || a.id - b.id);
  order.forEach((g, i) => {
    const part = partOf(pts, (len * i) / order.length, (len * (i + 1)) / order.length);
    // toward the enemy: square to its part, on the side the line was drawn for
    const n = sideNormal(part.a, part.b, line.side);
    const facing = Math.atan2(n.z, n.x);
    const same = g.task?.byPlayer && g.task.kind === 'hold' && boundOf(f)[g.id]?.kind === 'line' && boundOf(f)[g.id].id === line.id;
    setTask(world, g, { ...(same ? { id: g.task!.id } : {}), kind: 'hold', area: { a: part.a, b: part.b, depthM: GROUP_EXEC.areaMaxM }, facing, level, byPlayer: true });
    bind(f, g, { kind: 'line', id: line.id, level });
  });
}

/** The player has drawn a defence line: the record, and the groups that hold it. `flip`: the enemy is on its other side. */
export function openLine6(world: World, f: Faction, points: readonly V2[], flip = false): { ok: true; line: DrawnLine } | { ok: false; reason: LineOrderFail } {
  const bad = checkLine(world, points);
  if (bad) return { ok: false, reason: bad };
  const d = drawnOf(f);
  const pts = points.map((p) => ({ x: p.x, z: p.z }));
  if (!standable(world, pts)) return { ok: false, reason: 'UNREACHABLE' };
  const line: DrawnLine = { id: d.seq++, points: pts, side: lineSide(world, f.id, pts, flip), createdAt: world.time, groups: 0, left: false };
  d.lines = [...d.lines, line];
  const n = manLine6(world, f, line);
  world.note(f.id, n > 0 ? 'log.lineHeld' : 'log.lineNobody', { n: line.id, groups: n }, n > 0 ? 'info' : 'warn');
  return { ok: true, line };
}

/**
 * Who holds a line. As many infantry groups as its length asks for (one per `groupLineM`), the nearest to it first; at least the nearest
 * one. Returns how many hold it (0: no infantry group is free for it).
 */
export function manLine6(world: World, f: Faction, line: DrawnLine): number {
  const pts = line.points;
  let len = 0;
  for (let i = 0; i + 1 < pts.length; i++) len += d2(pts[i], pts[i + 1]);
  const level = taskLevel(line.level);
  const free = groupsOf(world, f.id).filter((g) => g.kind === 'infantry' && !(g.sea && g.sea.stage !== 'port') && freeFor(f, g, level))
    .map((g) => ({ g, d: distToLine(g.centre, pts) })).sort((a, b) => a.d - b.d || a.g.id - b.g.id);
  const n = Math.max(1, Math.ceil(len / groupLineM()));
  // (near it: within the reach of an arrow's tail; when nobody is, the nearest one comes)
  const gs = free.filter((x, i) => i < n && (x.d <= AXIS.tailFrontM || i === 0)).map((x) => x.g);
  if (gs.length > 0) giveLine(world, f, line, gs);
  line.groups = gs.length;
  return gs.length;
}

/** Can men stand along at least half of a line (not in a lake, not on ground nobody gets to)? */
function standable(world: World, pts: readonly V2[]): boolean {
  const nav = world.nav(false, 35);
  let n = 0;
  let ok = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const k = Math.max(1, Math.ceil(d2(pts[i], pts[i + 1]) / LINE_STEP_M));
    for (let j = 0; j <= k; j++) {
      n++;
      if (nav.nearestPassable({ x: pts[i].x + ((pts[i + 1].x - pts[i].x) * j) / k, z: pts[i].z + ((pts[i + 1].z - pts[i].z) * j) / k }, LINE_STEP_M)) ok++;
    }
  }
  return ok * 2 >= n;
}

/** The lines after the look at the bindings: how many hold each; one that has lost its groups, or never had any, gets those that are free now. */
function thinkLines(world: World, f: Faction, taken: ReadonlySet<number>): void {
  for (const line of f.drawn?.lines ?? []) {
    line.groups = groupsBound(world, f, 'line', line.id).length;
    if (line.groups > 0) continue;
    if (taken.has(line.id)) line.left = true;
    if (line.left) continue;
    const n = manLine6(world, f, line);
    if (n > 0) world.note(f.id, 'log.lineHeld', { n: line.id, groups: n }, 'info');
  }
}

/** The line is cancelled: it goes, and its groups' tasks are taken away. */
export function cancelLine6(world: World, f: Faction, lineId: number): boolean {
  const d = f.drawn;
  if (!d?.lines.some((l) => l.id === lineId)) return false;
  release(world, f, 'line', lineId);
  d.lines = d.lines.filter((l) => l.id !== lineId);
  world.note(f.id, 'log.lineCancelled', { n: lineId }, 'info');
  return true;
}

// ---------------------------------------------------------------- level, and the look once a second

/** The player changed the level of a command: its groups' tasks and bindings follow (the same tasks, a new revision). */
export function relevel6(world: World, f: Faction, kind: Bound['kind'], id: number): void {
  if (kind === 'arrow') {
    const t = f.command.tasks.list.find((x) => x.id === id);
    if (t) giveArrow(world, f, t, groupsBound(world, f, 'arrow', id));
  } else {
    const line = f.drawn?.lines.find((l) => l.id === id);
    if (!line) return;
    line.left = false;
    giveLine(world, f, line, groupsBound(world, f, 'line', id));
  }
}

/**
 * THE GROUPS OF AN ARROW GO ONE BEHIND THE OTHER: each gets its `go` when nobody before it is still on his way in: he is through
 * (`done`), or he is stopped, spent or cut, and those behind are not to wait for him for ever. Gone stays gone.
 */
function letThrough(on: readonly BattleGroup[]): void {
  const over = (g: BattleGroup): boolean => g.state === 'done' || g.state === 'blocked' || g.state === 'spent' || g.state === 'cut';
  for (const g of on) if (g.task && g.task.go === false && on.every((x) => (x.task?.echelon ?? 0) >= (g.task!.echelon ?? 0) || over(x))) g.task.go = true;
}

/** Why an arrow can go no further, whatever its ratio: every group that has not finished is cut off, or has no round left. */
const halted = (world: World, on: readonly BattleGroup[]): 'cut' | 'ammo' | null => {
  const able = on.filter((g) => g.state !== 'done' && g.state !== 'spent');
  if (able.length === 0) return null;
  return able.every((g) => g.state === 'cut') ? 'cut' : able.every((g) => g.state === 'cut' || isDry(world, g)) ? 'ammo' : null;
};

/**
 * Once a second, after the register's look and before the force plan (groups/command6.ts): bindings of groups that are
 * gone, or whose task is no longer the player's (he gave another in the panel, or took it away), end; an arrow whose
 * groups are all `done` is done, one with no group left has failed (`gone`); a group that took over one bound to a
 * command (register: `merged`) changes nothing: the larger keeps its own task. An arrow whose groups are all cut off or
 * without a round ends with that reason (`halted`). A line nobody holds gets the groups that are free (`thinkLines`).
 */
export function thinkPlayerOrders(world: World, f: Faction): void {
  if (!f.alive) return;
  const m = f.groups?.bound;
  const live = arrows(f);
  if ((!m || Object.keys(m).length === 0) && live.length === 0 && (f.drawn?.lines.length ?? 0) === 0) return;
  const gs = groupsOf(world, f.id);
  const taken = new Set<number>(); // lines the player took a group off
  if (m) {
    const byId = new Map(gs.map((g) => [g.id, g]));
    for (const key of Object.keys(m)) {
      const id = Number(key);
      const g = byId.get(id);
      const b = m[id];
      const mine = g?.task?.byPlayer && (b.kind === 'arrow' ? g.task.opId === b.id && g.task.kind === 'attack' : g.task.kind === 'hold' && g.task.opId === undefined);
      if (!mine) delete m[id];
      if (!mine && g && b.kind === 'line') taken.add(b.id);
    }
  }
  thinkLines(world, f, taken);
  for (const t of live) {
    const on = countArrow(world, f, t);
    letThrough(on);
    if (on.length === 0) {
      setBoardTask(t, 'failed', 'gone');
      f.command.tasks.list = f.command.tasks.list.filter((x) => x !== t);
      world.note(f.id, 'log.axisFailed', { n: t.id, why: 'gone' }, 'warn');
    } else if (halted(world, on)) {
      // (it cannot go on: the arrow ends with its reason and the groups are the plan's again, which brings them back into supply or out)
      const why = halted(world, on)!;
      setBoardTask(t, 'failed', why);
      release(world, f, 'arrow', t.id);
      f.command.tasks.list = f.command.tasks.list.filter((x) => x !== t);
      world.note(f.id, why === 'cut' ? 'log.axisCut' : 'log.axisNoAmmo', { n: t.id, why }, 'warn');
    } else if (on.every((g) => g.state === 'done')) {
      setBoardTask(t, 'done');
      release(world, f, 'arrow', t.id);
      f.command.tasks.list = f.command.tasks.list.filter((x) => x !== t);
      world.note(f.id, 'log.axisDone', { n: t.id, why: '' }, 'info');
    } else {
      const moving = on.some((g) => g.state !== 'gathering');
      const stuck = on.every((g) => g.state === 'blocked' || g.state === 'spent' || g.state === 'cut');
      setBoardTask(t, stuck ? 'blocked' : moving ? 'active' : 'forming', stuck ? 'stalled' : '');
    }
  }
}
