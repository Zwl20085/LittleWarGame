import { GROUP_PARTY } from '../crossingArbiter';
import { firstCrossing } from '../terrainai';
import { enemyNear } from '../theatreq';
import type { Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { COMMAND6_AB, type Area, type BattleGroup, type GroupState, type GroupTask, type UnitPurpose, type UnitRole, type UnitTask } from './contracts';

/**
 * 6.0 HOW A BATTLE GROUP CARRIES OUT ITS TASK (docs/ARCHITECTURE_6.md 3.1, 3.3; contracts.ts).
 *
 * In: a BattleGroup with a GroupTask. Out: a UnitTask for every member: a role, a purpose, an AREA and a facing. Never
 * a point to stand on: inside its area the unit chooses (unitAction.ts). Up goes the group's state with a reason.
 *
 * A member has a SEAT (role, purpose, lane, half): the deal is made once for a task and kept by member, so one
 * casualty does not renumber the others. A UnitTask changes only when
 *   - the task changes (its id or its revision),
 *   - the group's phase changes (gathered, started, objective taken, a bound made, a march leg reached), or
 *   - a real loss or arrival changes a seat (a lost forward seat is taken by the local reserve; an arrival takes a
 *     vacant seat).
 * Nothing here is redone because time has passed: `execGroup` may be called at any rate and leaves every UnitTask as
 * it is until one of those events.
 *
 * The executor sees the world only through `ExecView` (tests hand it a made-up one); `worldView` is the real one.
 * It reads nothing of the old Front.
 */

/** Geometry of the deal. Lengths only: there is no time constant in this file. */
export const GROUP_EXEC = {
  /** An area is at least / at most this deep (m). */
  areaMinM: 60,
  areaMaxM: 150,
  /** One squad's stretch of a line (m); a longer line is held with gaps, a shorter one leaves squads for the depth. */
  lineSeatM: 100,
  /** From this many squads one is the local reserve of a holding group. */
  reserveFrom: 5,
  /** The depth stands this far behind the line (m), the reserve and the indirect weapons this far. */
  depthBackM: 150,
  rearBackM: 300,
  /** Farther than this from where its task begins (m) a group marches there as a body, in legs of legM round places of legR. */
  marchM: 450,
  legM: 350,
  legR: 120,
  /** A body counts as in (a leg, the assembly, an objective) when all its fit members are, less one in this many (stragglers). */
  stragglerIn: 5,
  /** The assembly lies this far short of the objective when the task names no start line (m), and is moved back by this step while the enemy is known within enemyClearM of it (at most backSteps times). */
  assemblyM: 450,
  backStepM: 150,
  backSteps: 4,
  enemyClearM: 300,
  /** The base of fire stands this share of its shortest direct weapon's range short of the objective. */
  baseRangeShare: 0.7,
} as const;

/** What the executor needs to know of a member. `fit`: alive and under command (not routing); `stuck`: fit but pinned. */
export interface Member { id: number; pos: V2; cls: string; rangeM: number; fit: boolean; stuck: boolean }

export interface ExecView {
  readonly time: number;
  /** Null: dead or gone. */
  member(id: number): Member | null;
  /** Known enemy value on the area and within `marginM` of it. */
  enemyOn(owner: number, area: Area, marginM: number): number;
  /** The first river crossing on the way: where to stage before it and where the way lands beyond it. */
  crossing(from: V2, to: V2): { near: V2; far: V2 } | null;
  /** Is the group cut off from its supply? */
  cut(g: BattleGroup): boolean;
}

type Phase = 'march' | 'gather' | 'assault' | 'stand' | 'boundA' | 'boundB' | 'over';
type Kind = 'squad' | 'engineer' | 'mg' | 'at' | 'indirect' | 'tank' | 'tail';

interface Seat { role: UnitRole; purpose: UnitPurpose; lane: number; of: number; half: 0 | 1; kind: Kind }

/** The executor's memory of one group. */
interface GroupExec {
  taskId: number;
  revision: number;
  phase: Phase;
  seats: Map<number, Seat>;
  /** The march: places on the way and the one the body is bound for. */
  legs: V2[];
  leg: number;
  /** Where the group gathers for an attack, and where its base of fire stands. */
  assembly: Area | null;
  base: Area | null;
  /** Assault seats dealt (what "half of them lost" is measured against). */
  assault0: number;
  /** Where each half stood when a withdrawal began. */
  from: Area | null;
  /** Counts up with every change of any member's task. */
  rev: number;
}

export interface ExecStore { groups: Map<number, GroupExec>; tasks: Map<number, UnitTask> }
export const createExecStore = (): ExecStore => ({ groups: new Map(), tasks: new Map() });

// ---------------------------------------------------------------- geometry

const KIND: Readonly<Record<string, Kind>> = {
  infantry: 'squad', recon: 'squad', motor_inf: 'squad', engineer: 'engineer', mg: 'mg', at_gun: 'at', mortar: 'indirect', howitzer: 'indirect',
  light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank',
};
const kindOf = (m: Member): Kind => KIND[m.cls] ?? 'tail';
const dist = (p: V2, q: V2): number => Math.hypot(p.x - q.x, p.z - q.z);
const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const lengthOf = (a: Area): number => dist(a.a, a.b);
const depthOf = (m: number): number => Math.max(GROUP_EXEC.areaMinM, Math.min(GROUP_EXEC.areaMaxM, m));
const place = (p: V2, r: number): Area => ({ a: { ...p }, b: { ...p }, depthM: r });

/** Distance from `p` to the stretch of an area. */
function offStretch(p: V2, a: Area): number {
  const vx = a.b.x - a.a.x;
  const vz = a.b.z - a.a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.a.x) * vx + (p.z - a.a.z) * vz) / l2)) : 0;
  return Math.hypot(p.x - (a.a.x + vx * t), p.z - (a.a.z + vz * t));
}
export const inArea = (p: V2, a: Area): boolean => offStretch(p, a) <= a.depthM;

/** The stretch of an area as a line across `facing`: a place becomes a line of its own width. */
function stretchOf(area: Area, facing: number): { a: V2; b: V2 } {
  if (lengthOf(area) >= 1) return area;
  const lx = -Math.sin(facing);
  const lz = Math.cos(facing);
  const r = area.depthM;
  return { a: { x: area.a.x - lx * r, z: area.a.z - lz * r }, b: { x: area.a.x + lx * r, z: area.a.z + lz * r } };
}

/** Lane `lane` of `of` on the area's stretch, `backM` behind it (against `facing`); `spread`: lanes this many wide, so support weapons overlap. */
function laneArea(area: Area, facing: number, lane: number, of: number, backM: number, depthM: number, spread = 1): Area {
  const s = stretchOf(area, facing);
  const n = Math.max(1, of);
  const c = (lane + 0.5) / n;
  const h = Math.min(0.5, spread / (2 * n));
  const t0 = Math.max(0, c - h);
  const t1 = Math.min(1, c + h);
  const bx = -Math.cos(facing) * backM;
  const bz = -Math.sin(facing) * backM;
  const at = (t: number): V2 => ({ x: s.a.x + (s.b.x - s.a.x) * t + bx, z: s.a.z + (s.b.z - s.a.z) * t + bz });
  return { a: at(t0), b: at(t1), depthM: depthOf(depthM) };
}

const back = (area: Area, facing: number, m: number, depthM = area.depthM): Area => ({
  a: { x: area.a.x - Math.cos(facing) * m, z: area.a.z - Math.sin(facing) * m }, b: { x: area.b.x - Math.cos(facing) * m, z: area.b.z - Math.sin(facing) * m }, depthM: depthOf(depthM),
});

/** Where along the stretch a point lies (0 - 1), to deal lanes in the order the members stand in. */
function along(p: V2, area: Area, facing: number): number {
  const s = stretchOf(area, facing);
  const vx = s.b.x - s.a.x;
  const vz = s.b.z - s.a.z;
  return ((p.x - s.a.x) * vx + (p.z - s.a.z) * vz) / Math.max(1, vx * vx + vz * vz);
}

const sameArea = (p: Area, q: Area): boolean => p.depthM === q.depthM && p.a.x === q.a.x && p.a.z === q.a.z && p.b.x === q.b.x && p.b.z === q.b.z;

// ---------------------------------------------------------------- the deal

const GOING = new Set<GroupTask['kind']>(['attack', 'exploit', 'breakout']);

/**
 * Seats for the members, in the order they stand along the task's stretch (id breaks ties): the deal for a task.
 * hold / garrison: a line of squads (one per lineSeatM), the rest in depth, one local reserve; block: no depth;
 * screen: every squad on the line. Machine guns and anti-tank guns on the line with overlapping stretches,
 * indirect weapons behind, engineers at work on the line, tanks the reserve.
 * attack / exploit / breakout: squads and tanks assault; machine guns, anti-tank guns and (attack only) one squad
 * in three are the base of fire; indirect weapons support from where they reach.
 */
function deal(task: GroupTask, members: readonly Member[]): Map<number, Seat> {
  const seats = new Map<number, Seat>();
  const order = [...members].sort((p, q) => along(p.pos, task.area, task.facing) - along(q.pos, task.area, task.facing) || p.id - q.id);
  const of = (k: Kind): Member[] => order.filter((m) => kindOf(m) === k);
  const give = (ms: readonly Member[], role: UnitRole, purpose: UnitPurpose, lanes = ms.length): void => ms.forEach((m, i) => seats.set(m.id, { role, purpose, lane: lanes === ms.length ? i : Math.floor(((i + 0.5) * lanes) / ms.length), of: Math.max(1, lanes), half: (i % 2) as 0 | 1, kind: kindOf(m) }));
  const squads = of('squad');
  if (task.kind === 'reserve' || task.kind === 'support' || task.kind === 'withdraw') {
    const purpose: UnitPurpose = task.kind === 'support' ? 'fireSupport' : task.kind === 'withdraw' ? 'withdraw' : 'standBy';
    give(squads, task.kind === 'withdraw' ? 'line' : 'reserve', task.kind === 'support' ? 'standBy' : purpose);
    give(of('engineer'), 'reserve', task.kind === 'withdraw' ? 'withdraw' : 'standBy');
    give(of('mg'), 'support', task.kind === 'withdraw' ? 'withdraw' : 'denyFoot');
    give(of('at'), 'support', task.kind === 'withdraw' ? 'withdraw' : 'denyArmour');
    give(of('indirect'), 'support', task.kind === 'withdraw' ? 'withdraw' : 'fireSupport');
    give(of('tank'), 'reserve', task.kind === 'withdraw' ? 'withdraw' : 'standBy');
    give(of('tail'), 'reserve', task.kind === 'withdraw' ? 'withdraw' : 'standBy');
    return seats;
  }
  if (GOING.has(task.kind)) {
    // (attack: every third squad, from the second, stays with the base of fire)
    const base = task.kind === 'attack' ? squads.filter((_, i) => i % 3 === 1) : [];
    const go = squads.filter((m) => !base.includes(m));
    give(go, 'assault', 'take');
    give(of('tank'), 'assault', 'take');
    give(base, 'base', 'fireSupport');
    give(of('mg'), 'base', 'denyFoot');
    give(of('at'), 'base', 'denyArmour');
    give(of('indirect'), 'support', 'fireSupport');
    give(of('engineer'), task.kind === 'breakout' ? 'assault' : 'work', task.kind === 'breakout' ? 'take' : 'build');
    give(of('tail'), 'reserve', 'standBy');
    return seats;
  }
  // hold, block, screen, garrison
  const st = stretchOf(task.area, task.facing);
  const len = Math.max(dist(st.a, st.b), 1);
  const reserve = task.kind !== 'screen' && squads.length >= GROUP_EXEC.reserveFrom ? [squads[Math.floor(squads.length / 2)]] : [];
  const rest = squads.filter((m) => !reserve.includes(m));
  const nLine = task.kind === 'hold' || task.kind === 'garrison' ? Math.min(rest.length, Math.max(1, Math.ceil(len / GROUP_EXEC.lineSeatM))) : rest.length;
  // (the depth is taken evenly out of the row, so the line keeps its whole width)
  const deep = new Set<Member>();
  for (let i = 0; i < rest.length - nLine; i++) deep.add(rest[Math.floor(((i + 0.5) * rest.length) / (rest.length - nLine))]);
  give(rest.filter((m) => !deep.has(m)), 'line', 'hold');
  give([...deep], 'depth', 'hold');
  give(reserve, 'reserve', 'standBy');
  give(of('mg'), task.kind === 'screen' ? 'depth' : 'support', 'denyFoot');
  give(of('at'), task.kind === 'screen' ? 'depth' : 'support', 'denyArmour');
  give(of('indirect'), 'support', 'fireSupport');
  give(of('engineer'), 'work', 'build');
  give(of('tank'), 'reserve', 'standBy');
  give(of('tail'), 'reserve', 'standBy');
  return seats;
}

// ---------------------------------------------------------------- areas by phase

/** The area of a seat in a holding layout over `area` (also what an attack reorganises into on its objective). */
function holdArea(seat: Seat, area: Area, facing: number): Area {
  const d = area.depthM;
  if (seat.role === 'line' || seat.role === 'assault') return laneArea(area, facing, seat.lane, seat.of, 0, d);
  if (seat.role === 'depth') return laneArea(area, facing, seat.lane, seat.of, GROUP_EXEC.depthBackM, d);
  if (seat.role === 'work') return { ...stretchOf(area, facing), depthM: depthOf(d) };
  if (seat.kind === 'indirect') return back(laneArea(area, facing, seat.lane, seat.of, 0, d, 3), facing, GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM);
  // (support weapons: three lanes wide, so their fields of fire overlap and each may choose its ground)
  if (seat.role === 'support' || seat.role === 'base') return laneArea(area, facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM, 3);
  return back(place(mid(area), GROUP_EXEC.areaMaxM), facing, GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM);
}

function areaFor(seat: Seat, task: GroupTask, x: GroupExec, reach: number): { area: Area; role: UnitRole; purpose: UnitPurpose } {
  const same = { role: seat.role, purpose: seat.purpose };
  if (x.phase === 'march') return { area: place(x.legs[x.leg], GROUP_EXEC.legR), role: 'reserve', purpose: 'standBy' };
  if (x.phase === 'gather') return { area: x.assembly!, role: seat.role, purpose: 'standBy' };
  if (x.phase === 'assault') {
    if (seat.role === 'assault') return { area: laneArea(task.area, task.facing, seat.lane, seat.of, 0, task.area.depthM), ...same };
    if (seat.role === 'base') return { area: laneArea(x.base!, task.facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM, 3), ...same };
    // (an indirect weapon stays where it gathered when it reaches the objective from there, else it goes with the base)
    if (seat.kind === 'indirect') return { area: x.assembly && dist(mid(x.assembly), mid(task.area)) <= reach ? x.assembly : back(x.base!, task.facing, GROUP_EXEC.backStepM, GROUP_EXEC.areaMaxM), ...same };
    if (seat.role === 'work') return { area: x.base!, ...same };
    return { area: x.assembly ?? back(x.base!, task.facing, GROUP_EXEC.rearBackM), ...same };
  }
  if (x.phase === 'boundA' || x.phase === 'boundB') {
    const moves = x.phase === 'boundB' || seat.half === 0 || seat.role !== 'line';
    // (the half that covers stays where it stood, as a line; the half that has gone holds the new ground)
    if (!moves) return { area: x.from!, role: 'line', purpose: 'hold' };
    return { area: holdArea(seat, task.area, task.facing), role: seat.role, purpose: x.phase === 'boundB' && seat.half === 0 && seat.role === 'line' ? 'hold' : 'withdraw' };
  }
  // stand, over: the holding layout (an attack that is over holds what it took; a withdrawal that is over holds where it went)
  if (task.kind === 'reserve' || task.kind === 'support') return { area: { ...task.area, depthM: Math.max(task.area.depthM, GROUP_EXEC.areaMinM) }, ...same };
  const over = x.phase === 'over';
  const role: UnitRole = over && seat.role === 'assault' ? (seat.kind === 'tank' ? 'reserve' : 'line') : over && seat.role === 'base' ? 'support' : seat.role;
  const purpose: UnitPurpose = over ? (seat.kind === 'mg' ? 'denyFoot' : seat.kind === 'at' ? 'denyArmour' : seat.kind === 'indirect' ? 'fireSupport' : role === 'reserve' ? 'standBy' : role === 'work' ? 'build' : 'hold') : seat.purpose;
  return { area: holdArea({ ...seat, role }, task.area, task.facing), role, purpose };
}

// ---------------------------------------------------------------- the executor

function setState(g: BattleGroup, state: GroupState, reason: string, now: number): void {
  if (g.state === state && g.reason === reason) return;
  g.state = state;
  g.reason = reason;
  g.stateAt = now;
}

/** Are the fit members of `ids` in (all, less the stragglers)? None fit: no. */
function bodyIn(view: ExecView, ids: readonly number[], where: (m: Member) => boolean): boolean {
  const fit = ids.map((id) => view.member(id)).filter((m): m is Member => !!m && m.fit);
  if (fit.length === 0) return false;
  return fit.filter(where).length >= fit.length - Math.floor(fit.length / GROUP_EXEC.stragglerIn);
}

/** Write the members' tasks for the phase the group is in. Only what differs is touched (and counts as a change). */
function issue(view: ExecView, store: ExecStore, g: BattleGroup, x: GroupExec): void {
  const task = g.task!;
  const reach = Math.max(0, ...[...x.seats].filter(([, s]) => s.kind === 'indirect').map(([id]) => view.member(id)?.rangeM ?? 0));
  for (const [id, seat] of x.seats) {
    const want = areaFor(seat, task, x, reach);
    const old = store.tasks.get(id);
    if (old && old.groupId === g.id && old.role === want.role && old.purpose === want.purpose && old.facing === task.facing && sameArea(old.area, want.area)) continue;
    store.tasks.set(id, { groupId: g.id, role: want.role, purpose: want.purpose, area: want.area, facing: task.facing, revision: ++x.rev });
  }
}

/** Where the task begins: the assembly of an attack, else the task's own ground. */
function beginsAt(x: GroupExec, task: GroupTask): V2 {
  return x.assembly ? mid(x.assembly) : mid(task.area);
}

/** The places of a march from `from` to `to`: every legM, and at a river the staging point and the far side. */
function legsOf(view: ExecView, from: V2, to: V2): V2[] {
  const pts: V2[] = [];
  const c = view.crossing(from, to);
  const way = c ? [from, c.near, c.far, to] : [from, to];
  for (let i = 1; i < way.length; i++) {
    const d = dist(way[i - 1], way[i]);
    const n = Math.max(1, Math.ceil(d / GROUP_EXEC.legM));
    for (let k = 1; k <= n; k++) pts.push({ x: way[i - 1].x + ((way[i].x - way[i - 1].x) * k) / n, z: way[i - 1].z + ((way[i].z - way[i - 1].z) * k) / n });
  }
  return pts;
}

/** A new task (or a new revision of it): the plan of the group for it. Seats are kept through a revision of the same kind of task. */
function plan(view: ExecView, g: BattleGroup, old: GroupExec | undefined, members: readonly Member[]): GroupExec {
  const task = g.task!;
  const keep = !!old && old.taskId === task.id && [...old.seats.keys()].some((id) => members.some((m) => m.id === id));
  const x: GroupExec = { taskId: task.id, revision: task.revision, phase: 'stand', seats: keep ? old!.seats : deal(task, members), legs: [], leg: 0, assembly: null, base: null, assault0: 0, from: null, rev: old?.rev ?? 0 };
  x.assault0 = [...x.seats.values()].filter((s) => s.role === 'assault').length;
  const centre = centreOf(members) ?? g.centre;
  if (task.kind === 'attack') {
    const obj = mid(task.area);
    const start = task.axis?.[0] ?? { x: obj.x - Math.cos(task.facing) * GROUP_EXEC.assemblyM, z: obj.z - Math.sin(task.facing) * GROUP_EXEC.assemblyM };
    // (gather out of the enemy's fire: back along the way it came until nothing known stands within reach)
    const dir = Math.atan2(obj.z - start.z, obj.x - start.x);
    let asm = place(start, GROUP_EXEC.areaMaxM);
    for (let k = 0; k < GROUP_EXEC.backSteps && view.enemyOn(g.owner, asm, GROUP_EXEC.enemyClearM) > 0; k++) asm = back(asm, dir, GROUP_EXEC.backStepM, GROUP_EXEC.areaMaxM);
    x.assembly = asm;
    // (the base of fire: its shortest direct weapon reaches the objective from there, and it is not behind the assembly)
    const ranges = members.filter((m) => { const s = x.seats.get(m.id); return s?.role === 'base' && m.rangeM > 0; }).map((m) => m.rangeM);
    const off = Math.min(ranges.length > 0 ? Math.min(...ranges) * GROUP_EXEC.baseRangeShare : GROUP_EXEC.enemyClearM, Math.max(0, dist(mid(asm), obj) - task.area.depthM));
    x.base = back({ ...stretchOf(task.area, task.facing), depthM: GROUP_EXEC.areaMaxM }, dir, off, GROUP_EXEC.areaMaxM);
  }
  if (task.kind === 'withdraw') x.from = place(centre, GROUP_EXEC.areaMaxM);
  // (a group already inside its ground does not march; a withdrawal goes by bounds, never as a column)
  const to = beginsAt(x, task);
  const far = dist(centre, to) > GROUP_EXEC.marchM && !inArea(centre, task.area);
  if (far && task.kind !== 'withdraw' && task.kind !== 'breakout') {
    x.phase = 'march';
    x.legs = legsOf(view, centre, to);
  } else x.phase = first(task);
  return x;
}

const first = (task: GroupTask): Phase => (task.kind === 'attack' ? 'gather' : task.kind === 'exploit' || task.kind === 'breakout' ? 'assault' : task.kind === 'withdraw' ? 'boundA' : 'stand');

function centreOf(members: readonly Member[]): V2 | null {
  const fit = members.filter((m) => m.fit);
  if (fit.length === 0) return null;
  return { x: fit.reduce((s, m) => s + m.pos.x, 0) / fit.length, z: fit.reduce((s, m) => s + m.pos.z, 0) / fit.length };
}

/** A real loss or an arrival: seats of the gone are vacated (the local reserve takes a lost forward seat), a new member takes a vacant seat or one of its kind. True: a seat changed. */
function muster(task: GroupTask, x: GroupExec, members: readonly Member[], store: ExecStore): boolean {
  let changed = false;
  const here = new Set(members.map((m) => m.id));
  const vacant: Seat[] = [];
  for (const [id, s] of [...x.seats]) {
    if (here.has(id)) continue;
    x.seats.delete(id);
    store.tasks.delete(id);
    vacant.push(s);
    changed = true;
  }
  const forward = (s: Seat): boolean => s.role === 'line' || s.role === 'assault';
  for (const v of vacant.filter(forward)) {
    const r = [...x.seats].find(([, s]) => s.role === 'reserve' && s.kind === v.kind);
    if (r) x.seats.set(r[0], { ...v });
    else continue;
    vacant.splice(vacant.indexOf(v), 1);
  }
  for (const m of members) {
    if (x.seats.has(m.id)) continue;
    const k = kindOf(m);
    const i = vacant.findIndex((s) => s.kind === k);
    if (i >= 0) x.seats.set(m.id, vacant.splice(i, 1)[0]);
    else {
      // (no vacant seat of its kind: what the deal gives its kind, in a lane of its own beside the others)
      const fresh = deal(task, [m]).get(m.id)!;
      const peers = [...x.seats.values()].filter((s) => s.role === fresh.role && s.kind === k);
      x.seats.set(m.id, { ...fresh, lane: peers.length, of: Math.max(peers[0]?.of ?? 1, peers.length + 1), half: (peers.length % 2) as 0 | 1 });
    }
    changed = true;
  }
  return changed;
}

/**
 * One look of the group at its task. Safe to call at any rate: it changes a UnitTask, the phase or the state only on
 * an event (see the head of the file).
 */
export function execGroup(view: ExecView, store: ExecStore, g: BattleGroup): void {
  const members = g.members.map((id) => view.member(id)).filter((m): m is Member => !!m);
  const task = g.task;
  if (!task || members.length === 0) {
    for (const id of store.groups.get(g.id)?.seats.keys() ?? []) store.tasks.delete(id);
    store.groups.delete(g.id);
    return;
  }
  let x = store.groups.get(g.id);
  let fresh = false;
  if (!x || x.taskId !== task.id || x.revision !== task.revision) {
    const was = x;
    x = plan(view, g, x, members);
    if (was && was.seats !== x.seats) for (const id of was.seats.keys()) if (!x.seats.has(id)) store.tasks.delete(id);
    store.groups.set(g.id, x);
    fresh = true;
  }
  const mustered = muster(task, x, members, store);
  const ids = [...x.seats.keys()];
  const before = x.phase;
  const c = centreOf(members);
  if (c) g.centre = c;

  // ---- phases: each step waits for its event
  if (x.phase === 'march') {
    while (x.leg < x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.leg]) <= GROUP_EXEC.legR)) { x.leg++; fresh = true; }
    if (x.leg >= x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.legs.length - 1]) <= GROUP_EXEC.legR + GROUP_EXEC.areaMaxM)) x.phase = first(task);
  }
  const assaultIds = ids.filter((id) => x!.seats.get(id)!.role === 'assault');
  const gathered = x.phase === 'gather' && bodyIn(view, ids, (m) => inArea(m.pos, x!.assembly!));
  if (x.phase === 'gather') {
    // start: on `go`; at the hour; when ready, if no hour is set and it is the first echelon
    const hour = task.startAt !== undefined && view.time >= task.startAt;
    if (task.go || hour || (gathered && task.startAt === undefined && (task.echelon ?? 0) === 0 && task.go === undefined)) x.phase = 'assault';
  }
  const lost = x.assault0 > 0 && assaultIds.length * 2 < x.assault0;
  if (x.phase === 'assault' && !lost) {
    const on = bodyIn(view, assaultIds.length > 0 ? assaultIds : ids, (m) => inArea(m.pos, task.area));
    if (on && view.enemyOn(g.owner, task.area, 0) <= 0) x.phase = 'over';
  }
  if (x.phase === 'boundA' && bodyIn(view, ids.filter((id) => { const s = x!.seats.get(id)!; return s.half === 0 || s.role !== 'line'; }), (m) => inArea(m.pos, store.tasks.get(m.id)?.area ?? task.area))) x.phase = 'boundB';
  else if (x.phase === 'boundB' && bodyIn(view, ids, (m) => inArea(m.pos, store.tasks.get(m.id)?.area ?? task.area))) x.phase = 'over';

  if (fresh || mustered || x.phase !== before) issue(view, store, g, x);

  // ---- the state that goes up, with its reason
  const now = view.time;
  const fit = members.filter((m) => m.fit);
  const stuck = (list: readonly number[]): boolean => { const ms = list.map((id) => view.member(id)).filter((m): m is Member => !!m); return ms.length > 0 && ms.filter((m) => !m.fit || m.stuck).length * 2 >= ms.length; };
  if (view.cut(g)) setState(g, 'cut', 'reason.group.cut', now);
  else if (fit.length === 0) setState(g, 'spent', 'reason.group.broken', now);
  else if (x.phase === 'march') setState(g, 'moving', 'reason.group.march', now);
  else if (x.phase === 'gather') setState(g, gathered ? 'ready' : 'gathering', gathered ? ((task.echelon ?? 0) > 0 ? 'reason.group.waitsEchelon' : 'reason.group.waitsHour') : 'reason.group.gathers', now);
  else if (x.phase === 'assault') {
    if (lost) setState(g, 'spent', 'reason.group.losses', now);
    else if (stuck(assaultIds.length > 0 ? assaultIds : ids)) setState(g, 'blocked', 'reason.group.pinned', now);
    else setState(g, 'engaged', 'reason.group.assault', now);
  } else if (x.phase === 'boundA' || x.phase === 'boundB') setState(g, 'moving', 'reason.group.bounds', now);
  else if (x.phase === 'over') setState(g, 'done', task.kind === 'withdraw' ? 'reason.group.withdrawn' : 'reason.group.taken', now);
  else if (view.enemyOn(g.owner, task.area, GROUP_EXEC.enemyClearM) > 0) setState(g, stuck(ids) ? 'blocked' : 'engaged', stuck(ids) ? 'reason.group.pinned' : 'reason.group.contact', now);
  else if (bodyIn(view, ids, (m) => inArea(m.pos, store.tasks.get(m.id)?.area ?? task.area))) setState(g, 'ready', 'reason.group.inPlace', now);
  else setState(g, 'moving', 'reason.group.takesPlace', now);
}

// ---------------------------------------------------------------- the real world

const stores = new WeakMap<World, ExecStore>();
const storeOf = (world: World): ExecStore => stores.get(world) ?? stores.set(world, createExecStore()).get(world)!;
/** Set by whoever knows supply (stage D): is this group cut off? */
export const EXEC_HOOKS: { cut: ((world: World, g: BattleGroup) => boolean) | null } = { cut: null };

export function worldView(world: World): ExecView {
  return {
    time: world.time,
    member(id) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0) return null;
      return { id, pos: u.pos, cls: u.def.id, rangeM: u.primary?.range ?? 0, fit: !u.routing, stuck: u.moraleState === 'pinned' };
    },
    enemyOn(owner, area, marginM) {
      return enemyNear(world, owner, mid(area), lengthOf(area) / 2 + area.depthM + marginM);
    },
    crossing(from, to) {
      const c = firstCrossing(world, from, to);
      if (!c) return null;
      // (the far side: as far beyond the crossing as the staging point lies before it)
      return { near: c.staging, far: { x: 2 * c.crossing.pos.x - c.staging.x, z: 2 * c.crossing.pos.z - c.staging.z } };
    },
    cut: (g) => EXEC_HOOKS.cut?.(world, g) ?? false,
  };
}

/** Every group of the world looks at its task (the caller sets the rate; nothing here depends on it). No-op while COMMAND6_AB is off. */
export function stepGroups(world: World, groups: readonly BattleGroup[]): void {
  if (!COMMAND6_AB.on) return;
  const store = storeOf(world);
  const view = worldView(world);
  const live = new Set(groups.map((g) => g.id));
  for (const id of [...store.groups.keys()]) if (!live.has(id)) { for (const u of store.groups.get(id)!.seats.keys()) store.tasks.delete(u); store.groups.delete(id); }
  for (const g of groups) execGroup(view, store, g);
  // (a group on the march crosses a river as one party: men, towed pieces, vehicles — crossingArbiter.GROUP_PARTY)
  GROUP_PARTY.of = (u: Unit) => (COMMAND6_AB.on ? storeOf(world).tasks.get(u.id)?.groupId ?? null : null);
}

/** What its group asks of a unit now; null: no group task (or the structure is off). */
export function unitTaskOf(world: World, unitId: number): UnitTask | null {
  return COMMAND6_AB.on ? stores.get(world)?.tasks.get(unitId) ?? null : null;
}

/** The phase a group is in, for the panel, the trace and tests. */
export function groupPhase(store: ExecStore, groupId: number): string | null {
  return store.groups.get(groupId)?.phase ?? null;
}
