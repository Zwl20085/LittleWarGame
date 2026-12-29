import { partnersSide } from '../pactGround';
import { hostileMask } from '../spatial';
import { captureRoom } from '../captureHold';
import { CAPTURE_TASK } from '../rearTable';
import { GROUP_PARTY } from '../crossingArbiter';
import { FORMATION } from '../formationTable';
import { firstCrossing } from '../terrainai';
import { escortGround, escortLooks, raidUnfinished } from './raidInput';
import { GROUPS } from './battleGroups';
import { wayTo } from './wayTo';
import { rearCall } from './rearAnswer';
import { PLACE } from './proposePlace';
import { yields } from '../routTactics';
import { steering } from '../template';
import { coverWorth, usable } from '../squadPosition';
import { unitValue } from '../strength';
import { armoured, hasAntiTank } from '../tacticsSense';
import { enemyWorthNear } from '../theatreq';
import { groundVisionR } from '../vision';
import type { Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { type Area, type BattleGroup, type GroupState, type GroupTask, HOLDING, type UnitPurpose, type UnitRole, type UnitTask } from './contracts';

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
  /** Anti-tank guns stand this far behind the row they cover (m): behind the foot of a line, behind the machine guns of a base of fire. Two thirds
   *  of their range still lie before the row, and a tank has to come past the foot to look for them. */
  gunBackM: 70,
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
/** `contact`: it has fired or was hit a moment ago (optional: unknown counts as none). */
export interface Member { id: number; pos: V2; /** Its arm (units.csv), and whether raiders are made of its type. */ cls: string; raids?: boolean; rangeM: number; fit: boolean; stuck: boolean; /** It STANDS: set up (a crew weapon) and settled at the place it chose in its area, or it has given up getting there (optional: unknown). */ set?: boolean; /** Standing, or set up on its way, it has a known enemy in range and sight (optional: unknown). */ reach?: boolean; /** It has given up getting to a place with a view (none found, out of ammunition); optional: unknown. */ gaveUp?: boolean; /** Away to mend: not missed, not counted in what the body does. */ away?: boolean; contact?: boolean; /** It is under way to somewhere (optional: unknown counts as coming). */ coming?: boolean; /** Its worth in the scale of `enemyOn` (optional: 1). */ value?: number }

export interface ExecView {
  readonly time: number;
  /** Null: dead or gone. */
  member(id: number): Member | null;
  /** The task a unit holds (Unit.order6), and the one writer of it. */
  order(id: number): UnitTask | undefined;
  setOrder(id: number, task: UnitTask | undefined): void;
  /** From `from`, does member `id` reach and see a known enemy it can hurt on the area (the rules the unit layer chooses its places by)? Optional: unknown. */
  sees?(id: number, from: V2, area: Area): boolean;
  /** A covered place for member `id`, short of the area along `dir`, from which it SEES the area's middle ground (its own sight, not its range); null: none. Optional. */
  lookout?(id: number, area: Area, dir: number): V2 | null;
  /** What stands on the area exactly (no circle around it): known enemy value, and the side's own fit fighting value of ALL its groups (optional: enemyOn and the group alone). */
  strength?(owner: number, area: Area): { foe: number; own: number };
  /** Known enemy value on the area and within `marginM` of it. */
  enemyOn(owner: number, area: Area, marginM: number): number;
  /** The place itself when a group can gather round it: an area's depth inside the map and passable; else the nearest one that is (optional: any place will do). */
  ground?(p: V2): V2;
  /** The first river crossing on the way: where to stage before it and where the way lands beyond it. */
  crossing(from: V2, to: V2): { near: V2; far: V2 } | null;
  /** The odds below which this side breaks an attack off once it has gone in (template.stay_ratio; optional: 1). */
  stay?(owner: number): number;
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
  /** Every known enemy standing ON the area, in a fixed order (optional: unknown; the nearest one is then asked for). */
  enemiesOn?(owner: number, area: Area): (V2 & { id?: number })[];
  /** Where that enemy is known to stand; 'dead'; null: out of sight (optional: out of sight). */
  whereIs?(owner: number, id: number): V2 | 'dead' | null;
  /** Places on the area (within its depth) that are not its own and that nobody defends, in a fixed order (optional: none). With `defended`, those somebody defends as well. */
  prizes?(owner: number, area: Area, defended?: boolean): { pos: V2; r: number; /** Far ground to be looked at: a light tank's, when the group has one. */ fast?: boolean }[];
  /** A raid's target in the area still stands: a depot, a railway, a convoy not yet destroyed (optional: no). */
  unfinished?(owner: number, area: Area): boolean;
  /** A known enemy inside the area that is behind the group's line, to be hunted (optional: none). */
  intruder?(owner: number, area: Area, facing: number): V2 | null;
  /** Is there a way for the group to this ground (wayTo.ts; optional: yes)? */
  way?(g: BattleGroup, area: Area): boolean;
  /** THE FOOT THAT GOES WITH A TANK GROUP: the fit rifle squads of the infantry groups in the same echelon of the same operation, and why they
   *  are stopped when every one of those groups is (null: somebody goes on). Null: no such group (optional: none). */
  foot?(g: BattleGroup): { at: V2[]; stopped: string | null } | null;
  /** A known enemy in nobody's area that this group is to answer (rearAnswer.ts; optional: none). */
  rear?(owner: number, groupId: number): V2 | null;
}


type Phase = 'march' | 'gather' | 'approach' | 'assault' | 'return' | 'held' | 'stand' | 'boundA' | 'boundB' | 'over';
type Kind = 'squad' | 'engineer' | 'mg' | 'at' | 'indirect' | 'tank' | 'tail';

/** `rank`: the place in its lane of an assault along an axis, 0 in front (a lane is two squads deep). */
interface Seat { role: UnitRole; purpose: UnitPurpose; lane: number; of: number; half: 0 | 1; kind: Kind; rank?: 0 | 1 }

/** The group's plan for its task: plain data at `BattleGroup.exec`. */
export interface GroupExec {
  taskId: number;
  revision: number;
  /** The task's kind when the seats were dealt: a task that changes its kind (a reserve sent to counter-attack) is dealt anew. */
  kind?: GroupTask['kind'];
  phase: Phase;
  /** An assault along an AXIS (first echelon): the points it goes through, the last one the far edge of the objective; the one it goes for now; the lanes' ground there. */
  way?: V2[];
  wp?: number;
  front?: Area | null;
  /** TANKS DO NOT GO ON ALONE: the ground a tank group has reached, where it stays until the foot of its echelon is up (event). */
  waits?: V2 | null;
  /** Where the assault set out (the middle of its assembly): the corridor behind the lanes begins here. */
  origin?: V2;
  /** The ground an assault through holds when it is over: its own width on the objective. */
  won?: Area | null;
  /** The task's area when the group fell back from it: a NEW area after that is the new position. */
  backArea?: Area;
  /** The assault's strength in its lanes over what is known to stand on its axis: when it was committed, and now (Infinity: nothing known). */
  odds0?: number;
  odds?: number;
  /** A clearing attack (echelon > 0): it SWEEPS its area. The known enemies on it are its objectives one after the other, the nearest first, a lane each; none left is done. */
  sweep?: boolean;
  /** Detachments to places: member -> the undefended place it walks into and stands on until it is ours. It is not missed by the body meanwhile. */
  detach?: Record<number, { pos: V2; r: number }>;
  /** The base of fire STANDS (event): the lanes go then, not before. False: they wait at the assembly. */
  baseUp?: boolean;
  /** Base weapons that have COME INTO ACTION on this task (event, by member id): once set up with a known enemy in range and sight. The lanes wait for
   *  that, not for all of them to be so at one and the same look (a weapon shifts, its enemy is gone: the attack is not held for it again). */
  acted?: Record<number, true>;
  /** THE LOOKOUT: before the go one squad (the group's reconnaissance, else the assault's reserve, else a lane's second) goes to a covered place from which the objective is seen. */
  look?: { id: number; at: V2 };
  /** Event: THE OBJECTIVE HAS BEEN LOOKED AT: the lookout stands on its place, or met the enemy on the way, or can not get there. The base is laid by what it sees. */
  looked?: boolean;
  /** The strip the second half of the base still fires from while the first half moves to the new one. */
  baseOld?: Area;
  /** The task's area as the seats were last given it (a sector may slide under the same revision). */
  areaAt?: Area;
  /** Indirect weapons that reach the ground the group goes for from where they stand: they stay there and fire (id -> the place). */
  stay?: Record<number, V2>;
  /** The last comparison: its side's fit value and the known enemy's on its strip (for traces). */
  own?: number;
  foe?: number;
  /** ON THE MARCH, IN CONTACT: how far it had to go when the body was last stopped by fire, how many it was then, and whether it has lost men since without gaining ground (then it is blocked). */
  halt?: { d: number; n: number; stuck: boolean } | null;
  /** A holding line that cannot hold: seats lost, nothing to send, nowhere to go back to. */
  cannot?: boolean;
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
  /** In a sweep: whom each of them goes for (his id). */
  aimFoe?: Record<number, number>;
  hunt?: V2 | null;
  /** Who has gone into the circle of a post on the group's ground because the enemy stands in it. */
  guards?: Record<number, { pos: V2; r: number }>;
  /** It has reported ready at its assembly (see `gathered`). */
  gathered?: boolean;
  /** The player's attack that stopped for its losses goes on when this is over: 'men' (under half), 'odds' (more stands before it). */
  waitsFor?: 'men' | 'odds';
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
  infantry: 'squad', recon: 'squad', motor_inf: 'squad', engineer: 'engineer', mg: 'mg', at_gun: 'at', mortar: 'indirect', howitzer: 'indirect', salvo_launcher: 'indirect', tactical_launcher: 'indirect', missile_launcher: 'indirect',
  tank: 'tank',
  aa_gun: 'tail', // (over the guns and the reserve: that is what aircraft go for)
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
/** `offStretch(p, a) <= a.depthM`, the most asked question of the executor: squares settle it, and only at the very edge the exact distance does. */
export function inArea(p: V2, a: Area): boolean {
  const vx = a.b.x - a.a.x;
  const vz = a.b.z - a.a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.a.x) * vx + (p.z - a.a.z) * vz) / l2)) : 0;
  const dx = p.x - (a.a.x + vx * t);
  const dz = p.z - (a.a.z + vz * t);
  const d2 = dx * dx + dz * dz;
  const r2 = a.depthM * a.depthM;
  if (a.depthM > 0 && d2 < r2 * (1 - 1e-9)) return true;
  if (d2 > r2 * (1 + 1e-9)) return false;
  return offStretch(p, a) <= a.depthM;
}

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

/** The strip of a weapon in a base of fire, three lanes wide; the anti-tank guns stand behind the machine guns. */
const baseArea = (strip: Area, facing: number, dir: number, seat: Seat, depthM: number = GROUP_EXEC.areaMinM): Area => {
  const a = laneArea(strip, facing, seat.lane, seat.of, 0, depthM, 3);
  return seat.kind === 'at' ? back(a, dir, GROUP_EXEC.gunBackM) : a;
};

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
const ANSWERS = new Set<GroupTask['kind']>([...HOLDING, 'reserve']);
/**
 * An assault that goes THROUGH along its axis (the first echelon): ground on the way is not an objective to be emptied.
 * Its foremost lanes go through the depth of the enemy's position; enemies beside and behind them are fired at in
 * passing and left to the echelon behind (whose attack clears: `echelon` > 0), or to the group's own reserve and base.
 */
const isThrough = (task: GroupTask): boolean => (task.kind === 'attack' || task.kind === 'exploit' || task.kind === 'breakout') && (task.echelon ?? 0) === 0;
/** Its base of fire goes up while it gathers, and the objective is looked at first: the first echelon of an attack. */
const basesFirst = (task: GroupTask): boolean => EXEC_RULES.baseFirst && EXEC_RULES.baseStands && task.kind === 'attack' && isThrough(task);
/** One lane of an assault through: the interval at which its kind does not hinder its neighbour (formationTable). */
const laneM = (k: Kind): number => (k === 'tank' ? FORMATION.tank.lateralM : FORMATION.infantry.lateralM);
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
    // (its engineers keep at their works behind it)
    give(of('engineer'), 'work', 'build');
    give(of('tail'), 'reserve', 'standBy');
    return seats;
  }
  if (GOING.has(task.kind)) {
    // ALL squads go in lanes (fire and movement happens inside a lane, team by team: the unit layer's business). The base
    // of fire is weapons only. One squad of an attack stays out as the assault's own reserve: it takes the lane that is
    // stuck, or the ground that was won.
    const own = task.kind === 'attack' && squads.length >= GROUP_EXEC.reserveFrom ? [squads[Math.floor(squads.length / 2)]] : [];
    const lead = squads.filter((m) => !own.includes(m));
    if (isThrough(task)) {
      // (two squads deep: neighbours along the stretch share a lane, the second follows the first and takes over from it)
      const n = Math.ceil(lead.length / 2);
      lead.forEach((m, i) => { seats[m.id] = { role: 'assault', purpose: 'take', lane: Math.floor(i / 2), of: Math.max(1, n), half: (Math.floor(i / 2) % 2) as 0 | 1, kind: 'squad', rank: (i % 2) as 0 | 1 }; });
    } else give(lead, 'assault', 'take');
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
  // (an anti-tank gun behind the foot: in the row of the squads it stood alone against the first tank that came)
  if (seat.kind === 'at' && (seat.role === 'support' || seat.role === 'base')) return lengthOf(area) < 1 ? laneArea(area, facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM, 3) : back(laneArea(area, facing, seat.lane, seat.of, 0, d, 3), facing, GROUP_EXEC.gunBackM, GROUP_EXEC.areaMinM);
  if (seat.role === 'support' || seat.role === 'base') return laneArea(area, facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM, 3);
  return back(place(mid(area), GROUP_EXEC.areaMaxM), facing, GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM);
}

/** Nobody known stands ON the area. (`enemyOn` is a circle round it: over a long stretch it would count the next row behind.) */
const nobodyOn = (view: ExecView, owner: number, area: Area): boolean => (view.enemyNearest ? !view.enemyNearest(owner, mid(area), area, 0) : view.enemyOn(owner, area, 0) <= 0);

/** What the assault goes for now: the enemy met on the way, else the objective. */
const targetOf = (x: GroupExec, task: GroupTask): Area => x.ground ?? task.area;

/** A SEAT for a direct weapon: from there it reaches and sees a known enemy on the objective, or on the ground before it the group goes for. */
const sighted = (view: ExecView, x: GroupExec, task: GroupTask, id: number, from: V2): boolean => !!view.sees && (view.sees(id, from, targetOf(x, task)) || (!!x.ground && view.sees(id, from, task.area)));

/** The ground across the axis where the nearest known enemy on the way to the objective stands; null: none short of the objective. */
function groundFor(view: ExecView, g: BattleGroup, task: GroupTask, x: GroupExec): Area | null {
  // (a raid fights for its target alone: it has driven round whoever stands between, and laid its lanes on him, 400 m back the way it came)
  if (!view.enemyNearest || x.start === undefined || x.dir === undefined || task.kind === 'raid') return null;
  const obj = x.way ? x.way[x.wp ?? 0] : mid(task.area);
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

/** The lanes' ground of an assault through, across its way at the point it goes for now: as wide as the group fills, never wider than the objective. */
function frontAt(task: GroupTask, x: GroupExec): Area {
  const p = x.way![x.wp ?? 0];
  const dir = x.dir ?? task.facing;
  const lead = seatsOf(x).filter(([, s]) => s.role === 'assault');
  let w = Math.max(laneM('squad'), ...lead.map(([, s]) => s.of * laneM(s.kind)));
  if (lengthOf(task.area) >= 1) w = Math.min(w, lengthOf(task.area));
  // (the same way round as the objective's stretch, so every seat keeps its lane)
  const s = stretchOf(task.area, task.facing);
  const sign = (s.b.x - s.a.x) * -Math.sin(dir) + (s.b.z - s.a.z) * Math.cos(dir) >= 0 ? 1 : -1;
  const hx = (-Math.sin(dir) * sign * w) / 2;
  const hz = (Math.cos(dir) * sign * w) / 2;
  return { a: { x: p.x - hx, z: p.z - hz }, b: { x: p.x + hx, z: p.z + hz }, depthM: GROUP_EXEC.areaMinM };
}

/**
 * What faces a group's own lanes as far as its next point, against all of its side that goes in on that strip together (one ground behind
 * the lanes included): a strong effort of many groups is not beaten once per group by what stands on the whole axis.
 */
function stripOdds(view: ExecView, g: BattleGroup, task: GroupTask, x: GroupExec, assaultIds: readonly number[], ac: V2): { own: number; foe: number } {
  const through = !!x.way && !!x.front;
  const to = through ? x.way![Math.min(x.wp ?? 0, x.way!.length - 1)] : mid(task.area);
  const half = Math.max(through ? lengthOf(x.front!) / 2 : 0, GROUP_EXEC.areaMaxM);
  const len = Math.max(1, dist(ac, to));
  const rear = { x: ac.x - ((to.x - ac.x) / len) * GROUP_EXEC.areaMaxM, z: ac.z - ((to.z - ac.z) / len) * GROUP_EXEC.areaMaxM };
  const mine = assaultIds.reduce((sum, id) => { const m = view.member(id); return sum + (m && m.fit ? m.value ?? 1 : 0); }, 0);
  const seen = view.strength?.(g.owner, { a: rear, b: to, depthM: half });
  return { own: Math.max(mine, seen?.own ?? 0), foe: seen ? seen.foe : view.enemyOn(g.owner, { a: ac, b: to, depthM: half }, 0) };
}

/** The same before the assault: all of its side that stands with the body against what it meets there. */
function bodyOdds(view: ExecView, g: BattleGroup, x: GroupExec, ids: readonly number[], c: V2): { own: number; foe: number } {
  const seen = view.strength?.(g.owner, place(c, GROUP_EXEC.areaMaxM + GROUP_EXEC.enemyClearM));
  const mine = ids.reduce((sum, id) => { const m = view.member(id); return sum + (m && m.fit && x.seats[id]?.kind === 'squad' ? m.value ?? 1 : 0); }, 0);
  return { own: Math.max(seen?.own ?? 0, mine), foe: seen ? seen.foe : view.enemyOn(g.owner, place(c, GROUP_EXEC.areaMaxM), 0) };
}

/** The direction of the leg to the point the assault goes for now. */
function legDir(task: GroupTask, x: GroupExec): number {
  const p = x.way![x.wp ?? 0];
  const o = (x.wp ?? 0) > 0 ? x.way![x.wp! - 1] : x.start!;
  return dist(o, p) < 1 ? task.facing : Math.atan2(p.z - o.z, p.x - o.x);
}

/**
 * An area whose middle lies where nobody can gather round it is moved, as it is, to the nearest ground where one can (`view.ground`; as the assembly is): before
 * a ground at the map's edge a base, or the reserve's place behind a line that runs along it, lay beyond the map, and no crew ever came to its seat.
 * `farM`: so far off its middle may lie.
 */
function laid(view: ExecView, area: Area, farM = 0): Area {
  const c = mid(area);
  const on = view.ground?.(c) ?? c;
  const d = dist(on, c);
  if (d <= farM) return area;
  const k = 1 - farM / d; // (as far as that and no farther: a line that wavers at the edge sends nobody a whole step to and fro)
  const by = (p: V2): V2 => ({ x: p.x + (on.x - c.x) * k, z: p.z + (on.z - c.z) * k });
  return { ...area, a: by(area.a), b: by(area.b) };
}

/**
 * The base of fire (weapons only): a shallow strip whose rear edge is within the share of its shortest range of the
 * ground the assault goes for, and never ahead of the lanes: with `lanes` (the assault's centre) it lies at least a
 * seat's depth behind them. It follows by events: the ground changes, or the lanes have passed its reach.
 */
function layBase(view: ExecView, g: BattleGroup, task: GroupTask, x: GroupExec, lanes?: V2 | null): void {
  const t = targetOf(x, task);
  // BY REACH: the strip lies where its shortest direct weapon reaches the nearest KNOWN enemy on the ground the group goes for (none
  // known: the ground's middle), also when that is in front of the lanes: they go through the base.
  const r = baseReach(view, x);
  const dir = x.dir ?? task.facing;
  const m = mid(t);
  const e = view.enemyNearest?.(g.owner, lanes ?? x.start ?? m, t, 0) ?? null;
  const near = e ? (m.x - e.x) * Math.cos(dir) + (m.z - e.z) * Math.sin(dir) : 0; // (how far short of the ground's middle he stands)
  // (the share of the range to the strip's middle: nearer, 50 m from him for a machine gun, no crew settles)
  let off = r > 0 ? r * GROUP_EXEC.baseRangeShare + near : GROUP_EXEC.enemyClearM;
  // BY SIGHT within range: of the strips from there toward him, a seat's depth at a time, the farthest from which the most seats SEE a
  // known enemy on the ground (a seat that sees nothing is no seat); none sees from any, or nothing is known: by range alone
  if (r > 0 && e && view.sees && task.kind !== 'pin') {
    const seats = seatsOf(x).filter(([, st]) => st.role === 'base').map(([id, st]) => ({ id, st })).filter((q) => (view.member(q.id)?.rangeM ?? 0) > 0);
    const s0 = stretchOf(t, task.facing);
    let best = 0;
    for (let o = off; o - near >= GROUP_EXEC.areaMinM; o -= GROUP_EXEC.areaMinM / 2) {
      const strip = laid(view, back({ ...s0, depthM: GROUP_EXEC.areaMinM }, dir, o, GROUP_EXEC.areaMinM));
      const n = seats.filter((q) => sighted(view, x, task, q.id, mid(baseArea(strip, task.facing, dir, q.st)))).length;
      if (n > best) { best = n; off = o; }
      if (n === seats.length) break;
    }
  }
  // (a group that only pins stays out of the enemy's ground)
  if (task.kind === 'pin') off = Math.max(off, t.depthM);
  x.base = laid(view, back({ ...stretchOf(t, task.facing), depthM: GROUP_EXEC.areaMinM }, dir, off, GROUP_EXEC.areaMinM));
}

/** The shortest direct range in the base of fire (0: nobody in it). */
function baseReach(view: ExecView, x: GroupExec): number {
  const ranges = seatsOf(x).filter(([, s]) => s.role === 'base').map(([id]) => view.member(id)?.rangeM ?? 0).filter((r) => r > 0);
  return ranges.length > 0 ? Math.min(...ranges) : 0;
}

function areaFor(seat: Seat, task: GroupTask, x: GroupExec, reach: number, aim?: V2, det?: { pos: V2; r: number }, stay?: V2, look?: V2, /** On the march, past the leg's place: where it stands. */ at?: V2): { area: Area; role: UnitRole; purpose: UnitPurpose } {
  const same = { role: seat.role, purpose: seat.purpose };
  if (det) return { area: place(det.pos, depthOf(det.r)), role: seat.role, purpose: 'take' };
  // (an indirect weapon that reaches the ground the group goes for stays where it is and fires: it does not gather, it does not follow)
  if (stay && (x.phase === 'gather' || x.phase === 'assault')) return { area: place(stay, GROUP_EXEC.areaMinM), ...same };
  if (x.phase === 'march' || x.phase === 'approach' || x.phase === 'return') return { area: place(at ?? x.legs[x.leg], GROUP_EXEC.legR), role: seat.role, purpose: 'move' };
  if (look && (x.phase === 'gather' || (x.phase === 'assault' && seat.role === 'reserve' && !x.hunt))) return { area: place(look, GROUP_EXEC.areaMinM), role: 'reserve', purpose: 'standBy' };
  // (the base goes to its seats while the lanes gather: the go finds it in action)
  if (x.phase === 'gather' && seat.role === 'base' && x.base && x.baseLaid && basesFirst(task)) return { area: baseArea(x.base, task.facing, x.dir ?? task.facing, seat), ...same };
  if (x.phase === 'gather') return { area: x.assembly!, role: seat.role, purpose: 'standBy' };
  if (x.phase === 'assault') {
    // (the lanes go when the base stands)
    if (seat.role === 'assault' && x.baseUp === false && x.assembly) return { area: x.assembly, role: seat.role, purpose: 'standBy' };
    // (the foot is behind: it stands across its way where it is and fires from there)
    if (seat.role === 'assault' && x.waits) return { area: laneArea(place(x.waits, GROUP_EXEC.areaMaxM), x.dir ?? task.facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMinM), ...same };
    // (the place itself is free: it is taken while the rest of the ground is still fought for)
    if (seat.role === 'assault' && x.prize && seat.kind === 'squad' && seat.lane < 2) return { area: place(x.prize.pos, x.prize.r), role: 'line', purpose: 'take' };
    // (through: its lane of the ground it goes for, the second of a lane one ground behind the first)
    if (seat.role === 'assault' && x.front) return { area: laneArea(x.front, x.dir ?? task.facing, seat.lane, seat.of, (seat.rank ?? 0) * 2 * GROUP_EXEC.areaMinM, GROUP_EXEC.areaMinM), ...same };
    if (seat.role === 'assault') return { area: aim ? place(aim, GROUP_EXEC.areaMinM) : laneArea(x.sweep ? task.area : targetOf(x, task), task.facing, seat.lane, seat.of, 0, task.area.depthM), ...same };
    // (the assault's own reserve clears what the lanes left behind them)
    if (seat.role === 'reserve' && seat.kind === 'squad' && x.hunt) return { area: place(x.hunt, GROUP_EXEC.areaMinM), role: 'reserve', purpose: 'take' };
    if (seat.role === 'base') return { area: baseArea(x.baseOld && seat.lane % 2 === 1 ? x.baseOld : x.base!, task.facing, x.dir ?? task.facing, seat), ...same };
    // (an indirect weapon that does not reach from where it stood goes to where its range reaches the ground the group goes for)
    if (seat.kind === 'indirect') return { area: back({ ...stretchOf(targetOf(x, task), task.facing), depthM: GROUP_EXEC.areaMinM }, x.dir ?? task.facing, Math.max(0, reach * GROUP_EXEC.baseRangeShare - GROUP_EXEC.areaMinM), GROUP_EXEC.areaMinM), ...same };
    if (seat.role === 'work' || (seat.role === 'reserve' && seat.kind === 'squad')) return { area: x.base!, ...same };
    return { area: x.assembly ?? back(x.base!, task.facing, GROUP_EXEC.rearBackM), ...same };
  }
  if (x.phase === 'boundA' || x.phase === 'boundB') {
    const moves = x.phase === 'boundB' || seat.half === 0 || seat.role !== 'line';
    // (the half that covers stays where it stood, as a line; the half that has gone holds the new ground)
    if (!moves) return { area: x.from!, role: 'line', purpose: 'hold' };
    return { area: holdArea(seat, x.back && task.fallback ? task.fallback : task.area, task.facing), role: seat.role, purpose: x.phase === 'boundB' && seat.half === 0 && seat.role === 'line' ? 'hold' : 'withdraw' };
  }
  if ((x.phase === 'over' || x.phase === 'stand') && x.prize && !(x.detach && Object.keys(x.detach).length > 0) && seat.kind === 'squad' && (seat.role === 'assault' || seat.role === 'line') && seat.lane < 2) return { area: place(x.prize.pos, x.prize.r), role: 'line', purpose: 'take' };
  // (the engineers of a `take` stay where the group set out until the place is ours: nothing is built on ground that is not)
  if (task.kind === 'take' && seat.role === 'work' && x.prize && x.from) return { area: x.from, ...same };
  // (and those of a `pin` that has no row of fire laid: never on the enemy's ground)
  if (task.kind === 'pin' && seat.role === 'work' && !x.base && x.from) return { area: x.from, ...same };
  // stand, over, held: the holding layout (an attack that is over holds what it took, one that is spent or blocked the ground it has; a withdrawal that is over holds where it went)
  if (task.kind === 'pin' && x.base) {
    if (seat.role === 'base') return { area: laneArea(x.base, task.facing, seat.lane, seat.of, 0, GROUP_EXEC.areaMaxM), ...same };
    return { area: back(x.base, x.dir ?? task.facing, seat.kind === 'indirect' ? GROUP_EXEC.backStepM : GROUP_EXEC.rearBackM, GROUP_EXEC.areaMaxM), ...same };
  }
  // (detachments: the reserve hunts what has slipped through; the depth mans the towns and works inside the area)
  if (x.phase === 'stand' && x.hunt && seat.role === 'reserve' && (seat.kind === 'squad' || seat.kind === 'tank')) return { area: place(x.hunt, GROUP_EXEC.areaMinM), role: 'reserve', purpose: 'take' };
  if (x.phase === 'stand' && seat.role === 'depth' && seat.kind === 'squad' && x.posts && x.posts[seat.lane]) return { area: place(x.posts[seat.lane].pos, Math.min(x.posts[seat.lane].r, GROUP_EXEC.areaMaxM)), role: 'depth', purpose: 'hold' };
  // (a group too small to have a depth: its reserve squad stands on the first of them, the command post before a town)
  if (x.phase === 'stand' && seat.role === 'reserve' && seat.kind === 'squad' && task.kind !== 'reserve' && x.posts?.[0] && !seatsOf(x).some(([, s]) => s.role === 'depth' && s.kind === 'squad')) return { area: place(x.posts[0].pos, Math.min(x.posts[0].r, GROUP_EXEC.areaMaxM)), ...same };
  // (… nor a reserve: where a place is held and not a line, its first squad stands on it. Four that ringed the command post left it empty)
  if (x.phase === 'stand' && seat.role === 'line' && seat.kind === 'squad' && seat.lane === 0 && task.kind === 'hold' && lengthOf(task.area) < 1 && x.posts?.[0] && !seatsOf(x).some(([, s]) => (s.role === 'depth' || s.role === 'reserve') && s.kind === 'squad')) return { area: place(x.posts[0].pos, Math.min(x.posts[0].r, GROUP_EXEC.areaMaxM)), ...same };
  if (task.kind === 'reserve' || task.kind === 'support') return { area: { ...task.area, depthM: Math.max(task.area.depthM, GROUP_EXEC.areaMinM) }, ...same };
  const over = x.phase === 'over' || x.phase === 'held';
  const ground = x.back && task.fallback ? task.fallback : (x.phase === 'held' || task.kind === 'raid') && x.from ? x.from : x.phase === 'over' && x.won ? x.won : task.area;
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

/**
 * A sensor, not state: how many unit tasks were written, by cause. `phase`: the group went to its next phase; `muster`: a
 * loss or an arrival moved a seat; `event`: a way point, the ground, a base that follows, a lane's second taking over, an aim,
 * a hunt. Then whether the seat's role or purpose changed or only its area, and the role.
 */
export const EXEC_STATS: Record<string, number> = {};

/** Write the members' tasks for the phase the group is in. Only what differs is touched (and counts as a change). */
function issue(view: ExecView, g: BattleGroup, x: GroupExec, cause = 'event'): void {
  const task = g.task!;
  const reach = Math.max(0, ...seatsOf(x).filter(([, s]) => s.kind === 'indirect').map(([id]) => view.member(id)?.rangeM ?? 0));
  const going = (task.kind === 'attack' || task.kind === 'exploit') && (x.phase === 'gather' || x.phase === 'assault');
  if (!going) delete x.stay;
  for (const [id, seat] of seatsOf(x)) {
    if (going && seat.kind === 'indirect') {
      const m = view.member(id);
      const from = x.stay?.[id] ?? m?.pos;
      if (m && from && m.rangeM > 0 && dist(from, mid(targetOf(x, task))) <= m.rangeM) (x.stay ??= {})[id] ??= { ...from };
      else if (x.stay) delete x.stay[id];
    }
    const old = view.order(id);
    const p = MARCHING.has(x.phase) ? view.member(id)?.pos : undefined;
    const ahead = !!p && dist(p, x.legs[x.leg]) > GROUP_EXEC.legR && pastLeg(x, p);
    const want = areaFor(seat, task, x, reach, x.aims?.[id], x.detach?.[id] ?? x.guards?.[id], x.stay?.[id], x.look?.id === id ? x.look.at : undefined, ahead ? p : undefined);
    if (ahead && old?.groupId === g.id && old.purpose === 'move' && inArea(p, old.area)) want.area = old.area;
    // (a seat of a line along the edge may lie near it; one beyond it is off by more than an area's depth)
    want.area = laid(view, want.area, GROUP_EXEC.areaMaxM);
    // (the width a squad deploys and digs over: its lane of the line it holds)
    const wide = seat.kind === 'squad' && want.purpose === 'hold' && (want.role === 'line' || want.role === 'depth') && lengthOf(want.area) >= 1 ? Math.round(lengthOf(want.area)) : undefined;
    if (old && old.groupId === g.id && old.role === want.role && old.purpose === want.purpose && old.facing === task.facing && old.frontageM === wide && sameArea(old.area, want.area)) continue;
    const key = `${cause}/${!old || old.groupId !== g.id ? 'first' : old.role === want.role && old.purpose === want.purpose ? 'area' : 'role'}/${want.role}`;
    EXEC_STATS[key] = (EXEC_STATS[key] ?? 0) + 1;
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
  // (every stretch of the way is asked for its river crossing: a way given by the order keeps its staging points)
  const way: V2[] = [from];
  const fords: V2[] = [];
  for (const p of [...via, to]) { const c = view.crossing(way[way.length - 1], p); if (c) { way.push(c.near, c.far); fords.push(c.near, c.far); } way.push(p); }
  for (let i = 1; i < way.length; i++) {
    const d = dist(way[i - 1], way[i]);
    const n = Math.max(1, Math.ceil(d / GROUP_EXEC.legM));
    for (let k = 1; k <= n; k++) pts.push({ x: way[i - 1].x + ((way[i].x - way[i - 1].x) * k) / n, z: way[i - 1].z + ((way[i].z - way[i - 1].z) * k) / n });
  }
  // (a place nobody can gather round, beyond the edge of the map or on a cliff, is never reached, and the march stood before it for the rest of the war: the
  // base of an attack along the edge lay 260 m outside. The two points of a crossing stay where they are: moved, they could come to lie on the wrong bank)
  return view.ground ? pts.map((p) => (fords.some((q) => dist(p, q) < 1) ? p : view.ground!(p))) : pts;
}

/**
 * Is a member at the leg's place, or past it (nearer to the next one than that place is)? Who is ahead is not called back: a march planned anew
 * from the middle of the body sent its foremost squads back to a point behind them, and forward again a minute later.
 */
const MARCHING: ReadonlySet<Phase> = new Set<Phase>(['march', 'approach', 'return']);
const pastLeg = (x: GroupExec, p: V2): boolean => { const next = x.legs[x.leg + 1]; return !!next && dist(p, next) < dist(x.legs[x.leg], next) && offStretch(p, { a: x.legs[x.leg], b: next, depthM: 0 }) <= GROUP_EXEC.marchM / 2; };
const atLeg = (x: GroupExec, p: V2): boolean => dist(p, x.legs[x.leg]) <= GROUP_EXEC.legR || pastLeg(x, p);

/** The way home of a raid: the points it came by, those it has passed, backwards. */
function homeBy(task: GroupTask, from: V2): V2[] {
  const way = [...(task.axis ?? [])];
  if (way.length < 2) return [];
  let i = 0;
  for (let k = 1; k < way.length; k++) if (dist(way[k], from) < dist(way[i], from)) i = k;
  return way.slice(0, i).reverse();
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
  const body = members.filter((m) => x.with![m.id]);
  x.assault0 = seatsOf(x).filter(([id, s]) => s.role === 'assault' && x.with![id]).length;
  const centre = centreOf(body) ?? centreOf(members) ?? g.centre;
  // (a group that has taken its objective and is sent on: it goes on from the ground it holds)
  const rolling = !!old && old.taskId !== task.id && old.kind !== undefined && GOING.has(old.kind) && (old.phase === 'over' || (old.phase === 'held' && old.why !== 'reason.group.losses')) && !old.back;
  // (held, blocked or outmatched in front of the enemy, and given an attack again: it goes from where it stands, it does not march back to assemble)
  if (GOING.has(task.kind) || task.kind === 'pin') {
    const obj = mid(task.area);
    const start = task.axis?.[0] ?? { x: obj.x - Math.cos(task.facing) * GROUP_EXEC.assemblyM, z: obj.z - Math.sin(task.facing) * GROUP_EXEC.assemblyM };
    // (gather out of the enemy's fire: back along the way it came until nothing known stands within reach)
    // (a start line on the objective itself, as a pin may have: no direction is invented, it faces as the task does)
    // (BACK IS BACK ALONG ITS FIRST LEG: on an axis with a bend the line to the objective runs along the front, and the assembly was laid 600 m beside the entry)
    const next = (task.axis?.length ?? 0) > 2 && dist(start, task.axis![1]) >= 1 ? task.axis![1] : obj;
    const dir = dist(start, next) < 1 ? task.facing : Math.atan2(next.z - start.z, next.x - start.x);
    // (a later echelon gathers behind the one before it: an assembly's width and a gap per step, so they never share one)
    let asm = back(place(start, GROUP_EXEC.areaMaxM), dir, (task.echelon ?? 0) * 3 * GROUP_EXEC.areaMaxM, GROUP_EXEC.areaMaxM);
    for (let k = 0; k < GROUP_EXEC.backSteps && view.enemyOn(g.owner, asm, GROUP_EXEC.enemyClearM) > 0; k++) asm = back(asm, dir, GROUP_EXEC.backStepM, GROUP_EXEC.areaMaxM);
    // (stepped back beside the map's edge it may lie beyond it: nobody could ever gather there)
    if (view.ground) asm = place(view.ground(mid(asm)), GROUP_EXEC.areaMaxM);
    // (all of this only for a group that stands ON ITS WAY, within a march's reach of the axis as it is drawn: one that stands beside a wide
    // hook, nearer to the objective as the crow flies, goes to the entry first)
    const wayPts = [start, ...(task.axis ?? []).slice(1, -1), obj];
    const onWay = wayPts.slice(1).some((p, i) => offStretch(centre, { a: wayPts[i], b: p, depthM: 0 }) <= GROUP_EXEC.marchM);
    // (a group that stands beyond its start line gathers where it stands: it does not go back to go forward)
    if (!onWay) { /* to the entry */ } else if ((task.echelon ?? 0) === 0 && dist(centre, obj) < dist(start, obj)) asm = place(centre, GROUP_EXEC.areaMaxM);
    // (nor is an assembly ever laid behind the body: stepping back out of the enemy's reach is for a group that has not come up yet)
    else if ((task.echelon ?? 0) === 0 && (centre.x - mid(asm).x) * Math.cos(dir) + (centre.z - mid(asm).z) * Math.sin(dir) > 0 && (rolling || view.enemyOn(g.owner, place(centre, GROUP_EXEC.areaMaxM), GROUP_EXEC.enemyClearM) <= 0)) asm = place(centre, GROUP_EXEC.areaMaxM);
    // (a later echelon that stands at or behind the start line, out of the enemy's reach, gathers where it stands: it does not walk back to wait)
    if (onWay && (task.echelon ?? 0) > 0 && (centre.x - start.x) * Math.cos(dir) + (centre.z - start.z) * Math.sin(dir) <= GROUP_EXEC.areaMaxM && view.enemyOn(g.owner, place(centre, GROUP_EXEC.areaMaxM), GROUP_EXEC.enemyClearM) <= 0) asm = place(centre, GROUP_EXEC.areaMaxM);
    // NOBODY WALKS BACK TO BEGIN: a group assembles where it stands or nearer to the enemy, never further back, whatever its echelon and
    // also in the enemy's reach (there its members take the cover of the place, as they do in any area they stand by in)
    if (onWay && EXEC_RULES.noWalkBack && (centre.x - mid(asm).x) * Math.cos(dir) + (centre.z - mid(asm).z) * Math.sin(dir) > 0) asm = place(centre, GROUP_EXEC.areaMaxM);
    if (task.kind === 'attack' || task.kind === 'exploit') x.assembly = asm;
    if (task.kind === 'raid') { x.home = { ...centre }; x.from = place(centre, GROUP_EXEC.areaMaxM); }
    x.sweep = (task.kind === 'attack' || task.kind === 'exploit' || task.kind === 'breakout') && !isThrough(task);
    x.dir = dir;
    x.start = mid(asm);
    x.origin = { ...x.start };
    if (isThrough(task)) {
      // the way: the axis as it is drawn, bends and all, and through the depth of the objective to its far edge (a place: its middle)
      const inner = (task.axis ?? []).slice(1, -1).map((p) => ({ ...p }));
      const last = inner.length > 0 ? inner[inner.length - 1] : x.start;
      const d2 = dist(last, obj) < 1 ? task.facing : Math.atan2(obj.z - last.z, obj.x - last.x);
      const end = lengthOf(task.area) >= 1 ? { x: obj.x + Math.cos(d2) * task.area.depthM, z: obj.z + Math.sin(d2) * task.area.depthM } : obj;
      x.way = [...inner, end];
      x.wp = 0;
      // (points the body has PASSED are not gone back to: it was at the point on this task (the count is kept over a revision), or it stands
      // on the stretch beyond it, within its strip of the axis. A point that only lies behind by projection is not passed: a group in the
      // middle of the front with an axis round the flank starts at its first point)
      if (keep && old!.way && old!.way.length === x.way.length && old!.wp) { x.wp = Math.min(old!.wp, x.way.length - 1); if (x.wp > 0) x.start = x.way[x.wp - 1]; }
      for (let i = x.way.length - 2; i >= x.wp; i--) if (offStretch(centre, { a: x.way[i], b: x.way[i + 1], depthM: 0 }) <= GROUP_EXEC.areaMaxM) { x.start = x.way[i]; x.wp = i + 1; break; }
      x.dir = legDir(task, x);
      x.front = frontAt(task, x);
    }
    // (the base of fire is laid on the enemy that stands on the way, when one is known, else on the objective)
    x.ground = task.kind === 'pin' ? null : groundFor(view, g, task, x);
    layBase(view, g, task, x);
  }
  // (the strength it is judged against is the most it ever had: it survives every task, the one it mends under as well)
  x.seats0 = Math.max(old?.seats0 ?? 0, seatsOf(x).length);
  // (given its attack again after it reported outmatched: it was committed at the odds it reported, and is outmatched anew only under those)
  if (rolling && old!.phase === 'held' && old!.why === 'reason.group.outmatched' && old!.odds !== undefined) x.odds0 = old!.odds;
  if (rolling) x.baseUp = true;
  // (a new revision of the same task: what the base and the lookout have done is done)
  if (keep) { if (old!.acted) x.acted = old!.acted; if (old!.look) x.look = old!.look; if (old!.looked) x.looked = true; if (old!.baseUp !== undefined) x.baseUp = old!.baseUp; }
  // (who is out for a place finishes it, whatever the group is told next)
  if (old?.detach) { x.detach = {}; for (const k of Object.keys(old.detach)) if (x.seats[Number(k)]) x.detach[Number(k)] = old.detach[Number(k)]; }
  x.line0 = keep && old!.line0 !== undefined ? old!.line0 : seatsOf(x).filter(([, s]) => s.role === 'line').length;
  if (task.kind === 'withdraw' || task.kind === 'take' || task.kind === 'pin') x.from = place(centre, GROUP_EXEC.areaMaxM);
  if (ANSWERS.has(task.kind)) x.posts = (view.sites?.(g.owner, task.area) ?? []).map((p) => ({ pos: { ...p.pos }, r: p.r }));
  // (a group already inside its ground does not march; a withdrawal goes by bounds, never as a column)
  const to = beginsAt(x, task);
  const far = dist(centre, to) > GROUP_EXEC.marchM && !inArea(centre, task.area);
  // (nor do guns march as a body: a battery's gun needs nobody beside it on the road, and a new one from the capital would hold up those near the place)
  if (far && task.kind !== 'withdraw' && task.kind !== 'breakout' && task.kind !== 'support') {
    x.phase = 'march';
    // (THE WAY THE ORDER NAMES: a group whose task begins on its ground (a block, a hold ...) marches there by the points of its axis, the
    // entry first, not straight across; points it has passed already are left out, so a new revision does not send it back)
    let via: V2[] = [];
    if (!x.assembly && task.axis && task.axis.length >= 2) {
      via = task.axis.filter((p, i) => i < task.axis!.length - 1 || dist(p, to) > GROUP_EXEC.legR).map((p) => ({ ...(view.ground?.(p) ?? p) })); // (as the legs are laid, or none of them is known as passed)
      // (passed: as for the way of an attack, on the stretch beyond the point and within a strip of the axis; or marched past on this task)
      if (keep && old!.phase === 'march' && old!.legs.length > 0) { const done = new Set(old!.legs.slice(0, old!.leg).map((q) => `${Math.round(q.x)},${Math.round(q.z)}`)); while (via.length > 0 && done.has(`${Math.round(via[0].x)},${Math.round(via[0].z)}`)) via.shift(); }
      for (let i = via.length - 1; i >= 0; i--) if (offStretch(centre, { a: via[i], b: via[i + 1] ?? to, depthM: 0 }) <= GROUP_EXEC.areaMaxM) { via = via.slice(i + 1); break; }
    }
    x.legs = legsOf(view, centre, to, via);
  } else x.phase = first(task);
  // (a new revision of the same task does not send a group that has started back to gather, nor a group that fell back forward again)
  if (keep && GOING.has(task.kind) && (old!.phase === 'assault' || old!.phase === 'approach' || old!.phase === 'held' || old!.phase === 'over')) { x.phase = 'assault'; x.assembly = old!.assembly; }
  else if (keep && old!.phase === 'gather' && task.kind === 'attack') { x.phase = 'gather'; x.assembly = old!.assembly; x.gathered = old!.gathered; }
  // (sent on: it does not gather again, unless it is told to wait)
  else if (rolling && (task.kind === 'attack' || task.kind === 'exploit') && task.go !== false && x.phase === 'gather') x.phase = 'assault';
  // (fallen back, and the task still names the ground it left: it stays back. A NEW area is the new position: it stands there, and may go back from there once)
  if (old && old.taskId === task.id && old.back && task.fallback && (!old.backArea || sameArea(old.backArea, task.area))) { x.back = true; x.backArea = old.backArea; x.phase = 'over'; x.from = old.from; }
  return x;
}

const first = (task: GroupTask): Phase => (task.kind === 'attack' || task.kind === 'exploit' ? 'gather' : task.kind === 'breakout' || task.kind === 'raid' ? 'assault' : task.kind === 'withdraw' ? 'boundA' : 'stand');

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
  let planned = false;
  // (the plan may change the kind in place, same id and revision, between hold / screen / pin: that is dealt anew as well)
  if (!x || x.taskId !== task.id || x.revision !== task.revision || (x.kind !== undefined && x.kind !== task.kind)) {
    const was = x;
    x = plan(view, g, x, members);
    if (was && was.seats !== x.seats) for (const [id] of seatsOf(was)) if (!x.seats[id] && view.order(id)?.groupId === g.id) view.setOrder(id, undefined);
    g.exec = x;
    fresh = true;
    planned = true;
  }
  const mustered = muster(view, g, task, x, members);
  const allIds = seatsOf(x).map(([id]) => id);
  // (who has reached the body since: a member joins when it has stood once on the ground its task names — the leg, the
  // assembly, its seat — not by being near: a replacement that never left the muster would hold the body back)
  const wth = (x.with ??= {});
  let fresh0 = false;
  let c = centreOf(members.filter((m) => wth[m.id] && !x!.detach?.[m.id]));
  for (const m of members) if (!wth[m.id] && (!c || inArea(m.pos, view.order(m.id)?.area ?? task.area))) wth[m.id] = true;
  for (const k of Object.keys(wth)) if (!x.seats[Number(k)]) delete wth[Number(k)];
  // (and who has left it: a member more than a march's reach from the body and off its own ground is a straggler; nobody waits for it, and it does not pull the centre)
  if (c) for (const m of members) if (wth[m.id] && !x.detach?.[m.id] && dist(m.pos, c) > GROUP_EXEC.marchM && !inArea(m.pos, view.order(m.id)?.area ?? task.area) && Object.keys(wth).length > 1) delete wth[m.id];
  // (and who is waited for: a member outside its ground that is not under way to it is not. A fact of this moment, so the rate of the looks does not matter)
  const lags = new Set<number>();
  for (const m of members) {
    const o = view.order(m.id);
    if (o && m.coming === false && !inArea(m.pos, o.area)) lags.add(m.id);
  }
  // DETACHMENTS TO PLACES: a group that stands (or has taken its objective) sends one squad to every undefended place on its ground that
  // is not its own; the squad comes back when the place is. Such a member is not missed: the body is judged, and marches, without it.
  {
    const det = (x.detach ??= {});
    // (who takes places or holds ground sends them at the look the task comes, from where they stand; an attack only once it has its objective)
    const settled = x.phase === 'stand' || x.phase === 'over' || ((task.kind === 'take' || ANSWERS.has(task.kind)) && x.phase !== 'return');
    // (who is to go aboard keeps together at the quay: landing.ts)
    const embarks = g.sea !== undefined && (g.sea.stage === 'port' || g.sea.stage === 'gather');
    const open = settled && !embarks && view.prizes ? view.prizes(g.owner, x.back && task.fallback ? task.fallback : task.area) : null;
    const same = (p: V2, q: V2): boolean => dist(p, q) < 1;
    for (const k of Object.keys(det)) {
      const id = Number(k);
      const m = view.member(id);
      // (back: the place is ours, or more than the squad itself defends it: an equal or less is its small fight; or the squad is gone or broken)
      const still = view.prizes ? view.prizes(g.owner, place(det[id].pos, det[id].r), true).some((p) => same(p.pos, det[id].pos)) && view.enemyOn(g.owner, place(det[id].pos, det[id].r), GROUP_EXEC.areaMaxM) <= (m?.value ?? 1) : false;
      if (embarks || !x.seats[id] || !m || !m.fit || !still) { delete det[id]; fresh0 = true; }
    }
    if (open) {
      const squads = allIds.filter((id) => { const sx = x!.seats[id]; const m = view.member(id); return sx.kind === 'squad' && !!m && m.fit && !m.stuck; });
      // (the depth and the reserve first; of a line never more than half, unless taking places is the task)
      const rank = (id: number): number => (x!.seats[id].role === 'depth' ? 0 : x!.seats[id].role === 'reserve' ? 1 : 2);
      const forward = (id: number): boolean => x!.seats[id]?.role === 'line' || x!.seats[id]?.role === 'assault';
      const lineAll = allIds.filter((id) => x!.seats[id].kind === 'squad' && forward(id)).length;
      for (const p of open) {
        if (Object.keys(det).some((k) => same(det[Number(k)].pos, p.pos))) continue;
        const lineOut = Object.keys(det).filter((k) => forward(Number(k))).length;
        // (a look at far ground is a light tank's when the group has one)
        const light = p.fast ? allIds.filter((id) => { const m = view.member(id); return !!m && m.fit && m.raids && !det[id]; }) : [];
        const free = light.length > 0 ? light : squads.filter((id) => !det[id] && (rank(id) < 2 || task.kind === 'take' || (lineOut + 1) * 2 <= lineAll));
        if (free.length === 0) break;
        const id = free.reduce((best, q) => { const a = view.member(q)!; const b = view.member(best)!; return rank(q) < rank(best) || (rank(q) === rank(best) && dist(a.pos, p.pos) < dist(b.pos, p.pos)) ? q : best; });
        det[id] = { pos: { ...p.pos }, r: p.r };
        fresh0 = true;
      }
    }
  }
  // THE ENEMY IN THE CIRCLE OF A POST on the group's ground (its command post, a town): the nearest squads go in, in every phase, as many as
  // outweigh him there and never more than half. The line fights on without them. It ends when nobody known of his stands in the circle.
  // (Only the layout of a group in place manned a post: one still in its fight on the way in shot from 100 m while two squads stood 22 s in the
  // circle where 30 s win the war)
  {
    const guards = (x.guards ??= {});
    const hot = ANSWERS.has(task.kind) && !x.back && c ? (x.posts ?? []).filter((p) => dist(c!, p.pos) <= GROUP_EXEC.marchM && view.enemyOn(g.owner, place(p.pos, p.r), 0) > 0) : [];
    for (const k of Object.keys(guards)) {
      const m = view.member(Number(k));
      if (!x.seats[Number(k)] || !m || !m.fit || !hot.some((p) => dist(p.pos, guards[Number(k)].pos) < 1)) { delete guards[Number(k)]; fresh0 = true; }
    }
    const squads = hot.length === 0 ? [] : allIds.filter((id) => { const m = view.member(id); return x!.seats[id].kind === 'squad' && !x!.detach?.[id] && !!m && m.fit && !m.stuck && !m.away; });
    const half = Math.max(1, Math.floor(squads.length / 2));
    for (const p of hot) {
      const foe = view.enemyOn(g.owner, place(p.pos, p.r), 0);
      const on = (id: number): boolean => !!guards[id] && dist(guards[id].pos, p.pos) < 1;
      const near = (id: number): number => dist(view.member(id)!.pos, p.pos);
      const free = squads.filter((id) => !guards[id]).sort((a, b) => near(a) - near(b) || a - b);
      let sent = squads.filter(on).reduce((n, id) => n + (view.member(id)!.value ?? 1), 0);
      while (sent <= foe && free.length > 0 && Object.keys(guards).length < half) {
        const id = free.shift()!;
        guards[id] = { pos: { ...p.pos }, r: p.r };
        sent += view.member(id)!.value ?? 1;
        fresh0 = true;
      }
    }
  }
  const out = { ...x.detach, ...x.guards };
  const withIds = allIds.filter((id) => wth[id] && !out[id] && !view.member(id)?.away);
  const coming = withIds.filter((id) => !lags.has(id));
  // (on the march only: an assault waits for its whole body at the assembly. When most stand, nobody is skipped: a body that stands is judged as a whole)
  const onMarch = x.phase === 'march' || x.phase === 'approach' || x.phase === 'return';
  const ids = onMarch && coming.length * 2 >= withIds.length ? coming : withIds;
  const before = x.phase;
  // (the body's centre is the executor's own; `g.centre` is the register's, of all members)
  c = centreOf(members.filter((m) => wth[m.id] && !out[m.id])) ?? centreOf(members);
  if (fresh0) fresh = true;
  const areaOf = (m: Member): Area => view.order(m.id)?.area ?? task.area;

  // HEAD-ON before the assault: an attack that meets, on its way or at its assembly, more than its side has there holds where it is and
  // says so. (What it meets: within one ground of the body, counted exactly; not what stands beside its road.)
  if ((x.phase === 'march' || x.phase === 'gather' || x.phase === 'approach') && GOING.has(task.kind) && task.kind !== 'raid' && c) {
    const v = bodyOdds(view, g, x, withIds, c);
    x.own = v.own; x.foe = v.foe;
    if (v.foe > v.own && v.own > 0 && task.kind !== 'breakout' && !(task.byPlayer && EXEC_RULES.playerPresses)) {
      x.phase = 'held';
      x.why = 'reason.group.outmatched';
      x.from = place(c, GROUP_EXEC.areaMaxM);
      fresh = true;
    }
  }
  // ---- phases: each step waits for its event
  if (x.phase === 'march' || x.phase === 'approach') {
    while (x.leg < x.legs.length - 1 && bodyIn(view, ids, (m) => atLeg(x!, m.pos))) { x.leg++; fresh = true; }
    const last = x.legs[x.legs.length - 1];
    if (x.leg >= x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, last) <= GROUP_EXEC.legR + (x!.phase === 'march' ? GROUP_EXEC.areaMaxM : 0))) { if (x.phase === 'approach') { x.phase = 'assault'; x.baseUp = true; /* (come up by its legs: it does not walk back to an assembly to wait for its base) */ } else x.phase = first(task); }
  } else if (x.phase === 'return') {
    while (x.leg < x.legs.length - 1 && bodyIn(view, ids, (m) => atLeg(x!, m.pos))) { x.leg++; fresh = true; }
    if (x.leg >= x.legs.length - 1 && bodyIn(view, ids, (m) => dist(m.pos, x!.legs[x!.legs.length - 1]) <= GROUP_EXEC.legR + GROUP_EXEC.areaMaxM)) x.phase = 'over';
  }
  // (a detachment of the reserve hunts what has slipped through, until nothing known stands there)
  if (x.phase === 'stand' && ANSWERS.has(task.kind)) {
    if (x.hunt && view.enemyOn(g.owner, place(x.hunt, GROUP_EXEC.areaMinM), 0) <= 0) { x.hunt = null; fresh = true; }
    if (!x.hunt) { const p = view.intruder?.(g.owner, task.area, task.facing) ?? view.rear?.(g.owner, g.id) ?? null; if (p) { x.hunt = { ...p }; fresh = true; } }
  }
  x.cannot = false;
  if (x.phase === 'stand' && ANSWERS.has(task.kind) && !x.back) {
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
      x.backArea = task.area;
      x.why = lostSeats.length > 0 ? 'reason.group.outweighed' : 'reason.group.turned';
      x.hunt = null;
      x.from = place(c ?? g.centre, GROUP_EXEC.areaMaxM);
      x.phase = 'boundA';
    } else if (!x.hunt && lostSeats.length > 0 && reserveFit) {
      // (the group's own reserve takes one lost seat back; when half the line is gone that is no longer its business)
      x.hunt = { ...mid(view.order(lostSeats[0])!.area) };
      fresh = true;
    } else if (lostSeats.length > 0 && !x.hunt) x.cannot = true;
  }
  const assaultIds = ids.filter((id) => x!.seats[id].role === 'assault');
  // ---- THE BASE OF FIRE: who is in it, whether it can tell how it stands, and whether each weapon counts
  const baseMs = ids.filter((id) => x!.seats[id].role === 'base').map((id) => view.member(id)).filter((m): m is Member => !!m && m.fit && !m.away);
  const told = EXEC_RULES.baseStands && baseMs.length > 0 && baseMs.every((m) => m.set !== undefined);
  // (a weapon driven to ground has given up for this: the attack is not held for it)
  const stands = (m: Member): boolean => m.set === true || m.stuck;
  const seatOf = (m: Member): Area => { const st = x!.seats[m.id]; return laid(view, baseArea(x!.baseOld && st.lane % 2 === 1 ? x!.baseOld : x!.base!, task.facing, x!.dir ?? task.facing, st), GROUP_EXEC.areaMaxM); }; // (as issue() orders it)
  const ahead = x.phase === 'gather' && basesFirst(task) && told && !!view.lookout;
  if (x.phase === 'assault' || ahead) for (const m of baseMs) if (m.reach === true && !x.acted?.[m.id]) (x.acted ??= {})[m.id] = true;
  // BY REACH: it stands and reaches a known enemy, or stands on its seat of the strip, or has given up.
  // BY SIGHT: it has come into action (`acted`: set up with a known enemy in range and sight, also when it stopped to fire before it was on the
  // spot it had chosen), or it has given up: pinned, out of rounds, driven off, or NO SUCH SEAT, nothing known to be seen from its seat. Nobody
  // waits for a weapon that has nothing to fire at; while the group still gathers such a weapon only has to be up on its seat.
  const counts = (m: Member): boolean => m.stuck || m.gaveUp === true
    || (view.sees ? !!x!.acted?.[m.id] || (!sighted(view, x!, task, m.id, mid(seatOf(m))) && (x!.phase !== 'gather' || (inArea(m.pos, seatOf(m)) && (m.set === true || m.reach !== undefined)))) : m.set === true && (m.reach === true || inArea(m.pos, seatOf(m))));
  // ---- WHILE IT GATHERS: the objective is looked at, the base goes up and comes into action. ("Ready" waits for neither: EXEC_RULES.baseFirst)
  if (ahead) {
    if (!x.look && !x.looked) {
      const pool = ids.map((id) => ({ id, s: x!.seats[id], m: view.member(id)! })).filter((q) => q.m && q.m.fit && !q.m.stuck && !q.m.away && q.s.kind === 'squad');
      const rank = (q: { s: Seat; m: Member }): number => (q.m.cls === 'recon' ? 0 : q.s.role === 'reserve' ? 1 : q.s.rank === 1 ? 2 : 3);
      const who = pool.length > 1 ? pool.sort((p, q) => rank(p) - rank(q) || dist(p.m.pos, mid(task.area)) - dist(q.m.pos, mid(task.area)) || p.id - q.id)[0] : undefined;
      const at = who ? view.lookout!(who.id, targetOf(x, task), x.dir ?? task.facing) : null;
      if (who && at) { x.look = { id: who.id, at }; fresh = true; } else x.looked = true;
    }
    if (x.look && !x.looked) {
      const m = view.member(x.look.id);
      if (!m || !x.seats[x.look.id] || !m.fit || m.stuck || m.away || m.gaveUp || m.contact || (m.set === true && inArea(m.pos, place(x.look.at, GROUP_EXEC.areaMinM)))) {
        x.looked = true;
        // (now it is known where he stands: the strip is laid by it, once)
        x.ground = groundFor(view, g, task, x);
        layBase(view, g, task, x);
        fresh = true;
      }
    }
    x.baseLaid = true;
    if (x.baseUp === undefined) x.baseUp = false;
    if (x.baseUp === false && x.looked && baseMs.every(counts)) { x.baseUp = true; fresh = true; }
  }
  const forward = (id: number): boolean => ahead && (x!.seats[id].role === 'base' || x!.look?.id === id);
  // (WHO HAS GATHERED HAS GATHERED: under fire at the assembly one man of the count breaks, another rallies, a third takes cover a few steps
  // outside, and the report went to and fro 21 times in 133 s while the attack waited for all to be ready at one look. It falls when most of the
  // body is no longer there)
  const toGather = x.phase === 'gather' ? ids.filter((id) => !x!.stay?.[id] && !forward(id)) /* (a mortar that fires from where it is is not waited for) */ : [];
  const atAssembly = (m: Member): boolean => inArea(m.pos, x!.assembly!);
  const most = (): boolean => { const ms = toGather.map((id) => view.member(id)).filter((m): m is Member => !!m && m.fit); return ms.filter(atAssembly).length * 2 > ms.length; };
  const gathered = x.phase === 'gather' && (bodyIn(view, toGather, atAssembly) || (x.gathered === true && most()));
  x.gathered = gathered;
  if (x.phase === 'gather') {
    // start (contracts.GroupTask.go): `go` undefined: as soon as it is ready; `go` false: when the force plan sets it
    if (task.go || (gathered && task.go === undefined)) {
      // (a later echelon goes up the axis as a body, through the ground the echelon before it holds, to its own base of fire)
      const up = (task.echelon ?? 0) > 0 && x.base ? legsOf(view, c ?? g.centre, mid(x.base), (task.axis ?? []).slice(1, -1)) : [];
      if (up.length > 1) { x.phase = 'approach'; x.legs = up; x.leg = 0; } else x.phase = 'assault';
    }
  }
  const stuck = (list: readonly number[]): boolean => { const ms = list.map((id) => view.member(id)).filter((m): m is Member => !!m); return ms.length > 0 && ms.filter((m) => !m.fit || m.stuck).length * 2 >= ms.length; };
  let footStopped: string | null = null;
  // THE PLAYER'S ORDER STANDS WHEN HIS GROUP HAS STOPPED FOR ITS LOSSES: it waits where it is, says for what, and goes on by itself when what
  // stopped it is over (half its assault and half its seats are filled again) and it is not the weaker against what is known before it.
  // (The plan's own groups are given their next task by the plan.)
  x.waitsFor = undefined;
  if (x.phase === 'held' && task.byPlayer && GOING.has(task.kind) && x.why === 'reason.group.losses') {
    const v = stripOdds(view, g, task, x, assaultIds, c ?? g.centre);
    x.own = v.own; x.foe = v.foe;
    if (assaultIds.length * 2 < x.assault0 || allIds.length * 2 < (x.seats0 ?? 0)) x.waitsFor = 'men';
    else if (v.foe > v.own) x.waitsFor = 'odds';
    else {
      x.phase = 'assault';
      x.why = '';
      x.stuckD = null; x.wasStuck = false; x.committed = false; x.odds0 = undefined;
      fresh = true;
    }
  }
  // (STOPPED AS THE WEAKER: the scale before it is read on, so that the plan can see it turn: what it met, and of an assault
  // what faces its lanes as well, the worse of the two. It goes on only by the plan's word)
  if (x.phase === 'held' && !task.byPlayer && GOING.has(task.kind) && x.why === 'reason.group.outmatched') {
    const at = c ?? g.centre;
    const v = [bodyOdds(view, g, x, withIds, at), ...(x.odds === undefined ? [] : [stripOdds(view, g, task, x, assaultIds, x.from ? mid(x.from) : at)])].reduce((p, q) => (q.own * p.foe < p.own * q.foe ? q : p));
    x.own = v.own; x.foe = v.foe;
  }
  let onGround = false;
  if (x.phase === 'assault') {
    if (assaultIds.length > x.assault0) x.assault0 = assaultIds.length; // (recruits that reached it)
    const lost = (x.assault0 > 0 && assaultIds.length * 2 < x.assault0) || ((x.seats0 ?? 0) > 0 && allIds.length * 2 < x.seats0!);
    const through = !!x.way && !!x.front;
    const body = assaultIds.length > 0 ? assaultIds : ids;
    // enemy met before the objective: base and lanes are laid on him; when that ground is clear, on the next, or on the objective
    if (view.enemyNearest) {
      const n = groundFor(view, g, task, x);
      const cleared = !!x.ground && nobodyOn(view, g.owner, x.ground);
      const nearer = !!n && (!x.ground || (!!x.start && dist(x.start, mid(n)) + x.ground.depthM < dist(x.start, mid(x.ground))));
      if (cleared || nearer) {
        x.ground = n;
        if (!through && !x.sweep) { x.aims = {}; x.aimFoe = {}; x.stuckD = null; }
        layBase(view, g, task, x, centreOf(assaultIds.map((id) => view.member(id)).filter((m): m is Member => !!m)));
        x.baseLaid = true;
        fresh = true; // (the ground changed: headway is counted anew, unless it goes through)
      }
    }
    // the base follows the lanes: laid behind them when the assault begins, and again whenever they have gone on
    const ac = centreOf(assaultIds.map((id) => view.member(id)).filter((m): m is Member => !!m));
    // (in steps of an area's width, so a weapon is not told to move every second)
    // BY EVENT where the weapons tell it: the lanes go when the base STANDS (every weapon set up and settled on the strip, or unable to get
    // there); after that the strip moves only when none of its standing weapons has an enemy in range and sight any more, and one half at
    // a time: the odd seats fire from the old strip until the even ones stand on the new.
    if (ac && x.base) {
      const was = x.base;
      const first = !x.baseLaid;
      if (first || !told) {
        layBase(view, g, task, x, ac);
        if (first || dist(mid(was), mid(x.base)) >= GROUP_EXEC.areaMaxM) { x.baseLaid = true; fresh = true; } else x.base = was;
        // (an attack given on the move, from where it stands, does not stop to wait for its base)
        if (first && x.baseUp === undefined) x.baseUp = !told;
      } else {
        if (x.baseUp === false && baseMs.every(counts)) { x.baseUp = true; fresh = true; }
        if (x.baseOld && baseMs.filter((m) => x!.seats[m.id].lane % 2 === 0).every(stands)) { delete x.baseOld; fresh = true; }
        if (x.baseUp !== false && !x.baseOld && baseMs.every(stands) && !baseMs.some((m) => m.reach !== false)) {
          layBase(view, g, task, x, ac);
          if (dist(mid(was), mid(x.base)) >= GROUP_EXEC.areaMaxM) { x.baseOld = was; fresh = true; } else x.base = was;
        }
      }
    } else if (x.baseUp === false) x.baseUp = true;
    // TANKS AND FOOT OF ONE ECHELON GO TOGETHER: more than half of the foot is a ground's depth behind the tanks on their way: they stay on
    // the ground they have; it is up with them (a seat's depth): they go on. The foot waits for nobody. Is the foot stopped, they
    // say so too (the plan judges an echelon that is stopped as a whole), until it goes on.
    if (through && ac && g.kind === 'armour') {
      const foot = view.foot?.(g) ?? null;
      const dir = x.dir ?? task.facing;
      const on = (p: V2, q: V2): number => (p.x - q.x) * Math.cos(dir) + (p.z - q.z) * Math.sin(dir);
      const up = (q: V2, m: number): boolean => foot!.at.filter((p) => on(p, q) >= -m).length * 2 >= foot!.at.length;
      if (x.waits && (!foot || (foot.at.length > 0 && up(x.waits, GROUP_EXEC.areaMinM)))) { x.waits = null; fresh = true; }
      else if (!x.waits && foot && !up(ac, GROUP_EXEC.areaMaxM)) { x.waits = { ...ac }; fresh = true; }
      footStopped = x.waits ? foot?.stopped ?? null : null;
    } else if (x.waits) { x.waits = null; fresh = true; }
    let reached = false;
    if (through) {
      const lead = assaultIds.filter((id) => x!.seats[id].kind === 'squad');
      // a lane's second takes over from its first when the first is driven to ground or gone
      for (let lane = 0; lane < Math.max(0, ...lead.map((id) => x!.seats[id].of)); lane++) {
        const inLane = lead.filter((id) => x!.seats[id].lane === lane);
        const ok = (id: number | undefined): boolean => { const m = id === undefined ? null : view.member(id); return !!m && m.fit && !m.stuck; };
        const r0 = inLane.find((id) => !x!.seats[id].rank);
        const r1 = inLane.find((id) => x!.seats[id].rank === 1);
        if (r1 !== undefined && ok(r1) && !ok(r0)) { x.seats[r1] = { ...x.seats[r1], rank: 0 }; if (r0 !== undefined) x.seats[r0] = { ...x.seats[r0], rank: 1 }; fresh = true; }
      }
      // the foremost lanes are through the ground they went for: on to the next point of the way; through the last, the attack is over
      const rank0 = assaultIds.filter((id) => !x!.seats[id].rank);
      const fore = rank0.map((id) => view.member(id)).filter((m): m is Member => !!m && m.fit && !m.away);
      const p = x.way![x.wp!];
      const dir = x.dir ?? task.facing;
      const past = fore.filter((m) => (m.pos.x - p.x) * Math.cos(dir) + (m.pos.z - p.z) * Math.sin(dir) >= -GROUP_EXEC.areaMinM && offStretch(m.pos, x!.front!) <= GROUP_EXEC.areaMaxM).length;
      if (fore.length > 0 && past * 2 >= fore.length) {
        if (x.wp! < x.way!.length - 1) {
          x.start = p;
          x.wp!++;
          x.dir = legDir(task, x);
          x.front = frontAt(task, x);
          x.stuckD = null;
          fresh = true;
        } else reached = true;
      }
      // the group's own reserve clears behind the lanes: the nearest known enemy in the corridor they have passed
      if (view.enemyNearest && ac && x.origin) {
        if (x.hunt && view.enemyOn(g.owner, place(x.hunt, GROUP_EXEC.areaMinM), 0) <= 0) { x.hunt = null; fresh = true; }
        const rid = ids.find((id) => x!.seats[id].role === 'reserve' && x!.seats[id].kind === 'squad');
        const rm = rid === undefined ? null : view.member(rid);
        if (!x.hunt && rm && rm.fit) {
          const q = view.enemyNearest(g.owner, rm.pos, { a: x.origin, b: ac, depthM: Math.max(lengthOf(x.front!) / 2, GROUP_EXEC.areaMaxM) }, 0);
          if (q && (q.x - ac.x) * Math.cos(dir) + (q.z - ac.z) * Math.sin(dir) < 0) { x.hunt = { ...q }; fresh = true; }
        }
      }
    }
    const tgt = through ? x.front! : targetOf(x, task);
    const there = through ? reached : (x.sweep || !x.ground) && bodyIn(view, body, (m) => inArea(m.pos, task.area));
    onGround = (through || x.sweep || !x.ground) && bodyIn(view, body, (m) => inArea(m.pos, task.area));
    // lane clear: a seat that stands in its lane with no enemy left there helps where the enemy still fights; its aim falls when that ground is clear
    if (x.sweep && view.enemiesOn) {
      // the sweep: every known enemy on the area is an objective, the nearest first, one lane each, then the others join the nearest
      const aims = (x.aims ??= {});
      const foes = view.enemiesOn(g.owner, task.area);
      const at = (p: V2, q: V2): boolean => dist(p, q) <= GROUP_EXEC.areaMinM;
      // (AN AIM STANDS UNTIL SOMEBODY HAS BEEN THERE: an enemy lost from sight on the way is looked for where he was last seen. He came and went from sight
      // every second, and with every second the squad had another goal)
      // (one who is dead, or is seen somewhere else, is not looked for there; nor is one whom the squad cannot get to)
      const aimFoe = (x.aimFoe ??= {});
      for (const k of Object.keys(aims).map(Number)) {
        const m = view.member(k);
        const foe = aimFoe[k] === undefined ? null : view.whereIs?.(g.owner, aimFoe[k]) ?? null;
        const gone = foe === 'dead' || (foe !== null && !at(foe, aims[k]));
        if (!assaultIds.includes(k) || !m || (foe === null && m.gaveUp) || gone || (at(m.pos, aims[k]) && !foes.some((f) => at(f, aims[k])))) { delete aims[k]; delete aimFoe[k]; fresh = true; }
      }
      for (const id of assaultIds) {
        const m = view.member(id);
        if (aims[id] || !m || !m.fit) continue;
        const free = foes.filter((f) => !Object.keys(aims).some((k) => at(f, aims[Number(k)])));
        // (more squads than enemies: the rest go with the nearest one, so that the whole group hunts and none waits on the line)
        if (free.length === 0 && foes.length > 0) free.push(...foes);
        if (free.length === 0) break;
        const f = free.reduce((best, q) => (dist(q, m.pos) < dist(best, m.pos) ? q : best));
        aims[id] = { x: f.x, z: f.z };
        if (f.id !== undefined) aimFoe[id] = f.id;
        fresh = true;
      }
    } else if (view.enemyNearest && !through) {
      const aims = (x.aims ??= {});
      for (const id of assaultIds) {
        const m = view.member(id);
        if (!m) continue;
        const s = x.seats[id];
        const lane = laneArea(tgt, task.facing, s.lane, s.of, 0, task.area.depthM);
        if (aims[id]) { if (view.enemyOn(g.owner, place(aims[id], GROUP_EXEC.areaMinM), 0) <= 0) { delete aims[id]; fresh = true; } else continue; }
        if (!inArea(m.pos, lane) || !nobodyOn(view, g.owner, lane)) continue;
        // (on the ground it is to clear, not round it: who chases beyond its ground is never back on it, and the task never ends)
        const p = view.enemyNearest(g.owner, m.pos, tgt, 0);
        // (never behind the squad: what stands there is the business of who follows)
        const fwd = x.dir ?? task.facing;
        if (p && (p.x - m.pos.x) * Math.cos(fwd) + (p.z - m.pos.z) * Math.sin(fwd) >= 0) { aims[id] = { ...p }; fresh = true; }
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
    // OUTMATCHED: what it now knows to stand on its axis outweighs what it has in its lanes by more than its side stands once it attacks, and the odds are worse than those it was committed at
    let outmatched = false;
    if (ac) {
      const v = stripOdds(view, g, task, x, assaultIds, ac);
      x.own = v.own; x.foe = v.foe;
      x.odds = v.foe > 0 ? v.own / v.foe : Infinity;
      if (x.odds0 === undefined) x.odds0 = x.odds;
      // (the player's own task is not outmatched: the warning stands on its plate and the group presses on until it is spent or he takes
      // it back; the units still save themselves by their own rules)
      outmatched = x.odds < (view.stay?.(g.owner) ?? 1) && x.odds < x.odds0 && task.kind !== 'breakout' && !(task.byPlayer && EXEC_RULES.playerPresses);
    }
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
    // (outweighed by what it now knows, it does not wait there for more)
    if (task.kind === 'raid' && (lost || noHeadway || outmatched || (there && view.enemyOn(g.owner, task.area, 0) <= 0 && !view.unfinished?.(g.owner, task.area)))) {
      // a raid holds nothing: done, or spent, it goes back as a body the way it came
      x.phase = 'return';
      x.why = lost ? 'reason.group.losses' : '';
      x.legs = legsOf(view, c ?? g.centre, x.home ?? g.centre, homeBy(task, c ?? g.centre));
      x.leg = 0;
    // (WHO BREAKS OUT DOES NOT STOP HALF WAY: where he stands he has neither rounds nor fuel to come, and nobody behind him takes his place)
    } else if (task.kind !== 'breakout' && (lost || noHeadway || (outmatched && !there))) {
      // spent, blocked or outmatched: over to holding the ground it has; the force plan gives the next task
      x.phase = 'held';
      x.why = lost ? 'reason.group.losses' : noHeadway ? 'reason.group.pinned' : 'reason.group.outmatched';
      // (outmatched: the lanes hold where THEY stand, so the strip compared stays the same while it waits)
      x.from = place((!lost && !noHeadway ? ac : null) ?? c ?? g.centre, GROUP_EXEC.areaMaxM);
    } else if (through && there) {
      // through: over. It holds its own width of the objective; what still lives beside it is not its business
      x.phase = 'over';
      x.hunt = null;
      const o = mid(task.area);
      const h = { x: (x.front!.b.x - x.front!.a.x) / 2, z: (x.front!.b.z - x.front!.a.z) / 2 };
      x.won = lengthOf(task.area) >= 1 ? { a: { x: o.x - h.x, z: o.z - h.z }, b: { x: o.x + h.x, z: o.z + h.z }, depthM: task.area.depthM } : null;
    // (clear: nobody known stands ON the area; `enemyOn` is a circle round it and would count the next row behind a long stretch)
    } else if (task.kind !== 'raid' && there && nobodyOn(view, g.owner, task.area)) x.phase = 'over';
  }
  if (x.phase === 'boundA' && bodyIn(view, ids.filter((id) => { const s = x!.seats[id]; return s.half === 0 || s.role !== 'line'; }), (m) => inArea(m.pos, areaOf(m)))) x.phase = 'boundB';
  else if (x.phase === 'boundB' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) x.phase = 'over';

  // (ground taken is not yet the place taken: who took it stands on the command post or in the town until it has changed hands. AND THE PLACE DOES NOT WAIT FOR THE GROUND ROUND IT:
  // the group stands on its ground and nobody is known at the place itself. A dozen squads lay within 50 to 200 m of an empty town for as long as two of his stood 250 m behind it)
  if (GOING.has(task.kind) || task.kind === 'take') {
    const early = x.phase === 'assault' && (onGround || !!x.prize);
    let p = x.phase === 'over' || (x.phase === 'stand' && task.kind === 'take') || early ? view.prize?.(g.owner, task.area) ?? null : null;
    if (p && early && view.enemyOn(g.owner, place(p.pos, p.r), 0) > 0) p = null;
    if ((p === null) !== (x.prize == null) || (p && x.prize && dist(p.pos, x.prize.pos) > 1)) { x.prize = p; fresh = true; }
  }
  // (a SECTOR THAT SLIDES: the plan moves a holding group's area along the line under the same task and revision; the seats keep their
  // lanes and are given their new ground, nothing is dealt again)
  const slid = !!x.areaAt && !sameArea(x.areaAt, task.area);
  // (the posts of towns and works go with the ground: a post stays with its group while it lies in its sector, and is the neighbour's when not)
  if (slid && ANSWERS.has(task.kind) && x.posts) x.posts = (view.sites?.(g.owner, task.area) ?? []).map((p) => ({ pos: { ...p.pos }, r: p.r }));
  if (fresh || mustered || slid || x.phase !== before) issue(view, g, x, planned ? 'task' : x.phase !== before ? 'phase' : mustered ? 'muster' : slid ? 'slide' : 'event');
  if (!x.areaAt || slid) x.areaAt = { a: { ...task.area.a }, b: { ...task.area.b }, depthM: task.area.depthM };

  // A MARCH STOPPED BY FIRE says so: most of the body in contact, and a loss since then without a seat's depth of ground gained. It is over when the
  // contact is, or when the body gains ground again.
  if (x.phase === 'march' && c) {
    const d = x.legs.slice(x.leg + 1).reduce((n, p, i) => n + dist(x!.legs[x!.leg + i], p), dist(c, x.legs[x.leg]));
    if (members.filter((m) => m.contact).length * 2 < members.length) x.halt = null;
    else if (!x.halt || x.halt.d - d >= GROUP_EXEC.areaMinM) x.halt = { d, n: members.length, stuck: false };
    else if (members.length < x.halt.n) x.halt.stuck = true;
  } else x.halt = null;

  // ---- the state that goes up, with its reason
  const now = view.time;
  const fit = members.filter((m) => m.fit);
  if (view.cut(g)) setState(g, 'cut', 'reason.group.cut', now);
  else if (fit.length === 0) setState(g, 'spent', 'reason.group.broken', now);
  else if ((x.phase === 'march' || x.phase === 'gather' || x.phase === 'stand') && !bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m))) && view.way?.(g, task.area) === false) setState(g, 'blocked', 'reason.group.noWay', now);
  else if (x.phase === 'march') setState(g, x.halt?.stuck ? 'blocked' : 'moving', x.halt?.stuck ? 'reason.group.pinned' : 'reason.group.march', now);
  else if (x.phase === 'gather') setState(g, gathered ? 'ready' : 'gathering', gathered ? ((task.echelon ?? 0) > 0 ? 'reason.group.waitsEchelon' : 'reason.group.waitsGo') : 'reason.group.gathers', now);
  else if (x.phase === 'approach') setState(g, 'moving', 'reason.group.passes', now);
  else if (x.phase === 'assault' && footStopped !== null) setState(g, 'blocked', footStopped, now);
  // (engaged: fire is exchanged; an assault that only walks is moving)
  else if (x.phase === 'assault') setState(g, members.some((m) => m.contact) ? 'engaged' : 'moving', task.byPlayer && EXEC_RULES.playerPresses && x.odds !== undefined && x.odds < 1 ? 'reason.group.outmatched' : 'reason.group.assault', now);
  else if (x.phase === 'return') setState(g, 'moving', 'reason.group.returns', now);
  else if (x.phase === 'held' && x.waitsFor) setState(g, x.waitsFor === 'men' ? 'spent' : 'blocked', x.waitsFor === 'men' ? 'reason.group.waitsMen' : 'reason.group.waitsOdds', now);
  else if (x.phase === 'held') setState(g, x.why === 'reason.group.losses' ? 'spent' : 'blocked', x.why, now);
  else if (x.phase === 'boundA' || x.phase === 'boundB') setState(g, 'moving', x.back ? x.why : 'reason.group.bounds', now);
  else if (x.back && x.phase === 'over') setState(g, (x.seats0 ?? 0) > 0 && allIds.length * 2 < x.seats0! ? 'spent' : 'ready', 'reason.group.fellBack', now);
  else if (x.phase === 'over') setState(g, task.kind === 'raid' && x.why ? 'spent' : 'done', task.kind === 'withdraw' ? 'reason.group.withdrawn' : task.kind === 'raid' ? (x.why || 'reason.group.raidBack') : 'reason.group.taken', now);
  else if (x.phase === 'stand' && task.kind !== 'support' && (x.seats0 ?? 0) > 0 && allIds.length * 2 < x.seats0!) setState(g, 'spent', 'reason.group.losses', now);
  else if (x.cannot) setState(g, 'blocked', 'reason.group.outweighed', now);
  else if (x.hunt) setState(g, members.some((m) => m.contact) ? 'engaged' : 'moving', 'reason.group.hunts', now);
  else if (task.kind === 'take' && view.enemyOn(g.owner, task.area, 0) > 0) setState(g, 'blocked', 'reason.group.placeHeld', now);
  // (`take` is done when the place is ours, not on arrival: until then it stands on it)
  else if (task.kind === 'take' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, x.prize ? 'ready' : 'done', x.prize ? 'reason.group.taking' : 'reason.group.taken', now);
  else if (task.kind === 'pin' && bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, members.some((m) => m.contact) ? 'engaged' : 'ready', 'reason.group.pins', now);
  // (engaged: members exchange fire now; an enemy that is merely near is not that)
  else if (members.some((m) => m.contact)) setState(g, 'engaged', 'reason.group.contact', now);
  else if (bodyIn(view, ids, (m) => inArea(m.pos, areaOf(m)))) setState(g, 'ready', 'reason.group.inPlace', now);
  else setState(g, 'moving', 'reason.group.takesPlace', now);
}

// ---------------------------------------------------------------- the real world

/** Is this group cut off from its supply? Set by groups/command6.ts from the pocket and supply code; null: never. */
/** The player's own task is never outmatched (he may override). The drill gives its hand tasks as the player's so that the plan leaves them
 *  alone, and switches this off to measure the rule. */
export const EXEC_RULES = {
  playerPresses: true,
  /** BASE STANDS: the lanes wait at the assembly until the base of fire stands (decision 8 of 6.11). */
  baseStands: true,
  /**
   * THE BASE FIRST: the first echelon's base goes to its seats while the lanes gather, and one squad goes to look at the objective.
   * "Ready" does not wait for either: with that the lanes left 40 - 90 s later, were no faster afterwards and held 183 +- 31 m less.
   * As it is (48 paired runs on fresh seeds, .probe/6.0/breakthrough/base-first): held +26 +- 28 m, defenders lost +1.3 +- 0.5;
   * the gain is against a defender who stays; against one who moves (bt-e4) there is none.
   */
  baseFirst: true,
  /**
   * An attack assembles where the group stands or nearer to the enemy, never further back. (Before: with the enemy within 300 m of the start
   * line every assembly was stepped back, the lead by 100 m, the second echelon to 750 m: 48 % of the squads' time on bt-e4 was spent
   * behind the start line.) ON: with the base
   * counted as standing once each weapon has come into action, it holds +31 / +180 / +72 m on bt-e4 / bt-e3-2to1 / bt-e4-2to1 and
   * -4 +- 99 on bt-e3 (12 seeds, .probe/6.0/breakthrough/base-by-sight). Earlier it lost ground, because the lanes waited for their base.
   */
  noWalkBack: true,
};

export const EXEC_HOOKS: { cut: ((world: World, g: BattleGroup) => boolean) | null } = { cut: null };

export function worldView(world: World): ExecView {
  return {
    time: world.time,
    member(id) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0) return null;
      return { id, pos: u.pos, cls: u.def.arm, raids: GROUPS.raiderTypes.includes(u.def.id), rangeM: u.primary?.range ?? 0, fit: !u.routing, stuck: u.moraleState === 'pinned', set: standsNow(u), reach: standsNow(u) || isUp(u) ? inReach(world, u) : undefined, gaveUp: !!u.act6 && (u.act6.lost.length > 2 || (!!u.primary && u.ammo <= 0) || (u.act6.p.by ?? '').startsWith('survive.') /* (driven off its place by fire: it saves itself, the attack is not held for it) */), away: u.act6?.p.by === 'survive.retire' || (u.act6?.p.by === 'fight.tankGun' && u.setup !== 'set'), contact: world.time - Math.max(u.lastFiredAt, u.lastDamagedAt) < CAPTURE_TASK.contactS, coming: u.act6?.p.to != null || u.path.length > 0 || u.dest != null, value: unitValue(u) };
    },
    order: (id) => world.units.get(id)?.order6,
    setOrder(id, task) {
      const u = world.units.get(id);
      if (!u) return;
      if (task) u.order6 = task;
      else u.order6 = undefined;
    },
    enemyOn(owner, area, marginM) {
      return enemyWorthNear(world, owner, mid(area), lengthOf(area) / 2 + area.depthM + marginM);
    },
    crossing(from, to) {
      const c = firstCrossing(world, from, to);
      if (!c) return null;
      // (the far side: as far beyond the crossing as the staging point lies before it)
      return { near: c.staging, far: { x: 2 * c.crossing.pos.x - c.staging.x, z: 2 * c.crossing.pos.z - c.staging.z } };
    },
    ground(p) {
      const m = GROUP_EXEC.areaMaxM;
      const q = world.terrain.landward(p, m);
      const nav = world.nav(false, 35);
      return nav.passable(q) ? q : nav.nearestPassable(q, m) ?? q;
    },
    stay: (owner) => steering(world, world.factions[owner]).stay_ratio,
    cut: (g) => EXEC_HOOKS.cut?.(world, g) ?? false,
    foot(g) {
      const t = g.task;
      const a0 = t?.axis?.[0];
      if (!t || !a0) return null;
      // (the same arm: the parts of one effort share its way, and so do those who go together for a place before the line, which is of no effort)
      const foot = (world.factions[g.owner].groups?.list ?? []).filter((q) => {
        const o = q.task;
        return q.kind === 'infantry' && q.members.length > 0 && !!o?.axis?.[0] && o.opId === t.opId && GOING.has(o.kind) && (o.echelon ?? 0) === (t.echelon ?? 0) && dist(o.axis[0], a0) < 1;
      });
      if (foot.length === 0) return null;
      const at = foot.flatMap((q) => q.members).map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && !u.routing && u.def.arm === 'infantry').map((u) => u.pos);
      return { at, stopped: foot.every((q) => q.state === 'blocked' || q.state === 'spent' || q.state === 'cut') ? foot[0].reason : null };
    },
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
      if (inArea(world.hqPos(owner), area)) out.push({ pos: world.hqPos(owner), r: captureRoom({ radius: world.data.rules.victory.command_radius_m }) });
      for (const o of world.objectives) if (o.owner === owner && inArea(o.pos, area)) out.push({ pos: o.pos, r: GROUP_EXEC.areaMinM });
      return out.sort((p, q) => p.r - q.r || p.pos.x - q.pos.x || p.pos.z - q.pos.z);
    },
    rear: (owner, id) => rearCall(world, owner, id),
    way: (g, area) => wayTo(world, g, area),
    unfinished: (owner, area) => raidUnfinished(world, owner, area),
    prizes(owner, area, defended) {
      const out: { pos: V2; r: number; fast?: boolean }[] = [];
      for (const o of world.objectives) {
        if (o.owner === owner || !(o.owner < 0 || world.isHostile(owner, o.owner)) || !inArea(o.pos, area) || partnersSide(world, owner, o.pos)) continue;
        if (!defended && enemyWorthNear(world, owner, o.pos, o.radius + GROUP_EXEC.areaMaxM) > 0) continue;
        out.push({ pos: { x: o.pos.x, z: o.pos.z }, r: captureRoom(o) });
      }
      // (an escort: the last place of a raider who is out of sight is looked at, wherever it lies: raidInput.ts)
      for (const l of escortLooks(world, owner)) if (escortGround(l.area, area) || inArea(l.pos, area)) out.push({ pos: { ...l.pos }, r: GROUP_EXEC.areaMinM });
      // (the goal's look at the ground of a leg nobody has seen, the same means: the one group that was named sends one unit, campaignInput.stepLook)
      const look = world.factions[owner]?.forcePlan?.goal?.look;
      if (look && (escortGround(look.area, area) || dist(look.pos, mid(area)) < 1)) out.push({ pos: { ...look.pos }, r: GROUP_EXEC.areaMinM, fast: true });
      return out.sort((p, q) => p.pos.x - q.pos.x || p.pos.z - q.pos.z);
    },
    sees(id, from, area) {
      const u = world.units.get(id);
      return !!u && reaches(world, u, from, (u.primary?.range ?? 0) * PLACE.rangeK, area);
    },
    lookout(id, area, dir) {
      const u = world.units.get(id);
      if (!u) return null;
      const t = world.terrain;
      const st = stretchOf(area, dir);
      const r = groundVisionR(world, u) * PLACE.rangeK;
      const cx = Math.cos(dir);
      const cz = Math.sin(dir);
      let best: V2 | null = null;
      let bs = -Infinity;
      // (points short of the ground by its sight, across the stretch, from far to near; cover first, then the shorter way)
      for (let k = 0; k < PLACE.along; k++) for (const near of [1, 0.85, 0.7]) {
        const f = (k + 0.5) / PLACE.along;
        const q = { x: st.a.x + (st.b.x - st.a.x) * f, z: st.a.z + (st.b.z - st.a.z) * f };
        const p = { x: q.x - cx * r * near, z: q.z - cz * r * near };
        if (!usable(world, u, p) || !t.los(p.x, t.heightAt(p.x, p.z) + 1.8, p.z, q.x, t.heightAt(q.x, q.z) + 1.2, q.z)) continue;
        const v = coverWorth(world, u, p, q, false) * PLACE.wCover + near - Math.min(1, dist(p, u.pos) / 1000);
        if (v > bs) { bs = v; best = p; }
      }
      return best;
    },
    strength(owner, area) {
      let foe = 0;
      let own = 0;
      for (const u of world.aliveUnits) {
        if (u.hp <= 0 || !inArea(u.pos, area)) continue;
        if (u.owner === owner) { if (!u.routing) own += unitValue(u); } else if (world.hostile[owner]?.[u.owner] && world.knows(owner, u)) foe += unitValue(u);
      }
      return { foe, own };
    },
    enemiesOn(owner, area) {
      const out: { id: number; p: V2 }[] = [];
      for (const u of world.aliveUnits) if (u.hp > 0 && world.hostile[owner]?.[u.owner] && inArea(u.pos, area) && world.knows(owner, u)) out.push({ id: u.id, p: { x: u.pos.x, z: u.pos.z } });
      return out.sort((p, q) => p.id - q.id).map((o) => ({ ...o.p, id: o.id }));
    },
    whereIs(owner, id) {
      const u = world.unitAlive(id);
      return !u || u.hp <= 0 ? 'dead' : world.knows(owner, u) ? { x: u.pos.x, z: u.pos.z } : null;
    },
    // (a hostile capital first, then the places; the nearest to the middle of the area)
    prize(owner, area) {
      const m = mid(area);
      for (const f of world.factions) if (f.alive && world.isHostile(owner, f.id) && inArea(world.hqPos(f.id), area)) return { pos: { ...world.hqPos(f.id) }, r: captureRoom({ radius: world.data.rules.victory.command_radius_m }) };
      let best: { pos: V2; r: number } | null = null;
      for (const o of world.objectives) if (o.owner !== owner && (o.owner < 0 || world.isHostile(owner, o.owner)) && inArea(o.pos, area) && !partnersSide(world, owner, o.pos) && (!best || dist(o.pos, m) < dist(best.pos, m))) best = { pos: { ...o.pos }, r: captureRoom(o) };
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
const partyOf = (u: Unit): number | null => u.order6?.groupId ?? null;

/** The groups of one side look at their tasks (the caller sets the rate; nothing here depends on it). */
export function stepGroups(world: World, groups: readonly BattleGroup[]): void {
  GROUP_PARTY.of = partyOf;
  // (nobody moves, fires or falls while the groups look: each member is read once for the whole look)
  const base = worldView(world);
  const read = new Map<number, Member | null>();
  const view: ExecView = {
    ...base,
    member(id) {
      if (!read.has(id)) read.set(id, base.member(id));
      return read.get(id) ?? null;
    },
  };
  for (const g of groups) execGroup(view, g);
}

/** What its group asks of a unit now; null: no group task (or the structure is off). */
export function unitTaskOf(world: World, unitId: number): UnitTask | null {
  return world.units.get(unitId)?.order6 ?? null;
}

/** A unit stands: a crew weapon set up, and settled at the place it chose; or it has given up getting there. */
function standsNow(u: Unit): boolean {
  const a = u.act6;
  if (!a) return false;
  // (given up, each a state it reads, no timer: no place with a view found (`lost`), driven to ground, out of ammunition. Broken and off to
  // mend are left out of the base before this is asked: `fit`, `away`.)
  if (a.lost.length > 2 || u.moraleState === 'pinned' || (u.primary !== null && u.ammo <= 0)) return true;
  return a.settled && (u.setup === undefined || u.setup === 'set');
}

/** Set up (a crew weapon; a tank always is), wherever it stands: it can fire. */
const isUp = (u: Unit): boolean => u.act6 !== undefined && !u.moving && (u.setup === undefined || u.setup === 'set');

/** From `p`: a known enemy it can hurt within `range` and in sight, on the area when one is given (the rules of proposePlace.foesInReachOf and reachFrom). */
function reaches(world: World, u: Unit, p: V2, range: number, area?: Area): boolean {
  const t = world.terrain;
  const y = t.heightAt(p.x, p.z) + 1.3;
  const at = hasAntiTank(u);
  // (the grid holds the places of the tick's start: a little wider, and the distance is measured again)
  return world.spatial.findOwner(p.x, p.z, range + GRID_SLACK_M, hostileMask(world, u.owner), (e) => e.hp > 0 && dist(p, e.pos) <= range
    && !(area && !inArea(e.pos, area)) && !yields(e) && (at || !armoured(e)) && world.knows(u.owner, e)
    && t.los(p.x, y, p.z, e.pos.x, e.y + 1, e.pos.z)) !== null;
}
const GRID_SLACK_M = 5;

/** From where it stands: a known enemy it can hurt, in range and in sight. */
const inReach = (world: World, u: Unit): boolean => reaches(world, u, u.pos, u.primary?.range ?? 0);

/** The phase a group is in, for the panel, the trace and tests. */
export function groupPhase(g: BattleGroup): string | null {
  return g.exec?.phase ?? null;
}
