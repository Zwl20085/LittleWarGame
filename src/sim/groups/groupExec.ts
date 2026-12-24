import { GROUP_PARTY } from '../crossingArbiter';
import { firstCrossing } from '../terrainai';
import { rearCall } from './rearAnswer';
import { unitValue } from '../strength';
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
 *
 * WHAT IS KEPT, AND WHERE (all of it plain data, so a saved game goes on where it stopped): a member's task at
 * `Unit.order6`; the group's plan (seats, phase, march, assembly, base of fire) at `BattleGroup.exec`. Nothing lives
 * in a module.
 *
 * SPENT or BLOCKED in an assault: the group goes over by itself to holding the ground it has (the same seats, laid
 * out round where it stands) and keeps that state; the force plan gives the next task.
 *
 * SECOND ECHELON (task.echelon > 0 of an operation): it gathers one assembly's depth behind the echelon before it per
 * step of `echelon`, so the two never share an assembly; let go, it goes up the axis as a body in legs (purpose
 * `move`: one column, on the axis) through the ground the first holds in lanes, and opens into its own lanes only at
 * its base of fire beyond. The two groups do not mix: one stands in lanes across the axis, the other passes along it.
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
/** `contact`: it has a target or is under fire now (optional: unknown counts as none). */
export interface Member { id: number; pos: V2; cls: string; rangeM: number; fit: boolean; stuck: boolean; contact?: boolean; /** Its worth in the scale of `enemyOn` (optional: 1). */ value?: number }

export interface ExecView {
  readonly time: number;
  /** Null: dead or gone. */
  member(id: number): Member | null;
  /** The task a unit holds (Unit.order6), and the one writer of it. */
  order(id: number): UnitTask | undefined;
  setOrder(id: number, task: UnitTask | undefined): void;
  /** Known enemy value on the area and within `marginM` of it. */
  enemyOn(owner: number, area: Area, marginM: number): number;
  /** The first river crossing on the way: where to stage before it and where the way lands beyond it. */
  crossing(from: V2, to: V2): { near: V2; far: V2 } | null;
  /** Is the group cut off from its supply? */
  cut(g: BattleGroup): boolean;
  /** The nearest known enemy to `from` on the area or within `marginM` of it (optional: none known). */
  enemyNearest?(owner: number, from: V2, area: Area, marginM: number): V2 | null;
  /** Known enemy value inside the area and behind the line's own stretch (optional: none). */
  enemyBehind?(owner: number, area: Area, facing: number): number;
  /** Towns and works of its own inside the area, to be manned (optional: none). */
  sites?(owner: number, area: Area): { pos: V2; r: number }[];
  /** A place inside the area that is not its own yet, to be stood on until it is: a command post, a town (optional: none). */
  prize?(owner: number, area: Area): { pos: V2; r: number } | null;
  /** A known enemy inside the area that is behind the group's line, to be hunted (optional: none). */
  intruder?(owner: number, area: Area, facing: number): V2 | null;
  /** A known enemy in nobody's area that this group is to answer (rearAnswer.ts; optional: none). */
  rear?(owner: number, groupId: number): V2 | null;
}

type Phase = 'march' | 'gather' | 'approach' | 'assault' | 'return' | 'held' | 'stand' | 'boundA' | 'boundB' | 'over';
type Kind = 'squad' | 'engineer' | 'mg' | 'at' | 'indirect' | 'tank' | 'tail';

interface Seat { role: UnitRole; purpose: UnitPurpose; lane: number; of: number; half: 0 | 1; kind: Kind }

/** The group's plan for its task: plain data at `BattleGroup.exec`. */
export interface GroupExec {
  taskId: number;
  revision: number;
  /** The task's kind when the seats were dealt: a task that changes its kind (a reserve sent to counter-attack) is dealt anew. */
  kind?: GroupTask['kind'];
  phase: Phase;
  /** By member id. */
  seats: Record<number, Seat>;
  /** The march: places on the way and the one the body is bound for. */
  legs: V2[];
  leg: number;
  /** Where the group gathers for an attack, and where its base of fire stands. */
  assembly: Area | null;
  base: Area | null;
  /** Assault seats dealt (what "half of them lost" is measured against). */
  assault0: number;
  /** Where each half stood when a withdrawal began; the ground a spent or blocked assault holds. */
  from: Area | null;
  /** Where a raid set out from, and goes back to. */
  home?: V2 | null;
  /** DETACHMENTS of a group that holds or stands by: the towns and works inside its area that its depth mans (fixed at the plan), and what its reserve hunts now. */
  posts?: { pos: V2; r: number }[];
  /** THE PRIZE of ground that has been taken: two squads stand on it until it is the side's. */
  prize?: { pos: V2; r: number } | null;
  /**
   * ENEMY MET BEFORE THE OBJECTIVE: the ground across the axis where the nearest known enemy on the way stands. While it
   * is set, the lanes of the assault and the base of fire are laid on it, not on the objective; when it is clear the
   * next one is taken, or the objective itself (null).
   */
  ground?: Area | null;
  /** The way the assault goes (radians), and the point it measures "nearer" from. */
  dir?: number;
  start?: V2;
  /** HEADWAY: how far the assault was from its ground when it was last pinned, how many it was then, and whether it is pinned now. */
  stuckD?: number | null;
  stuckN?: number;
  wasStuck?: boolean;
  /**
   * WITH THE BODY (by member id): a member counts for gathering, march legs, headway and the assault's strength from
   * when it has reached the group, not from when it was enrolled. A recruit still on its way from the capital has its
   * seat and its task, and nobody waits for it.
   */
  with?: Record<number, true>;
  /** How far each member was from its own ground at the last look (m): one that is outside and no nearer than then is not waited for at this look. */
  gap?: Record<number, number>;
  /** Seats dealt, and line seats dealt: a holding group that has lost half of them says so. */
  seats0?: number;
  line0?: number;
  /** It goes back, or has gone back, to the task's `fallback` of itself. */
  back?: boolean;
  /** The base of fire has been laid for the assault (behind the lanes); the assault's own reserve has gone in. */
  baseLaid?: boolean;
  committed?: boolean;
  /** LANE CLEAR: an assault seat whose own lane holds no enemy any more goes for the nearest enemy still on the objective (by member id); the other seats keep theirs. */
  aims?: Record<number, V2>;
  hunt?: V2 | null;
  /** Why the assault went over to holding ('reason.group.losses' / 'reason.group.pinned'). */
  why: string;
  /** Seats whose member is gone and that nobody has taken yet (an arrival takes one of its kind). */
  vacant: Seat[];
  /** Counts up with every change of any member's task. */
  rev: number;
}

const seatsOf = (x: GroupExec): [number, Seat][] => Object.keys(x.seats).map((k) => [Number(k), x.seats[Number(k)]]);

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
  const n = Math.max(1, of);
  const c = (lane + 0.5) / n;
  if (lengthOf(area) < 1) {
    // A place is held all round with the weight toward `facing`: the lanes lie on a ring, closer together in front
    // (the angle off `facing` grows with the square of the lane's place in the row). `backM` is toward the middle.
    if (spread > 1 || n === 1) return { a: { ...area.a }, b: { ...area.a }, depthM: depthOf(area.depthM) };
    const t = (c - 0.5) * 2;
    const ang = facing + Math.sign(t) * t * t * Math.PI;
    const r = Math.max(0, area.depthM * 0.6 - backM);
    const p = { x: area.a.x + Math.cos(ang) * r, z: area.a.z + Math.sin(ang) * r };
    return { a: p, b: { ...p }, depthM: depthOf(Math.min(depthM, area.depthM * 0.5)) };
  }
  const s = stretchOf(area, facing);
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

const GOING = new Set<GroupTask['kind']>(['attack', 'exploit', 'breakout', 'raid']);
/** Kinds that answer for all of their area with detachments. */
const ANSWERS = new Set<GroupTask['kind']>(['hold', 'garrison', 'block', 'reserve']);

/**
 * Seats for the members, in the order they stand along the task's stretch (id breaks ties): the deal for a task.
 * hold / garrison: a line of squads (one per lineSeatM), the rest in depth, one local reserve; block: no depth;
 * screen: every squad on the line. Machine guns and anti-tank guns on the line with overlapping stretches,
 * indirect weapons behind, engineers at work on the line, tanks the reserve.
 * attack / exploit / breakout: squads and tanks assault; machine guns, anti-tank guns and (attack only) one squad
 * in three are the base of fire; indirect weapons support from where they reach.
 */
function deal(task: GroupTask, members: readonly Member[]): Record<number, Seat> {
  const seats: Record<number, Seat> = {};
  const order = [...members].sort((p, q) => along(p.pos, task.area, task.facing) - along(q.pos, task.area, task.facing) || p.id - q.id);
  const of = (k: Kind): Member[] => order.filter((m) => kindOf(m) === k);
  const give = (ms: readonly Member[], role: UnitRole, purpose: UnitPurpose, lanes = ms.length): void => ms.forEach((m, i) => { seats[m.id] = { role, purpose, lane: lanes === ms.length ? i : Math.floor(((i + 0.5) * lanes) / ms.length), of: Math.max(1, lanes), half: (i % 2) as 0 | 1, kind: kindOf(m) }; });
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
  if (task.kind === 'pin') {
    // by fire only: everyone that shoots directly in one row in reach of the enemy opposite; nobody assaults
    give([...squads, ...of('tank')], 'base', 'fireSupport');
    give(of('mg'), 'base', 'denyFoot');
    give(of('at'), 'base', 'denyArmour');
    give(of('indirect'), 'support', 'fireSupport');
    give([...of('engineer'), ...of('tail')], 'reserve', 'standBy');
    return seats;
  }
  if (GOING.has(task.kind)) {
    // ALL squads go in lanes (fire and movement happens inside a lane, team by team: the unit layer's business). The base
    // of fire is weapons only. One squad of an attack stays out as the assault's own reserve: it takes the lane that is
    // stuck, or the ground that was won.
    const own = task.kind === 'attack' && squads.length >= GROUP_EXEC.reserveFrom ? [squads[Math.floor(squads.length / 2)]] : [];
    give(squads.filter((m) => !own.includes(m)), 'assault', 'take');
    give(own, 'reserve', 'standBy');
    // (tanks watch over an infantry attack; a group without squads, or one that exploits or breaks out, sends them in)
    if (task.kind === 'attack' && squads.length > 0) give(of('tank'), 'base', 'fireSupport');
    else give(of('tank'), 'assault', 'take');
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
  if (seat.role === 'depth') return laneArea(area, facing, seat.lane, seat.of, lengthOf(area) < 1 ? area.depthM * 0.4 : GROUP_EXEC.depthBackM, d);
  if (seat.role === 'work') return { ...stretchOf(area, facing), depthM: depthOf(d) };
  // (a place: the indirect weapons, the reserve and the tail stand in its middle)
  if (lengthOf(area) < 1 && (seat.kind === 'indirect' || seat.role === 'reserve')) return place(area.a, Math.min(area.depthM, GROUP_EXEC.areaMaxM));
  if (seat.kind === 'indirect') return back(laneArea(area, facing, seat.lane, seat.of, 0, d, 3), facing, GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM);
  // (support weapons: three lanes wide, so their fields of fire overlap and each may choose its ground)
  if (seat.role === 'support' || seat.role === 'base') return laneArea(area, facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM, 3);
  return back(place(mid(area), GROUP_EXEC.areaMaxM), facing, GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM);
}

/** What the assault goes for now: the enemy met on the way, else the objective. */
const targetOf = (x: GroupExec, task: GroupTask): Area => x.ground ?? task.area;

/** The ground across the axis where the nearest known enemy on the way to the objective stands; null: none short of the objective. */
function groundFor(view: ExecView, g: BattleGroup, task: GroupTask, x: GroupExec): Area | null {
  if (!view.enemyNearest || x.start === undefined || x.dir === undefined) return null;
  const obj = mid(task.area);
  const s = stretchOf(task.area, task.facing);
  const len = dist(s.a, s.b);
  const p = view.enemyNearest(g.owner, x.start, { a: x.start, b: obj, depthM: Math.max(len / 2, GROUP_EXEC.areaMaxM) }, 0);
  if (!p || offStretch(p, task.area) <= task.area.depthM) return null;
  const cx = Math.cos(x.dir);
  const cz = Math.sin(x.dir);
  const d = (p.x - x.start.x) * cx + (p.z - x.start.z) * cz;
  const c = { x: x.start.x + cx * d, z: x.start.z + cz * d };
  // (the same way round as the objective's stretch, so every seat keeps its lane)
  const sign = (s.b.x - s.a.x) * -cz + (s.b.z - s.a.z) * cx >= 0 ? 1 : -1;
  const hx = (-cz * sign * len) / 2;
  const hz = (cx * sign * len) / 2;
  return { a: { x: c.x - hx, z: c.z - hz }, b: { x: c.x + hx, z: c.z + hz }, depthM: task.area.depthM };
}

/**
 * The base of fire (weapons only): a shallow strip whose rear edge is within the share of its shortest range of the
 * ground the assault goes for, and never ahead of the lanes: with `lanes` (the assault's centre) it lies at least a
 * seat's depth behind them. It follows by events: the ground changes, or the lanes have passed its reach.
 */
function layBase(view: ExecView, task: GroupTask, x: GroupExec, lanes?: V2 | null): void {
  const t = targetOf(x, task);
  const room = x.start ? Math.max(0, dist(x.start, mid(t)) - t.depthM) : Infinity;
  const r = baseReach(view, x);
  let off = Math.min(r > 0 ? Math.max(0, r * GROUP_EXEC.baseRangeShare - GROUP_EXEC.areaMinM) : GROUP_EXEC.enemyClearM, room);
  // (a group that only pins stays out of the enemy's ground)
  if (task.kind === 'pin') off = Math.max(off, t.depthM);
  const dir = x.dir ?? task.facing;
  if (lanes) {
    const m = mid(t);
    const ahead = (m.x - lanes.x) * Math.cos(dir) + (m.z - lanes.z) * Math.sin(dir); // from the lanes to the ground, along the way
    off = Math.max(off, ahead + GROUP_EXEC.areaMinM);
  }
  x.base = back({ ...stretchOf(t, task.facing), depthM: GROUP_EXEC.areaMinM }, dir, off, GROUP_EXEC.areaMinM);
}

/** The shortest direct range in the base of fire (0: nobody in it). */
function baseReach(view: ExecView, x: GroupExec): number {
  const ranges = seatsOf(x).filter(([, s]) => s.role === 'base').map(([id]) => view.member(id)?.rangeM ?? 0).filter((r) => r > 0);
  return ranges.length > 0 ? Math.min(...ranges) : 0;
}

function areaFor(seat: Seat, task: GroupTask, x: GroupExec, reach: number, aim?: V2): { area: Area; role: UnitRole; purpose: UnitPurpose } {
  const same = { role: seat.role, purpose: seat.purpose };
  if (x.phase === 'march' || x.phase === 'approach' || x.phase === 'return') return { area: place(x.legs[x.leg], GROUP_EXEC.legR), role: seat.role, purpose: 'move' };
  if (x.phase === 'gather') return { area: x.assembly!, role: seat.role, purpose: 'standBy' };
  if (x.phase === 'assault') {
    if (seat.role === 'assault') return { area: aim ? place(aim, GROUP_EXEC.areaMinM) : laneArea(targetOf(x, task), task.facing, seat.lane, seat.of, 0, task.area.depthM), ...same };
    if (seat.role === 'base') return { area: laneArea(x.base!, task.facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMinM, 3), ...same };
    // (an indirect weapon stays where it gathered when it reaches the objective from there, else it goes with the base)
    if (seat.kind === 'indirect') return { area: x.assembly && dist(mid(x.assembly), mid(task.area)) <= reach ? x.assembly : back(x.base!, task.facing, GROUP_EXEC.backStepM, GROUP_EXEC.areaMaxM), ...same };
    if (seat.role === 'work' || (seat.role === 'reserve' && seat.kind === 'squad')) return { area: x.base!, ...same };
    return { area: x.assembly ?? back(x.base!, task.facing, GROUP_EXEC.rearBackM), ...same };
  }
  if (x.phase === 'boundA' || x.phase === 'boundB') {
    const moves = x.phase === 'boundB' || seat.half === 0 || seat.role !== 'line';
    // (the half that covers stays where it stood, as a line; the half that has gone holds the new ground)
    if (!moves) return { area: x.from!, role: 'line', purpose: 'hold' };
    return { area: holdArea(seat, x.back && task.fallback ? task.fallback : task.area, task.facing), role: seat.role, purpose: x.phase === 'boundB' && seat.half === 0 && seat.role === 'line' ? 'hold' : 'withdraw' };
  }
  if ((x.phase === 'over' || x.phase === 'stand') && x.prize && seat.kind === 'squad' && (seat.role === 'assault' || seat.role === 'line') && seat.lane < 2) return { area: place(x.prize.pos, x.prize.r), role: 'line', purpose: 'take' };
  // stand, over, held: the holding layout (an attack that is over holds what it took, one that is spent or blocked the ground it has; a withdrawal that is over holds where it went)
  if (task.kind === 'pin' && x.base) {
    if (seat.role === 'base') return { area: laneArea(x.base, task.facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM), ...same };
    return { area: back(x.base, task.facing, seat.kind === 'indirect' ? GROUP_EXEC.backStepM : GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM), ...same };
  }
  // (detachments: the reserve hunts what has slipped through; the depth mans the towns and works inside the area)
  if (x.phase === 'stand' && x.hunt && seat.role === 'reserve' && (seat.kind === 'squad' || seat.kind === 'tank')) return { area: place(x.hunt, GROUP_EXEC.areaMinM), role: 'reserve', purpose: 'take' };
  if (x.phase === 'stand' && seat.role === 'depth' && seat.kind === 'squad' && x.posts && x.posts[seat.lane]) return { area: place(x.posts[seat.lane].pos, Math.min(x.posts[seat.lane].r, GROUP_EXEC.areaMaxM)), role: 'depth', purpose: 'hold' };
  // (a group too small to have a depth: its reserve squad stands on the first of them, the command post before a town)
  if (x.phase === 'stand' && seat.role === 'reserve' && seat.kind === 'squad' && task.kind !== 'reserve' && x.posts?.[0] && !seatsOf(x).some(([, s]) => s.role === 'depth' && s.kind === 'squad')) return { area: place(x.posts[0].pos, Math.min(x.posts[0].r, GROUP_EXEC.areaMaxM)), ...same };
  if (task.kind === 'reserve' || task.kind === 'support') return { area: { ...task.area, depthM: Math.max(task.area.depthM, GROUP_EXEC.areaMinM) }, ...same };
  const over = x.phase === 'over' || x.phase === 'held';
  const ground = x.back && task.fallback ? task.fallback : (x.phase === 'held' || task.kind === 'raid') && x.from ? x.from : task.area;
  const role: UnitRole = over && seat.role === 'assault' ? (seat.kind === 'tank' ? 'reserve' : 'line') : over && seat.role === 'base' ? (seat.kind === 'tank' ? 'reserve' : 'support') : over && GOING.has(task.kind) && seat.role === 'reserve' && seat.kind === 'squad' ? 'line' : seat.role;
  const purpose: UnitPurpose = over ? (seat.kind === 'mg' ? 'denyFoot' : seat.kind === 'at' ? 'denyArmour' : seat.kind === 'indirect' ? 'fireSupport' : role === 'reserve' ? 'standBy' : role === 'work' ? 'build' : 'hold') : seat.purpose;
  return { area: holdArea({ ...seat, role }, ground, task.facing), role, purpose };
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
function issue(view: ExecView, g: BattleGroup, x: GroupExec): void {
  const task = g.task!;
  const reach = Math.max(0, ...seatsOf(x).filter(([, s]) => s.kind === 'indirect').map(([id]) => view.member(id)?.rangeM ?? 0));
  for (const [id, seat] of seatsOf(x)) {
    const want = areaFor(seat, task, x, reach, x.aims?.[id]);
    const old = view.order(id);
    // (the width a squad deploys and digs over: its lane of the line it holds)
    const wide = seat.kind === 'squad' && want.purpose === 'hold' && (want.role === 'line' || want.role === 'depth') && lengthOf(want.area) >= 1 ? Math.round(lengthOf(want.area)) : undefined;
    if (old && old.groupId === g.id && old.role === want.role && old.purpose === want.purpose && old.facing === task.facing && old.frontageM === wide && sameArea(old.area, want.area)) continue;
    const order: UnitTask = { groupId: g.id, role: want.role, purpose: want.purpose, area: want.area, facing: task.facing, revision: ++x.rev };
    if (wide !== undefined) order.frontageM = wide;
    view.setOrder(id, order);
  }
}

/** Where the task begins: the assembly of an attack, else the task's own ground. */
function beginsAt(x: GroupExec, task: GroupTask): V2 {
  return x.assembly ? mid(x.assembly) : mid(task.area);
}

/** The places of a march from `from` to `to`: every legM, and at a river the staging point and the far side. */
function legsOf(view: ExecView, from: V2, to: V2, via: readonly V2[] = []): V2[] {
  const pts: V2[] = [];
  const c = via.length === 0 ? view.crossing(from, to) : null;
  const way = c ? [from, c.near, c.far, to] : [from, ...via, to];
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
  const keep = !!old && old.taskId === task.id && (old.kind ?? task.kind) === task.kind && seatsOf(old).some(([id]) => members.some((m) => m.id === id));
  const x: GroupExec = { taskId: task.id, revision: task.revision, kind: task.kind, phase: 'stand', seats: keep ? old!.seats : deal(task, members), legs: [], leg: 0, assembly: null, base: null, assault0: 0, from: null, why: '', vacant: keep ? old!.vacant : [], rev: old?.rev ?? 0 };
  // (the body: those within a march's reach of the middle member; who was with it stays with it)
  const fitM = members.filter((m) => m.fit);
  const pool = fitM.length > 0 ? fitM : members;
  const med = { x: [...pool].sort((p, q) => p.pos.x - q.pos.x)[Math.floor(pool.length / 2)].pos.x, z: [...pool].sort((p, q) => p.pos.z - q.pos.z)[Math.floor(pool.length / 2)].pos.z };
  x.with = {};
  // (a group that had a body keeps it: who is enrolled later joins by reaching it, see execGroup)
  for (const m of members) if (old?.with ? old.with[m.id] : dist(m.pos, med) <= GROUP_EXEC.marchM) x.with[m.id] = true;
  if (Object.keys(x.with).length === 0) for (const m of members) if (dist(m.pos, med) <= GROUP_EXEC.marchM) x.with[m.id] = true;
  x.gap = old?.gap;
  const body = members.filter((m) => x.with![m.id]);
  x.assault0 = seatsOf(x).filter(([id, s]) => s.role === 'assault' && x.with![id]).length;
  const centre = centreOf(body) ?? centreOf(members) ?? g.centre;
  if (GOING.has(task.kind) || task.kind === 'pin') {
    const obj = mid(task.area);
    const start = task.axis?.[0] ?? { x: obj.x - Math.cos(task.facing) * GROUP_EXEC.assemblyM, z: obj.z - Math.sin(task.facing) * GROUP_EXEC.assemblyM };
    // (gather out of the enemy's fire: back along the way it came until nothing known stands within reach)
    const dir = Math.atan2(obj.z - start.z, obj.x - start.x);
    // (a later echelon gathers behind the one before it: an assembly's width and a gap per step, so they never share one)
    let asm = back(place(start, GROUP_EXEC.areaMaxM), dir, (task.echelon ?? 0) * 3 * GROUP_EXEC.areaMaxM, GROUP_EXEC.areaMaxM);
    for (let k = 0; k < GROUP_EXEC.backSteps && view.enemyOn(g.owner, asm, GROUP_EXEC.enemyClearM) > 0; k++) asm = back(asm, dir, GROUP_EXEC.backStepM, GROUP_EXEC.areaMaxM);
    // (a group that stands beyond its start line gathers where it stands: it does not go back to go forward)
    if ((task.echelon ?? 0) === 0 && dist(centre, obj) < dist(start, obj)) asm = place(centre, GROUP_EXEC.areaMaxM);
    if (task.kind === 'attack') x.assembly = asm;
    if (task.kind === 'raid') { x.home = { ...centre }; x.from = place(centre, GROUP_EXEC.areaMaxM); }
    x.dir = dir;
    x.start = mid(asm);
    // (the base of fire is laid on the enemy that stands on the way, when one is known, else on the objective)
    x.ground = task.kind === 'pin' ? null : groundFor(view, g, task, x);
    layBase(view, task, x);
  }
  x.seats0 = keep && old!.seats0 !== undefined ? old!.seats0 : seatsOf(x).length;
  x.line0 = keep && old!.line0 !== undefined ? old!.line0 : seatsOf(x).filter(([, s]) => s.role === 'line').length;
  if (task.kind === 'withdraw') x.from = place(centre, GROUP_EXEC.areaMaxM);
  if (ANSWERS.has(task.kind)) x.posts = (view.sites?.(g.owner, task.area) ?? []).map((p) => ({ pos: { ...p.pos }, r: p.r }));
  // (a group already inside its ground does not march; a withdrawal goes by bounds, never as a column)
  const to = beginsAt(x, task);
  const far = dist(centre, to) > GROUP_EXEC.marchM && !inArea(centre, task.area);
  if (far && task.kind !== 'withdraw' && task.kind !== 'breakout') {
    x.phase = 'march';
    x.legs = legsOf(view, centre, to);
  } else x.phase = first(task);
  // (a new revision of the same task does not send a group that has started back to gather, nor a group that fell back forward again)
  if (keep && GOING.has(task.kind) && (old!.phase === 'assault' || old!.phase === 'approach' || old!.phase === 'held' || old!.phase === 'over')) { x.phase = 'assault'; x.assembly = old!.assembly; }
  else if (keep && old!.phase === 'gather' && task.kind === 'attack') { x.phase = 'gather'; x.assembly = old!.assembly; }
  if (keep && old!.back && task.fallback) { x.back = true; x.phase = 'over'; x.from = old!.from; }
  return x;
}

const first = (task: GroupTask): Phase => (task.kind === 'attack' ? 'gather' : task.kind === 'exploit' || task.kind === 'breakout' || task.kind === 'raid' ? 'assault' : task.kind === 'withdraw' ? 'boundA' : 'stand');

function centreOf(members: readonly Member[]): V2 | null {
  const fit = members.filter((m) => m.fit);
  if (fit.length === 0) return null;
  return { x: fit.reduce((s, m) => s + m.pos.x, 0) / fit.length, z: fit.reduce((s, m) => s + m.pos.z, 0) / fit.length };
}

/** A real loss or an arrival: seats of the gone are vacated (the local reserve takes a lost forward seat), a new member takes a vacant seat or one of its kind. True: a seat changed. */
function muster(view: ExecView, g: BattleGroup, task: GroupTask, x: GroupExec, members: readonly Member[]): boolean {
  let changed = false;
  const here = new Set(members.map((m) => m.id));
  const vacant = x.vacant;
  for (const [id, s] of seatsOf(x)) {
    if (here.has(id)) continue;
    delete x.seats[id];
    // (a unit that went to another group holds that group's task by now: only our own is taken back)
    if (view.order(id)?.groupId === g.id) view.setOrder(id, undefined);
    vacant.push(s);
    changed = true;
  }
  const forward = (s: Seat): boolean => s.role === 'line' || s.role === 'assault';
  for (const v of vacant.filter(forward)) {
    const r = seatsOf(x).find(([, s]) => s.role === 'reserve' && s.kind === v.kind);
    if (r) x.seats[r[0]] = { ...v };
    else continue;
    vacant.splice(vacant.indexOf(v), 1);
  }
  for (const m of members) {
    if (x.seats[m.id]) continue;
    const k = kindOf(m);
    const i = Math.max(vacant.findIndex((s) => s.kind === k && forward(s)), vacant.findIndex((s) => s.kind === k));
    if (i >= 0) x.seats[m.id] = vacant.splice(i, 1)[0];
    else {
      // (no vacant seat of its kind: what the deal gives its kind, in a lane of its own beside the others)
      const fresh = deal(task, [m])[m.id];
      const peers = seatsOf(x).map(([, s]) => s).filter((s) => s.role === fresh.role && s.kind === k);
      x.seats[m.id] = { ...fresh, lane: peers.length, of: Math.max(peers[0]?.of ?? 1, peers.length + 1), half: (peers.length % 2) as 0 | 1 };
    }
    changed = true;
  }
  return changed;
}

/**
 * One look of the group at its task. Safe to call at any rate: it changes a UnitTask, the phase or the state only on
 * an event (see the head of the file).
 */
export function execGroup(view: ExecView, group: BattleGroup): void {
  const g = group;
  const members = g.members.map((id) => view.member(id)).filter((m): m is Member => !!m);
  const task = g.task;
  if (!task || members.length === 0) {
    for (const id of g.members) if (view.order(id)?.groupId === g.id) view.setOrder(id, undefined);
    if (g.exec) for (const [id] of seatsOf(g.exec)) if (view.order(id)?.groupId === g.id) view.setOrder(id, undefined);
    delete g.exec;
    return;
  }
  let x = g.exec;
  let fresh = false;
  if (!x || x.taskId !== task.id || x.revision !== task.revision) {
    const was = x;
    x = plan(view, g, x, members);
    if (was && was.seats !== x.seats) for (const [id] of seatsOf(was)) if (!x.seats[id] && view.order(id)?.groupId === g.id) view.setOrder(id, undefined);
    g.exec = x;
    fresh = true;
  }
  const mustered = muster(view, g, task, x, members);
  const allIds = seatsOf(x).map(([id]) => id);
  // (who has reached the body since: a member joins when it has stood once on the ground its task names — the leg, the
  // assembly, its seat — not by being near: a replacement that never left the muster would hold the body back)
  const wth = (x.with ??= {});
  let c = centreOf(members.filter((m) => wth[m.id]));
  for (const m of members) if (!wth[m.id] && (!c || inArea(m.pos, view.order(m.id)?.area ?? task.area))) wth[m.id] = true;
  for (const k of Object.keys(wth)) if (!x.seats[Number(k)]) delete wth[Number(k)];
  // (and who has left it: a member more than a march's reach from the body and off its own ground is a straggler; nobody waits for it, and it does not pull the centre)
  if (c) for (const m of members) if (wth[m.id] && dist(m.pos, c) > GROUP_EXEC.marchM && !inArea(m.pos, view.order(m.id)?.area ?? task.area) && Object.keys(wth).length > 1) delete wth[m.id];
  // (and who is waited for at this look: a member outside its ground counts only while it still comes on)
  const gap0 = x.gap ?? {};
  const gap: Record<number, number> = {};
  const lags = new Set<number>();
  for (const m of members) {
    const o = view.order(m.id);
    if (!o) continue;
    // (kept with the task's revision: toward a new ground the count begins anew)
    const d = Math.max(0, offStretch(m.pos, o.area) - o.area.depthM) + o.revision * 1e6;
    gap[m.id] = d;
    if (d % 1e6 > 0 && gap0[m.id] !== undefined && Math.floor(gap0[m.id] / 1e6) === o.revision && d >= gap0[m.id]) lags.add(m.id);
  }
  x.gap = gap;
  const withIds = allIds.filter((id) => wth[id]);
  const coming = withIds.filter((id) => !lags.has(id));
  // (on the march only: an assault waits for its whole body at the assembly. When most stand, nobody is skipped: a body that stands is judged as a whole)
  const onMarch = x.phase === 'march' || x.phase === 'approach' || x.phase === 'return';
  const ids = onMarch && coming.length * 2 >= withIds.length ? coming : withIds;
  const before = x.phase;
  c = centreOf(members.filter((m) => wth[m.id])) ?? centreOf(members);
  if (c) g.centre = c;
  const areaOf = (m: Member): Area => view.order(m.id)?.area ?? task.area;

  // ---- phases: each step waits for its event
  if (x.phase === 'march' || x.phase === 'approach') {
    while (x.leg < x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.leg]) <= GROUP_EXEC.legR)) { x.leg++; fresh = true; }
    const last = x.legs[x.legs.length - 1];
    if (x.leg >= x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, last) <= GROUP_EXEC.legR + (x!.phase === 'march' ? GROUP_EXEC.areaMaxM : 0))) x.phase = x.phase === 'approach' ? 'assault' : first(task);
  } else if (x.phase === 'return') {
    while (x.leg < x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.leg]) <= GROUP_EXEC.legR)) { x.leg++; fresh = true; }
    if (x.leg >= x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.legs.length - 1]) <= GROUP_EXEC.legR + GROUP_EXEC.areaMaxM)) x.phase = 'over';
  }
  // (a detachment of the reserve hunts what has slipped through, until nothing known stands there)
  if (x.phase === 'stand' && ANSWERS.has(task.kind)) {
    if (x.hunt && view.enemyOn(g.owner, place(x.hunt, GROUP_EXEC.areaMinM), 0) <= 0) { x.hunt = null; fresh = true; }
    if (!x.hunt) { const p = view.intruder?.(g.owner, task.area, task.facing) ?? view.rear?.(g.owner, g.id) ?? null; if (p) { x.hunt = { ...p }; fresh = true; } }
  }
  if (x.phase === 'stand' && (ANSWERS.has(task.kind) || task.kind === 'screen') && !x.back) {
    // a LOST SEAT: its holder is driven out (broken, and out of its ground) and the enemy stands on it
    const lineIds = ids.filter((id) => x!.seats[id].role === 'line');
    const lostSeats = lineIds.filter((id) => { const m = view.member(id); const a = view.order(id)?.area; return !!m && !!a && !m.fit && !inArea(m.pos, a) && view.enemyOn(g.owner, a, 0) > 0; });
    const reserveFit = ids.some((id) => { const sx = x!.seats[id]; const m = view.member(id); return sx.role === 'reserve' && (sx.kind === 'squad' || sx.kind === 'tank') && !!m && m.fit; });
    // OUTWEIGHED and TURNED are one question, asked of the ground behind the line and of the seats it lost: is what
    // stands there more than what the group can send against it (its reserve and its depth)?
    const there = (view.enemyBehind?.(g.owner, task.area, task.facing) ?? 0) + lostSeats.reduce((sum, id) => sum + view.enemyOn(g.owner, view.order(id)!.area, 0), 0);
    const send = ids.reduce((sum, id) => { const sx = x!.seats[id]; const m = view.member(id); return sum + (m && m.fit && (sx.role === 'reserve' || sx.role === 'depth') && (sx.kind === 'squad' || sx.kind === 'tank') ? m.value ?? 1 : 0); }, 0);
    if (task.fallback && there > 0 && there > send) {
      // it goes back to the ground chosen beforehand, by bounds, of itself
      x.back = true;
      x.why = lostSeats.length > 0 ? 'reason.group.outweighed' : 'reason.group.turned';
      x.hunt = null;
      x.from = place(c ?? g.centre, GROUP_EXEC.areaMaxM);
      x.phase = 'boundA';
    } else if (!x.hunt && lostSeats.length > 0 && reserveFit) {
      // (the group's own reserve takes one lost seat back; when half the line is gone that is no longer its business)
      x.hunt = { ...mid(view.order(lostSeats[0])!.area) };
      fresh = true;
    }
  }
  const assaultIds = ids.filter((id) => x!.seats[id].role === 'assault');
  const gathered = x.phase === 'gather' && bodyIn(view, ids, (m) => inArea(m.pos, x!.assembly!));
  if (x.phase === 'gather') {
    // start (contracts.GroupTask.go): `go` undefined: as soon as it is ready; `go` false: when the force plan sets it; at `startAt` at the latest
    const hour = task.startAt !== undefined && view.time >= task.startAt;
    if (task.go || hour || (gathered && task.go === undefined)) {
      // (a later echelon goes up the axis as a body, through the ground the echelon before it holds, to its own base of fire)
      const up = (task.echelon ?? 0) > 0 && x.base ? legsOf(view, c ?? g.centre, mid(x.base), (task.axis ?? []).slice(1, -1)) : [];
      if (up.length > 1) { x.phase = 'approach'; x.legs = up; x.leg = 0; } else x.phase = 'assault';
    }
  }
  const stuck = (list: readonly number[]): boolean => { const ms = list.map((id) => view.member(id)).filter((m): m is Member => !!m); return ms.length > 0 && ms.filter((m) => !m.fit || m.stuck).length * 2 >= ms.length; };
  if (x.phase === 'assault') {
    if (assaultIds.length > x.assault0) x.assault0 = assaultIds.length; // (recruits that reached it)
    const lost = x.assault0 > 0 && assaultIds.length * 2 < x.assault0;
    const body = assaultIds.length > 0 ? assaultIds : ids;
    // enemy met before the objective: base and lanes are laid on him; when that ground is clear, on the next, or on the objective
    if (view.enemyNearest) {
      const n = groundFor(view, g, task, x);
      const cleared = !!x.ground && view.enemyOn(g.owner, x.ground, 0) <= 0;
      const nearer = !!n && (!x.ground || (!!x.start && dist(x.start, mid(n)) + x.ground.depthM < dist(x.start, mid(x.ground))));
      if (cleared || nearer) {
        x.ground = n;
        layBase(view, task, x, centreOf(assaultIds.map((id) => view.member(id)).filter((m): m is Member => !!m)));
        x.baseLaid = true;
        x.aims = {};
        x.stuckD = null; // (the ground changed: headway is counted anew)
        fresh = true;
      }
    }
    // the base follows the lanes: laid behind them when the assault begins, and again whenever they have gone on
    const ac = centreOf(assaultIds.map((id) => view.member(id)).filter((m): m is Member => !!m));
    // (in steps of an area's width, so a weapon is not told to move every second)
    if (ac && x.base) {
      const was = x.base;
      layBase(view, task, x, ac);
      if (!x.baseLaid || dist(mid(was), mid(x.base)) >= GROUP_EXEC.areaMaxM) { x.baseLaid = true; fresh = true; } else x.base = was;
    }
    const tgt = targetOf(x, task);
    const there = !x.ground && bodyIn(view, body, (m) => inArea(m.pos, task.area));
    // lane clear: a seat that stands in its lane with no enemy left there helps where the enemy still fights; its aim falls when that ground is clear
    if (view.enemyNearest) {
      const aims = (x.aims ??= {});
      for (const id of assaultIds) {
        const m = view.member(id);
        if (!m) continue;
        const s = x.seats[id];
        const lane = laneArea(tgt, task.facing, s.lane, s.of, 0, task.area.depthM);
        if (aims[id]) { if (view.enemyOn(g.owner, place(aims[id], GROUP_EXEC.areaMinM), 0) <= 0) { delete aims[id]; fresh = true; } else continue; }
        if (!inArea(m.pos, lane) || view.enemyOn(g.owner, lane, 0) > 0) continue;
        const p = view.enemyNearest(g.owner, m.pos, tgt, GROUP_EXEC.enemyClearM);
        if (p) { aims[id] = { ...p }; fresh = true; }
      }
    }
    // BLOCKED is no headway: pinned again without a seat's depth of ground gained since it was last pinned, or a loss while it is pinned
    const pinned = stuck(body);
    let noHeadway = false;
    if (pinned) {
      const ms = body.map((id) => view.member(id)).filter((m): m is Member => !!m);
      const d = ms.reduce((sum, m) => sum + offStretch(m.pos, tgt), 0) / Math.max(1, ms.length);
      if (!x.wasStuck) {
        if (x.stuckD != null && x.stuckD - d < GROUP_EXEC.areaMinM) noHeadway = true;
        else x.stuckD = d;
        x.stuckN = body.length;
      } else if (body.length < (x.stuckN ?? 0)) noHeadway = true;
    }
    x.wasStuck = pinned;
    // the assault's own reserve takes the lane that is stuck, once, before the group calls itself blocked
    if (noHeadway && !lost && !x.committed) {
      const rid = ids.find((id) => { const sx = x!.seats[id]; const m = view.member(id); return sx.role === 'reserve' && sx.kind === 'squad' && !!m && m.fit && !m.stuck; });
      const sid = assaultIds.find((id) => { const m = view.member(id); return !!m && (!m.fit || m.stuck); });
      if (rid !== undefined && sid !== undefined) {
        x.seats[rid] = { ...x.seats[sid], role: 'assault', purpose: 'take' };
        x.committed = true;
        x.stuckD = null;
        noHeadway = false;
        fresh = true;
      }
    }
    if (task.kind === 'raid' && (lost || noHeadway || (there && view.enemyOn(g.owner, task.area, 0) <= 0))) {
      // a raid holds nothing: done, or spent, it goes back as a body the way it came
      x.phase = 'return';
      x.why = lost ? 'reason.group.losses' : '';
      x.legs = legsOf(view, c ?? g.centre, x.home ?? g.centre);
      x.leg = 0;
    } else if (lost || noHeadway) {
      // spent or blocked: over to holding the ground it has; the force plan gives the next task
      x.phase = 'held';
      x.why = lost ? 'reason.group.losses' : 'reason.group.pinned';
      x.from = place(c ?? g.centre, GROUP_EXEC.areaMaxM);
    } else if (there && view.enemyOn(g.owner, task.area, 0) <= 0) x.phase = 'over';
  }
  if (x.phase === 'boundA' && bodyIn(view, ids.filter((id) => { const s = x!.seats[id]; return s.half === 0 || s.role !== 'line'; }), (m) => inArea(m.pos, areaOf(m)))) x.phase = 'boundB';
  else if (x.phase === 'boundB' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) x.phase = 'over';

  // (ground taken is not yet the place taken: who took it stands on the command post or in the town until it has changed hands)
  if (GOING.has(task.kind) || task.kind === 'take') {
    const p = x.phase === 'over' || (x.phase === 'stand' && task.kind === 'take') ? view.prize?.(g.owner, task.area) ?? null : null;
    if ((p === null) !== (x.prize == null) || (p && x.prize && dist(p.pos, x.prize.pos) > 1)) { x.prize = p; fresh = true; }
  }
  if (fresh || mustered || x.phase !== before) issue(view, g, x);

  // ---- the state that goes up, with its reason
  const now = view.time;
  const fit = members.filter((m) => m.fit);
  if (view.cut(g)) setState(g, 'cut', 'reason.group.cut', now);
  else if (fit.length === 0) setState(g, 'spent', 'reason.group.broken', now);
  else if (x.phase === 'march') setState(g, 'moving', 'reason.group.march', now);
  else if (x.phase === 'gather') setState(g, gathered ? 'ready' : 'gathering', gathered ? ((task.echelon ?? 0) > 0 ? 'reason.group.waitsEchelon' : 'reason.group.waitsGo') : 'reason.group.gathers', now);
  else if (x.phase === 'approach') setState(g, 'moving', 'reason.group.passes', now);
  else if (x.phase === 'assault') setState(g, 'engaged', 'reason.group.assault', now);
  else if (x.phase === 'return') setState(g, 'moving', 'reason.group.returns', now);
  else if (x.phase === 'held') setState(g, x.why === 'reason.group.losses' ? 'spent' : 'blocked', x.why, now);
  else if (x.phase === 'boundA' || x.phase === 'boundB') setState(g, 'moving', x.back ? x.why : 'reason.group.bounds', now);
  else if (x.back && x.phase === 'over') setState(g, (x.seats0 ?? 0) > 0 && allIds.length * 2 < x.seats0! ? 'spent' : 'ready', 'reason.group.fellBack', now);
  else if (x.phase === 'over') setState(g, task.kind === 'raid' && x.why ? 'spent' : 'done', task.kind === 'withdraw' ? 'reason.group.withdrawn' : task.kind === 'raid' ? (x.why || 'reason.group.raidBack') : 'reason.group.taken', now);
  else if (x.phase === 'stand' && task.kind !== 'support' && (x.seats0 ?? 0) > 0 && allIds.length * 2 < x.seats0!) setState(g, 'spent', 'reason.group.losses', now);
  else if (x.hunt) setState(g, 'engaged', 'reason.group.hunts', now);
  else if (task.kind === 'take' && view.enemyOn(g.owner, task.area, 0) > 0) setState(g, 'blocked', 'reason.group.placeHeld', now);
  else if (task.kind === 'take' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, 'done', 'reason.group.taken', now);
  else if (task.kind === 'pin' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, 'engaged', 'reason.group.pins', now);
  // (engaged: members exchange fire now; an enemy that is merely near is not that)
  else if (members.some((m) => m.contact)) setState(g, stuck(ids) ? 'blocked' : 'engaged', stuck(ids) ? 'reason.group.pinned' : 'reason.group.contact', now);
  else if (bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, 'ready', 'reason.group.inPlace', now);
  else setState(g, 'moving', 'reason.group.takesPlace', now);
}

// ---------------------------------------------------------------- the real world

/** Is this group cut off from its supply? Set by groups/command6.ts from the pocket and supply code; null: never. */
export const EXEC_HOOKS: { cut: ((world: World, g: BattleGroup) => boolean) | null } = { cut: null };

export function worldView(world: World): ExecView {
  return {
    time: world.time,
    member(id) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0) return null;
      return { id, pos: u.pos, cls: u.def.id, rangeM: u.primary?.range ?? 0, fit: !u.routing, stuck: u.moraleState === 'pinned', contact: u.targetId != null || u.suppression > 0, value: unitValue(u) };
    },
    order: (id) => world.units.get(id)?.order6,
    setOrder(id, task) {
      const u = world.units.get(id);
      if (!u) return;
      if (task) u.order6 = task;
      else delete u.order6;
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
    enemyNearest(owner, from, area, marginM) {
      let best: V2 | null = null;
      let bd = Infinity;
      const wide = { ...area, depthM: area.depthM + marginM };
      for (const u of world.aliveUnits) {
        if (u.hp <= 0 || !world.hostile[owner]?.[u.owner] || !inArea(u.pos, wide) || !world.knows(owner, u)) continue;
        const d = dist(u.pos, from) + u.id * 1e-6;
        if (d < bd) { bd = d; best = u.pos; }
      }
      return best;
    },
    enemyBehind(owner, area, facing) {
      let v = 0;
      const m = mid(area);
      for (const u of world.aliveUnits) {
        if (u.hp <= 0 || !world.hostile[owner]?.[u.owner] || !inArea(u.pos, { ...area, depthM: area.depthM + GROUP_EXEC.rearBackM }) || !world.knows(owner, u)) continue;
        // (behind the line's own strip, not in it: an enemy fighting on the line is the line's business)
        if ((u.pos.x - m.x) * Math.cos(facing) + (u.pos.z - m.z) * Math.sin(facing) < -area.depthM) v += unitValue(u);
      }
      return v;
    },
    // (its own towns inside the area, and its standing works that hold men: bunkers and the like, not lines or bridges)
    sites(owner, area) {
      const out: { pos: V2; r: number }[] = [];
      // (its command post: whoever stands within that radius keeps it from being taken, capture.updateHq)
      if (inArea(world.hqPos(owner), area)) out.push({ pos: world.hqPos(owner), r: world.data.rules.victory.command_radius_m });
      for (const o of world.objectives) if (o.owner === owner && inArea(o.pos, area)) out.push({ pos: o.pos, r: GROUP_EXEC.areaMinM });
      return out.sort((p, q) => p.r - q.r || p.pos.x - q.pos.x || p.pos.z - q.pos.z);
    },
    rear: (owner, id) => rearCall(world, owner, id),
    // (a hostile capital first, then the places; the nearest to the middle of the area)
    prize(owner, area) {
      const m = mid(area);
      for (const f of world.factions) if (f.alive && world.isHostile(owner, f.id) && inArea(world.hqPos(f.id), area)) return { pos: { ...world.hqPos(f.id) }, r: world.data.rules.victory.command_radius_m };
      let best: { pos: V2; r: number } | null = null;
      for (const o of world.objectives) if (o.owner !== owner && (o.owner < 0 || world.isHostile(owner, o.owner)) && inArea(o.pos, area) && (!best || dist(o.pos, m) < dist(best.pos, m))) best = { pos: { ...o.pos }, r: o.radius };
      return best;
    },
    // (only what the side sees: a spotted enemy inside the area and behind the line's own stretch)
    intruder(owner, area, facing) {
      let best: V2 | null = null;
      let bestId = Infinity;
      const m = mid(area);
      for (const u of world.aliveUnits) {
        if (u.hp <= 0 || !world.hostile[owner]?.[u.owner] || !inArea(u.pos, area)) continue;
        if ((u.pos.x - m.x) * Math.cos(facing) + (u.pos.z - m.z) * Math.sin(facing) >= 0) continue;
        if (!world.knows(owner, u)) continue;
        if (u.id < bestId) { bestId = u.id; best = u.pos; }
      }
      return best;
    },
  };
}

/** A group on the march crosses a river as one party: men, towed pieces, vehicles (crossingArbiter.GROUP_PARTY). */
const partyOf = (u: Unit): number | null => (COMMAND6_AB.on ? u.order6?.groupId ?? null : null);

/** The groups of one side look at their tasks (the caller sets the rate; nothing here depends on it). No-op while COMMAND6_AB is off. */
export function stepGroups(world: World, groups: readonly BattleGroup[]): void {
  if (!COMMAND6_AB.on) return;
  GROUP_PARTY.of = partyOf;
  const view = worldView(world);
  for (const g of groups) execGroup(view, g);
}

/** What its group asks of a unit now; null: no group task (or the structure is off). */
export function unitTaskOf(world: World, unitId: number): UnitTask | null {
  return COMMAND6_AB.on ? world.units.get(unitId)?.order6 ?? null : null;
}

/** The phase a group is in, for the panel, the trace and tests. */
export function groupPhase(g: BattleGroup): string | null {
  return g.exec?.phase ?? null;
}
