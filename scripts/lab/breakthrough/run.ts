import type { GameData } from '../../../src/data/types';
import { atCrossing } from '../../../src/sim/crossingArbiter';
import { layoutDefenceLine } from '../../../src/sim/drawnLines';
import { isCommander } from '../../../src/sim/formulas';
import { goalState } from '../../../src/sim/goalState';
import { updateHeight } from '../../../src/sim/movement';
import { fillRounds } from '../../../src/sim/rounds';
import { groupsOf, setTask } from '../../../src/sim/groups/battleGroups';
import { firingArea, preparationOf } from '../../../src/sim/groups/groupFires';
import { type BattleGroup } from '../../../src/sim/groups/contracts';
import { FORCE as PLAN } from '../../../src/sim/groups/forcePlan';
import { enemyNear } from '../../../src/sim/theatreq';
import { EXEC_RULES, EXEC_STATS, groupPhase, inArea } from '../../../src/sim/groups/groupExec';
import { SECTOR_COUNT } from '../../../src/sim/sectorTable';
import { step, type Match } from '../../../src/sim/sim';
import { unitValue } from '../../../src/sim/strength';
import { isCutOff } from '../../../src/sim/supplyState';
import { trenchProtection } from '../../../src/sim/trenchSlots';
import type { Fort, Unit } from '../../../src/sim/types';
import type { V2 } from '../../../src/sim/vec';
import { FOCUS_AB } from '../../../src/sim/warFocus';
import type { World } from '../../../src/sim/world';
import { emptyMatch, labMap, type LabPlace } from '../core/arena';
import type { WarRecord } from '../record/record';
import { WarRecorder } from '../record/recorder';
import { setDirective } from '../../../src/sim/directive';
import { BROKE_M, FORCE, FORCE_EST, FORCE_LED, type Scenario } from './scenario';

/**
 * The breakthrough drill's run and its sensors. The run is sim.step itself (HQ, sectors, fronts, unit AI, fire,
 * capture), frozen as the command lab is: nothing is produced, the treasuries and (unless `realSupply`) the ammunition
 * are put back every second. The sensors only read (one exception that reads too: an accessor on `Unit.dest` of the
 * attacker's units, which notes who set a goal more than BT.jumpM from the last one; it stores and returns the value
 * unchanged).
 *
 * Places are metres from the map's middle: x toward the defender (east), z along the line.
 */
export const BT = {
  /** The defender's line, the attacker's start line (300 m off), the lane of the attack round z 0. */
  defLineX: 100, startLineX: -200, laneHalfM: 350, lineHalfM: 600,
  /** Settlements: a column of villages each side this far from the middle, one deeper place, the capital. */
  villageX: 300, deepX: 650, capitalX: 1250, villageZ: [-450, 0, 450], wideZ: [-1350, -900, -450, 0, 450, 900, 1350], deepWideZ: [-900, 0, 900],
  /** The formed block: squads a rank, gap along the rank, gap between ranks (m). */
  rank: 12, fileM: 28, rankM: 30,
  /** Sampling (s). */
  sampleS: 2, filmS: 20,
  /** Stage thresholds (m). */
  nearM: 400, enterM: 40, pastM: 60, objectiveM: 90, onWayM: 25, startM: 25,
  /** A goal jump (m); a unit advances when it gains this much toward the enemy in a second (m). */
  jumpM: 60, advanceM: 0.5,
  /** The defender's gap: a unit covers this much of its line; a gap is open from this width; its band round the line (m). */
  coverM: 125, gapM: 250, bandM: 150,
  /** Local strength: cells along the line (m), attackers count within this of the defender's line. */
  cellM: 100, contactM: 300,
  /** The second echelon is watched this long after the first gap (s). */
  followS: 90,
} as const;

export const STAGES = ['present', 'assigned', 'onWay', 'formed', 'overStart', 'within400', 'inRange', 'seesTarget', 'fires', 'entersLine', 'pastLine', 'objective'] as const;
export type Stage = (typeof STAGES)[number];

export interface Sample {
  readonly t: number;
  /** Attacker's manoeuvre units: depth beyond the defender's line of the third most forward, the median, the 10 % tail (m; negative: short of it). */
  readonly lead: number; readonly median: number; readonly tail: number;
  /** The rifles and the tanks apart: median depth of the infantry squads not routing, the ground held (third foremost of them), the foremost tank (m past the line; NaN: none). */
  readonly infMedian: number; readonly held: number; readonly tankLead: number;
  /** Width along the line of the forward half (10 % .. 90 %, m). */
  readonly width: number;
  readonly aliveA: number; readonly aliveD: number;
  readonly firingA: number; readonly firingD: number;
  readonly routingA: number; readonly routingD: number; readonly pinnedA: number; readonly pinnedD: number;
  readonly moraleA: number; readonly suppressionA: number; readonly moraleD: number; readonly suppressionD: number;
  /** Attackers within BT.contactM of the defender's line; of the cells where both stand: the median and the best local ratio by value; the nominal one. */
  readonly contactA: number; readonly localMedian: number; readonly localMax: number; readonly nominal: number;
  /** The defender's line in the drill's width: longest stretch without a steady unit within BT.coverM (m), and where (z). */
  readonly gap: number; readonly gapZ: number;
  readonly past: number; readonly inTrenchD: number;
  /** Defender units that started outside the lane and stand in it now. */
  readonly shifted: number;
  readonly assignedA: number;
  /** Relative to the defender's line (m): the median middle of the attackers' areas (their orders), the control map's contact line in the lane. */
  readonly slotX: number; readonly contactX: number;
}

export interface Jump { readonly t: number; readonly unit: number; readonly cls: string; readonly owner: string; readonly from: [number, number]; readonly to: [number, number]; readonly m: number; readonly by: string }
export interface Segment { readonly label: string; readonly from: number; readonly to: number }
export interface Rout { readonly t: number; readonly side: number; readonly cls: string; readonly x: number; readonly z: number; readonly cause: string }
export interface Frame { readonly t: number; /** x, z (m from the middle), side, class index, state (0 steady, 1 firing, 2 pinned, 3 routing). */ readonly u: number[] }

/** What one side's plan has in hand at a second (times from the start; places from the map's middle, `in` past the line). */
export interface PlanRow {
  readonly t: number; readonly side: 0 | 1;
  readonly op: { id: number; kind: string; since: number; entry: [number, number]; enemy: number; through: boolean } | null;
  readonly ended: { id: number; reason: string; at: number; detail: string } | null;
  readonly breakIn: { stretch: number; answer: string; at: number } | null;
  readonly counter: { at: number; enemy: number; reserve: number; struck: boolean; why: string } | null;
  /** id, kind, x, z, row of the plan, state, phase, worth, reason. */
  readonly groups: readonly (string | number)[][];
  /** Worth lost so far, attacker and defender. */
  readonly lost: readonly [number, number];
  /** The attacker's steady units past the line: m past it, z, worth. */
  readonly in: readonly (readonly number[])[];
  /** Places the attacker took and holds. */
  readonly places: number;
}

export interface BtResult {
  readonly seed: number;
  readonly ranS: number;
  readonly units: readonly [number, number];
  readonly lost: readonly [number, number];
  /** Attacking manoeuvre units (the funnel's population). */
  readonly n: number;
  /** Per stage: units that reached it, and the median second they did. */
  readonly funnel: readonly { readonly stage: Stage; readonly n: number; readonly medianS: number }[];
  /** Highest stage a unit reached -> why it went no further: reason -> unit-seconds (while it stood at that stage). */
  readonly stuckAt: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Unit-seconds not advancing, short of the defender's line, by reason (the whole run); and all unit-seconds by reason. */
  readonly lostS: Readonly<Record<string, number>>;
  readonly allS: Readonly<Record<string, number>>;
  /** Unit-seconds of the attackers short of the line: all of them, and those spent advancing. */
  readonly shortS: number; readonly advancingS: number;
  readonly series: readonly Sample[];
  readonly infMedian300: number; readonly held300: number; readonly tankLead300: number;
  readonly depth120: number; readonly depth300: number; readonly depthMax: number; readonly median300: number;
  readonly taken: number; readonly takenS: number;
  /** First second the defender's line had a gap, seconds it was open, its largest width, attackers past the line at the end and at most. */
  readonly gapS: number; readonly gapOpenS: number; readonly gapMax: number; readonly pastEnd: number; readonly pastMax: number;
  /** Goal changes of the attackers: all, those over BT.jumpM, per unit per minute; by who gave them; the largest. */
  readonly goalChanges: number; readonly jumps: number; readonly jumpsPerUnitMin: number;
  readonly jumpsBy: Readonly<Record<string, number>>;
  readonly jumpList: readonly Jump[];
  /** Changes of mission owner (unit, from > to). */
  readonly ownerChanges: Readonly<Record<string, number>>;
  /** The groups of the attacker and of the defender over time: task, state, phase. */
  readonly tasks: readonly Segment[];
  /** The defender's answers to a break-in (scenario `counter`): when, what was inside, what the reserve was worth. */
  readonly answers: readonly { t: number; enemy: number; reserve: number; answer: string }[];
  readonly defence: readonly Segment[];
  /** Rung 5 (`led`): both sides' force plans, a row where they changed and every 5 s. */
  readonly plans?: readonly PlanRow[];
  /** Rung 5: tanks with an enemy in range, by side, row and phase (ALONE: no rifles of ours within 200 m): tank-seconds, of them alone, lost. */
  readonly tanks?: Readonly<Record<string, readonly [number, number, number]>>;
  readonly reserveStartS: number; readonly reserveFireS: number;
  readonly routs: readonly Rout[];
  /** After the first gap: attackers past the line 30, 60 and 90 s later; what the second echelon did in that time (reason -> unit-seconds); the attacker's groups then. */
  readonly follow: { readonly past: readonly number[]; readonly echelon: number; readonly reasons: Readonly<Record<string, number>>; readonly tasks: string } | null;
  readonly film: readonly Frame[];
  /** LAB_BT_TRACK=1: every second, every living unit of both sides, 10 numbers each: id, class index, owner, x past the defender's line, z, hp %, state (3 routing, 2 pinned, 0), fired within 1 s, its target's x past the line (9999: none; a fire order's place for a gun), 6.0 phase and role (index into trackKeys; -1 none). */
  readonly track?: readonly number[][]; readonly trackKeys?: readonly string[];
  readonly classes: readonly string[];
  /** Layout for the film: half extents (m), the defender's line, trench bays (x, z pairs), places (x, z, owner at the end). */
  readonly ground: { readonly halfX: number; readonly halfZ: number; readonly trenches: number[]; readonly places: number[] };
  /** Damage by attacker side and class -> victim class (the war recorder): `side|class|victimClass` -> [damage, kills]. */
  readonly damage: Readonly<Record<string, readonly [number, number]>>;
  readonly counts: Readonly<Record<string, number>>;
  readonly record: WarRecord | null;
}

const GUNS = new Set(['mortar', 'howitzer']);
const manoeuvre = (u: Unit): boolean => !u.fixed && u.primary !== null && !GUNS.has(u.def.id) && !isCommander(u.def) && u.def.id !== 'supply_truck';
const median = (v: readonly number[]): number => { if (v.length === 0) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
const quant = (v: readonly number[], q: number): number => { if (v.length === 0) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]; };
const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const add = (m: Record<string, number>, k: string, n = 1): void => { m[k] = (m[k] ?? 0) + n; };

interface Ground { readonly match: Match; readonly c: V2; readonly halfX: number; readonly halfZ: number }

function makeGround(data: GameData, sc: Scenario, seed: number): Ground {
  const wide = sc.neighbours || sc.led;
  const width = 2800;
  const depth = wide ? 3200 : 1600;
  const c = { x: width / 2, z: depth / 2 };
  const zs = wide ? BT.wideZ : BT.villageZ;
  const deep = wide ? BT.deepWideZ : [0];
  const places: LabPlace[] = [0, 1].flatMap((f) => {
    const s = f === 0 ? -1 : 1;
    return [
      ...zs.map((z, i): LabPlace => ({ id: `v${f}_${i}`, pos: { x: c.x + s * BT.villageX, z: c.z + z }, kind: 'village', owner: f })),
      ...deep.map((z, i): LabPlace => ({ id: `d${f}_${i}`, pos: { x: c.x + s * BT.deepX, z: c.z + z }, kind: 'village', owner: f })),
    ];
  });
  const ns = (x: number): V2[] => [{ x, z: 40 }, { x, z: depth - 40 }];
  const def = labMap({
    id: `lab_bt_${wide ? 'wide' : 'narrow'}`, width, depth, places, capitals: [{ x: c.x - BT.capitalX, z: c.z }, { x: c.x + BT.capitalX, z: c.z }],
    roads: [[{ x: 40, z: c.z }, { x: width - 40, z: c.z }], ns(c.x - BT.villageX), ns(c.x + BT.villageX)], rivers: [],
  });
  return { match: emptyMatch(data, def, places, data.rules.proposed_defaults.army_scale ?? 1, 420, seed, ['builder', 'builder']), c, halfX: width / 2, halfZ: depth / 2 };
}

const idsOf = (units: Readonly<Record<string, number>>, times = 1): string[] => Object.entries(units).flatMap(([id, n]) => Array.from({ length: n * times }, () => id));

/** Spread the crew weapons through a rank of rifles (a line is not "all the machine guns at one end"). */
function mixed(ids: string[]): string[] {
  const inf = ids.filter((x) => x === 'infantry');
  const rest = ids.filter((x) => x !== 'infantry');
  const out: string[] = [];
  const every = Math.max(1, Math.floor(inf.length / Math.max(1, rest.length)));
  let k = 0;
  inf.forEach((x, i) => { out.push(x); if ((i + 1) % every === 0 && k < rest.length) out.push(rest[k++]); });
  return [...out, ...rest.slice(k)];
}

interface Placed { readonly atk: Unit[]; readonly def: Unit[]; readonly trenches: Fort[] }

function place(g: Ground, sc: Scenario): Placed {
  const w = g.match.world;
  const c = g.c;
  const put = (side: number, id: string, x: number, z: number): Unit => {
    const jit = (): number => w.rngScatter.range(-1.5, 1.5);
    const u = w.spawnUnit(side, id, { x: c.x + x + jit(), z: c.z + z + jit() });
    updateHeight(w, u);
    return u;
  };
  const line = (side: number, ids: string[], x: number, z0: number, z1: number): Unit[] => ids.map((id, i) => put(side, id, x, ids.length === 1 ? (z0 + z1) / 2 : z0 + ((z1 - z0) * i) / (ids.length - 1)));
  const blob = (side: number, ids: string[], x: number, z: number): Unit[] => ids.map((id, i) => { const r = 9 * Math.sqrt(i + 0.5); return put(side, id, x + Math.cos(i * 2.399963) * r, z + Math.sin(i * 2.399963) * r); });

  /** Rung 5: each side `onLine` groups along 2.8 km, the others and the tanks at the places behind (the attacker's further forces too), guns 380 m back. */
  const placeLed = (): Omit<Placed, 'trenches'> => {
    const side = (o: 0 | 1, times: number): Unit[] => {
      const s = o === 0 ? -1 : 1;
      const foot = mixed(idsOf(FORCE_LED.foot, times));
      const n = Math.round((foot.length * FORCE_LED.onLine) / (FORCE_LED.groups * times));
      const us = line(o, foot.slice(0, n), s * BT.defLineX, -1400, 1400);
      const spots = BT.deepWideZ;
      const rest = foot.slice(n);
      spots.forEach((z, k) => us.push(...blob(o, rest.filter((_, i) => i % spots.length === k), s * (BT.deepX - 60), z)));
      for (let k = 0; k < times; k++) us.push(...blob(o, idsOf(FORCE_LED.tanks), s * (BT.villageX + 150), (k - (times - 1) / 2) * 600 + 200));
      us.push(...line(o, idsOf(FORCE_LED.guns, times), s * (BT.defLineX + 380), -500, 500));
      return us;
    };
    return { def: side(1, 1), atk: side(0, sc.ratio) };
  };

  // The defender.
  const trenches: Fort[] = [];
  if (sc.trenches) {
    const spans: [number, number][] = sc.neighbours || sc.led ? [[-1500, 1500]] : [[-BT.lineHalfM - 40, BT.lineHalfM + 40]];
    for (const [a, b] of spans) {
      const lay = layoutDefenceLine(w, 1, [{ x: c.x + BT.defLineX, z: c.z + a }, { x: c.x + BT.defLineX, z: c.z + b }], 'trench1');
      for (const s of lay.sites) {
        if (!s.ok || s.kind !== 'trench' || !s.start || !s.end) continue;
        const fort = { id: w.newId(), owner: 1, kind: 'trench', pos: { ...s.pos }, facing: s.facing, progress: 1, hp: 5000, occupant: null, occupants: [], start: { ...s.start }, end: { ...s.end } } as unknown as Fort;
        w.forts.push(fort);
        trenches.push(fort);
      }
    }
  }
  if (sc.led) return { ...placeLed(), trenches };
  const def = line(1, mixed(idsOf(sc.establishment ? FORCE_EST.defLine : FORCE.defLine)), BT.defLineX, -BT.lineHalfM, BT.lineHalfM);
  if (sc.defArty) { def.push(...line(1, ['mortar'], BT.defLineX + 160, 0, 0), ...line(1, ['howitzer', 'howitzer'], BT.defLineX + 360, -120, 120)); }
  if (sc.defReserve) def.push(...blob(1, idsOf(FORCE.defReserve), BT.defLineX + 380, 60));
  if (!sc.defLive) for (const u of def) if (!GUNS.has(u.def.id)) u.manual = { type: 'hold', pos: { ...u.pos } };

  // The attacker.
  const ids = idsOf(sc.establishment ? FORCE_EST.atk : FORCE.atk, sc.ratio);
  const order = [...ids.filter((x) => x.endsWith('tank')), ...ids.filter((x) => x === 'infantry' || x === 'engineer'), ...ids.filter((x) => x === 'mg' || x === 'at_gun' || x === 'mortar')];
  const atk: Unit[] = [];
  if (!sc.gather) {
    order.forEach((id, i) => {
      const r = Math.floor(i / BT.rank);
      const inRank = Math.min(BT.rank, order.length - r * BT.rank);
      atk.push(put(0, id, BT.startLineX - r * BT.rankM, ((i % BT.rank) - (inRank - 1) / 2) * BT.fileM));
    });
  } else {
    // As a war has it: 55 % along the line in its sectors, the rest at the villages behind and at the deeper place.
    const onLine = Math.round(order.length * 0.55);
    const m = mixed(order);
    atk.push(...line(0, m.slice(0, onLine), -BT.defLineX - 20, -BT.lineHalfM, BT.lineHalfM));
    const rest = m.slice(onLine);
    const spots: [number, number][] = [[-BT.villageX, -450], [-BT.villageX, 0], [-BT.villageX, 450], [-BT.deepX, 0]];
    spots.forEach(([x, z], k) => atk.push(...blob(0, rest.filter((_, i) => i % spots.length === k), x + 40, z)));
  }
  if (sc.atkArty) {
    const guns = idsOf(FORCE.atkArty, sc.ratio);
    atk.push(...line(0, guns.filter((x) => x === 'mortar'), BT.startLineX - 220, -60 * sc.ratio, 60 * sc.ratio), ...line(0, guns.filter((x) => x === 'howitzer'), BT.startLineX - 380, -90 * sc.ratio, 90 * sc.ratio));
  }
  // The neighbours (not part of the drill's counts).
  if (sc.neighbours) for (const s of [-1, 1]) for (const side of [0, 1]) {
    const x = side === 0 ? -BT.defLineX - 20 : BT.defLineX;
    const fl = idsOf(sc.establishment ? FORCE_EST.flank : FORCE.flank);
    line(side, mixed(fl.filter((id) => !GUNS.has(id))), x, s * 750, s * 1450);
    line(side, fl.filter((id) => GUNS.has(id)), x + (side === 0 ? -320 : 320), s * 1000, s * 1200);
  }
  return { atk, def, trenches };
}

/** `file:line` of who called movement's moveTo (the first frames outside the movement layer and this file). */
function caller(): string {
  const out: string[] = [];
  for (const l of (new Error().stack ?? '').split('\n').slice(2)) {
    const m = /([\w-]+)\.ts:(\d+)/.exec(l);
    if (!m || m[1] === 'movement' || m[1] === 'run' || m[1] === 'goalState' || m[1] === 'standPoint' || m[1] === 'sim') continue;
    out.push(`${m[1]}.ts:${m[2]}`);
    if (out.length === 2) break;
  }
  return out.join(' < ') || '?';
}

/** What the unit does for its group (its role in the group's order), or who has it instead. */
const ownerOf = (u: Unit): string => (u.manual ? 'manual' : u.order6?.role ?? 'no order');
const attacking = (u: Unit): boolean => u.order6?.role === 'assault' || u.order6?.role === 'base';

const short = (s: string | undefined): string => (s ?? '').replace('reason.', '').replace('status.', '');

/**
 * Why a unit that is not going forward is not: the most specific thing that holds it, first match. The text before
 * " | " is its role in its group's order.
 */
function reasonOf(w: World, u: Unit, advancing: boolean): string {
  const own = ownerOf(u);
  const say = (r: string): string => `${own} | ${r}`;
  if (u.routing) return say('routing');
  if (u.moraleState === 'pinned') return say('pinned');
  if (advancing) return say('advancing');
  if (atCrossing(u)) return say('waits at a crossing');
  const g = goalState(u);
  if (g.state === 'unreachable' || u.pathFailed) return say('no path');
  if (g.state === 'blocked') return say(`goal blocked: ${g.reason ?? '?'}`);
  if (g.state === 'moving' && g.reason && g.reason !== 'none') return say(`movement waits: ${g.reason}`);
  if (u.setup === 'setting' || u.setup === 'packing' || w.time < u.mountUntil) return say('sets up / packs / mounts');
  if (u.moving) return say(`moves, not forward (${short(u.status) || '-'})`);
  if (w.time - u.lastFiredAt < 3) return say('stands and fires');
  if (u.moraleState === 'suppressed') return say('suppressed');
  return say(`stands: ${u.act6?.p.kind ?? '-'}/${short(u.act6?.p.status ?? u.status) || '-'}`);
}

function segments(lines: readonly string[]): Segment[] {
  const out: { label: string; from: number; to: number }[] = [];
  lines.forEach((l, t) => { const last = out[out.length - 1]; if (last && last.label === l) last.to = t + 1; else out.push({ label: l, from: t, to: t + 1 }); });
  return out;
}

export function runDrill(sc: Scenario, data: GameData, seed: number): BtResult {
  const g = makeGround(data, sc, seed);
  const m = g.match;
  const w = m.world;
  const c = g.c;
  const focus0 = { ...FOCUS_AB };
  FOCUS_AB.duelLeader = false; FOCUS_AB.duelHome = false; // a war in its middle, not the end-game duel
  EXEC_RULES.playerPresses = false; // (hand tasks are the player's only so that the plan leaves them: the drill measures the rule)
  const count0 = { ...SECTOR_COUNT };
  const { atk, def, trenches } = place(g, sc);
  w.spatial.rebuild(w.aliveUnits);
  const money = w.factions.map((f) => ({ p: f.p, m: f.m }));
  for (const f of w.factions) for (const id of w.data.units.keys()) f.paused[id] = true;
  const start = w.time;
  const first = w.objectives.map((o) => o.owner);
  const A = atk.filter(manoeuvre);
  const D = def.filter(manoeuvre);
  const n0: [number, number] = [atk.length, def.length];
  const classes = [...new Set(w.aliveUnits.map((u) => u.def.id))];
  const X = (u: Unit): number => u.pos.x - c.x;
  const Z = (u: Unit): number => u.pos.z - c.z;
  const alive = (u: Unit): boolean => u.hp > 0 && w.units.get(u.id) === u;
  const nominal = A.reduce((a, u) => a + unitValue(u), 0) / Math.max(1, D.reduce((a, u) => a + unitValue(u), 0));

  // Who sets the attackers' goals: an accessor that only notes a jump and who made it.
  const jumpList: Jump[] = [];
  const jumpsBy: Record<string, number> = {};
  let goalChanges = 0;
  let jumps = 0;
  for (const u of A) {
    let v = u.dest;
    Object.defineProperty(u, 'dest', {
      configurable: true, enumerable: true, get: () => v,
      set: (x: V2 | null) => {
        if (x && v) {
          const d = Math.hypot(x.x - v.x, x.z - v.z);
          if (d > 1) goalChanges++;
          if (d > BT.jumpM) {
            jumps++;
            const by = caller();
            add(jumpsBy, `${ownerOf(u)} | ${by}`);
            if (jumpList.length < 400) jumpList.push({ t: Math.round(w.time - start), unit: u.id, cls: u.def.id, owner: ownerOf(u), from: [Math.round(v.x - c.x), Math.round(v.z - c.z)], to: [Math.round(x.x - c.x), Math.round(x.z - c.z)], m: Math.round(d), by });
          }
        }
        v = x;
      },
    });
  }

  // The order of the rung.
  const tail = { x: c.x + BT.startLineX - 15, z: c.z };
  // (rung 5: nothing is ever given by hand, the plan leads; the one word given is to the defender: defend)
  let orderAt = sc.led ? Infinity : 2;
  if (sc.led) setDirective(w, w.factions[1], 'defend', null, null, true, true);
  /**
   * 6.0 groups: the tasks the force plan would give, by hand (byPlayer, so no plan writes over them).
   * Defender: its infantry groups hold the line, each its share of it; armour stands in reserve 350 m behind; guns support where they stand.
   * Attacker: its infantry groups attack side by side, each its lane, from the start line to the first row of places
   * (`stage` 0), then to the place in depth (stage 1, given when a group reports done); armour attacks in the middle; guns support.
   */
  const stageOf = new Map<number, number>();
  let retasked = 0;
  const squads = { s: 0, fire: 0 };
  /**
   * TIME BUDGET of the attacker's squads, both structures: every squad's second in one box, and the metres it went
   * forward (+x) in that second. Box = stage | motion: stage is the group's phase (6.0) or 'old'; motion is fwd (at
   * least 1 m forward in the second), back (1 m back), or halt with its reason (6.0: the unit's act and status; old:
   * the drill's reason), '+fire' when it fired within 3 s.
   */
  const budget: Record<string, [number, number]> = {};
  const lastX = new Map<number, number>();
  const squadIds = A.filter((u) => u.def.id === 'infantry');
  const stats0 = { ...EXEC_STATS };
  let unitS = 0;
  /** 6.0 sensor, unit-seconds of the attacker's assault seats while their group assaults: all; standing inside their own lane with no known enemy within 150 m of them (the lane is clear) while the enemy still stands on the group's objective; of those, not firing. */
  const idle: Record<string, number> = { assaultS: 0, clearS: 0, clearSilentS: 0, baseS: 0, baseSilentS: 0, baseInAreaS: 0, baseInReachS: 0, baseInReachSilentS: 0, baseInReachNoTargetS: 0, baseGapSumM: 0, baseEnemyOnTargetS: 0, baseEnemyOnTargetFireS: 0, baseEnemyOnTargetInReachS: 0 };
  const split = (gs: readonly BattleGroup[], half: number, k: number): [number, number] => [c.z - half + (2 * half * k) / gs.length, c.z - half + (2 * half * (k + 1)) / gs.length];
  const byZ = (gs: readonly BattleGroup[], kind: string): BattleGroup[] => gs.filter((x) => x.kind === kind && x.members.length > 0).sort((p, q) => p.centre.z - q.centre.z || p.id - q.id);
  // (stage 0: the enemy's line; 1: the first row of places behind it; 2: the place in depth; 3: the objective, his capital)
  const STAGE_X = [BT.defLineX, BT.villageX, BT.deepX, BT.capitalX];
  const attackTask = (x: BattleGroup, z0: number, z1: number, stage: number): void => {
    const ox = c.x + STAGE_X[stage];
    const zm = (z0 + z1) / 2;
    stageOf.set(x.id, stage);
    setTask(w, x, { kind: stage === 0 ? 'attack' : 'exploit', area: { a: { x: ox, z: z0 }, b: { x: ox, z: z1 }, depthM: 120 }, facing: 0, axis: [{ x: stage === 0 ? tail.x : c.x + STAGE_X[stage - 1], z: zm }, { x: ox, z: zm }], level: 3, byPlayer: true, ...(stage === 0 && !gone ? { go: false } : {}) });
  };
  /** The second echelon, as the plan deals it: an attack that CLEARS (echelon 1) on a shoulder of the entry; it waits for go, which the first echelon's entry gives. */
  const shoulders: BattleGroup[] = [];
  const shoulderZ = new Map<number, [number, number]>();
  const shoulderStage = new Map<number, number>();
  const shoulderTask = (x: BattleGroup, z0: number, z1: number, stage = 0): void => {
    const zm = (z0 + z1) / 2;
    shoulderZ.set(x.id, [z0, z1]);
    shoulderStage.set(x.id, stage);
    if (stage > 0) { setTask(w, x, { kind: 'attack', echelon: 1, area: { a: { x: c.x + STAGE_X[stage], z: z0 }, b: { x: c.x + STAGE_X[stage], z: z1 }, depthM: 120 }, facing: 0, axis: [{ x: c.x + STAGE_X[stage - 1], z: zm }, { x: c.x + STAGE_X[stage], z: zm }], level: 3, byPlayer: true }); return; }
    setTask(w, x, { kind: 'attack', echelon: 1, go: false, area: { a: { x: c.x + BT.defLineX, z: z0 }, b: { x: c.x + BT.defLineX, z: z1 }, depthM: 120 }, facing: 0, axis: [{ x: tail.x, z: zm }, { x: c.x + BT.defLineX, z: zm }], level: 3, byPlayer: true });
  };
  const lanes = new Map<number, [number, number]>();
  /**
   * The guns support ONE group, as the plan gives it (forcePlan.ts): the attacker's its leading infantry group nearest the
   * axis, the defender's the infantry group in the middle of its line, from the area groupFires.firingArea gives for that
   * group's task. Given again only when the supported group or its ground changed. (Told to support where they stood, with
   * no group named, the attacker's howitzers were 680 m from the line with a range of 560 and fired nothing.)
   */
  const served = new Map<number, string>();
  const giveGunTasks = (): void => {
    for (const o of [0, 1]) {
      const inf = byZ(groupsOf(w, o), 'infantry').filter((x) => x.task && (o === 1 || lanes.has(x.id)) && x.state !== 'spent');
      const off = (x: BattleGroup): number => Math.abs((x.task!.area.a.z + x.task!.area.b.z) / 2 - c.z);
      const sup = inf.sort((p, q) => off(p) - off(q) || p.id - q.id)[0];
      if (!sup) continue;
      const key = `${sup.id}:${Math.round(sup.task!.area.a.x)}:${Math.round(sup.task!.area.a.z)}`;
      for (const x of byZ(groupsOf(w, o), 'artillery')) {
        if (served.get(x.id) === key) continue;
        served.set(x.id, key);
        const range = Math.max(0, ...x.members.map((id) => w.units.get(id)?.primary?.range ?? 0));
        setTask(w, x, { kind: 'support', supports: sup.id, area: firingArea(sup.task!, range), facing: sup.task!.facing, level: 3, byPlayer: true });
      }
    }
  };
  /** The first echelon's go, as the plan sets it, armour with the infantry: every group of it stands ready (or one is stuck) and the preparation is over. */
  let gone = false;
  const giveGo = (): void => {
    if (gone) return;
    const first = groupsOf(w, 0).filter((x) => lanes.has(x.id) && x.task && x.members.length > 0);
    if (first.length === 0) return;
    if (!first.some((x) => x.state === 'blocked') && !first.every((x) => x.state === 'ready' || x.state === 'engaged')) return;
    if (first.some((x) => preparationOf(w, x.id) === 'firing')) return;
    gone = true;
    for (const x of groupsOf(w, 0)) if (lanes.has(x.id) && x.task?.go === false) x.task.go = true;
  };
  /**
   * The defender's answer to a break-in, BY THE FORCE PLAN'S RULE (forcePlanInput `counter`, forcePlan `breakIn`; here by hand because the
   * drill's tasks are the player's): a body inside is at least 4 known units behind the ground a group holds, the weakest one first (as
   * forcePlanInput is to read it; ThreatRecord.inPocket read 1500 - 2200 inside before the attack had its go). The reserve
   * strikes when it is worth PLAN.counterRatio times what is inside; else the group the enemy broke into goes back to its fallback line. One
   * answer per break-in: judged again when the blow is blocked or gone, or the break-in is at another group's ground; when he is gone the
   * reserve goes back to its post.
   */
  const resAt = { x: c.x + BT.defLineX + 350, z: c.z };
  const reserveTask = (x: BattleGroup): void => { setTask(w, x, { kind: 'reserve', area: { a: { ...resAt }, b: { ...resAt }, depthM: 150 }, facing: Math.PI, level: 3, byPlayer: true }); };
  let breakIn: { stretch: number; strike: boolean; at: number; pos: V2 } | null = null;
  const answers: { t: number; enemy: number; reserve: number; answer: string }[] = [];
  const defenderAnswers = (): void => {
    const worthOf = (x: BattleGroup): number => x.members.reduce((n, id) => { const u = w.units.get(id); return n + (u && u.hp > 0 ? unitValue(u) : 0); }, 0);
    const res = byZ(groupsOf(w, 1), 'armour').filter((x) => x.state !== 'spent' && x.state !== 'cut');
    const blow = res.filter((x) => x.task?.kind === 'attack');
    const now = Math.round(w.time - start);
    const line = byZ(groupsOf(w, 1), 'infantry').filter((x) => x.task?.kind === 'hold');
    const inside = line.map((x) => {
      const a = x.task!.area;
      const us = w.aliveUnits.filter((u) => u.owner === 0 && manoeuvre(u) && w.knows(1, u) && u.pos.x > a.a.x && u.pos.z >= Math.min(a.a.z, a.b.z) && u.pos.z < Math.max(a.a.z, a.b.z));
      return { own: x, n: us.length, worth: us.reduce((q, u) => q + unitValue(u), 0), pos: { x: us.reduce((q, u) => q + u.pos.x, 0) / Math.max(1, us.length), z: us.reduce((q, u) => q + u.pos.z, 0) / Math.max(1, us.length) } };
    }).filter((b) => b.n >= 4);
    const threat = inside.sort((p, q) => p.worth - q.worth || p.own.id - q.own.id)[0];
    if (!threat) {
      if (breakIn) { answers.push({ t: now, enemy: 0, reserve: 0, answer: 'he is gone' }); breakIn = null; for (const x of blow) reserveTask(x); }
      return;
    }
    const own = threat.own;
    const failed = !!breakIn?.strike && blow.length > 0 && blow.every((x) => x.state === 'blocked');
    const lost = !!breakIn?.strike && blow.length === 0 && breakIn.at < now;
    if (!breakIn || breakIn.stretch !== own.id || failed || lost) {
      const have = res.reduce((n, x) => n + worthOf(x), 0);
      const strike = !failed && !lost && have >= threat.worth * PLAN.counterRatio;
      const was = breakIn;
      breakIn = { stretch: own.id, strike, at: now, pos: { ...threat.pos } };
      if (!was || was.strike !== strike || was.stretch !== breakIn.stretch) answers.push({ t: now, enemy: Math.round(threat.worth), reserve: Math.round(have), answer: strike ? 'strike' : failed ? 'the blow was blocked: fallback' : 'fallback' });
      if (!strike) {
        for (const x of blow) reserveTask(x);
        const t = own.task;
        if (t?.fallback && t.area.a.x < c.x + BT.villageX - 1) setTask(w, own, { kind: 'hold', area: { ...t.fallback }, facing: Math.PI, level: 3, byPlayer: true });
      }
    }
    if (!breakIn.strike) return;
    // (the same task while he stands within its ground: the plan's rule for one area)
    const moved = Math.hypot(threat.pos.x - breakIn.pos.x, threat.pos.z - breakIn.pos.z) > 300;
    if (moved) breakIn.pos = { ...threat.pos };
    const p = breakIn.pos;
    for (const x of res) if (moved || x.task?.kind !== 'attack') setTask(w, x, { kind: 'attack', echelon: 1, area: { a: { ...p }, b: { ...p }, depthM: 300 }, facing: Math.atan2(p.z - resAt.z, p.x - resAt.x), axis: [{ ...resAt }, { ...p }], level: 2, byPlayer: true });
  };
  const giveGroupTasks = (): string => {
    const dg = groupsOf(w, 1);
    const di = byZ(dg, 'infantry');
    di.forEach((x, k) => { const [z0, z1] = split(di, BT.lineHalfM, k); setTask(w, x, { kind: 'hold', area: { a: { x: c.x + BT.defLineX, z: z0 }, b: { x: c.x + BT.defLineX, z: z1 }, depthM: 80 }, fallback: { a: { x: c.x + BT.villageX, z: z0 }, b: { x: c.x + BT.villageX, z: z1 }, depthM: 80 }, facing: Math.PI, level: 3, byPlayer: true }); });
    for (const x of byZ(dg, 'armour')) reserveTask(x);
    const ag = groupsOf(w, 0);
    const ai = byZ(ag, 'infantry');
    // (the attack's front: 600 m for the infantry groups together; LAB_BT_HALF sets its half-width, for the frontage experiment)
    const halfFront = Number(process.env.LAB_BT_HALF ?? 300);
    // the first echelon: the half of the infantry groups nearest the axis, side by side, each as wide as it fills (lanes two squads deep);
    // the second: the others, on the shoulders of the entry (the whole stretch of the front, cut among them)
    const near = [...ai].sort((p, q) => Math.abs(p.centre.z - c.z) - Math.abs(q.centre.z - c.z) || p.id - q.id);
    const lead = near.slice(0, Math.max(1, Math.ceil(ai.length / 2))).sort((p, q) => p.centre.z - q.centre.z || p.id - q.id);
    const widths = lead.map((x) => Math.ceil(x.members.filter((id) => w.units.get(id)?.def.id === 'infantry').length / 2) * 30);
    let z0 = c.z - widths.reduce((p, q) => p + q, 0) / 2;
    lead.forEach((x, k) => { const z: [number, number] = [z0, z0 + widths[k]]; z0 += widths[k]; lanes.set(x.id, z); attackTask(x, z[0], z[1], 0); });
    const rest = ai.filter((x) => !lead.includes(x));
    rest.forEach((x, k) => { const z = split(rest, halfFront, k); shoulders.push(x); shoulderTask(x, z[0], z[1]); });
    for (const x of byZ(ag, 'armour')) { const h = Math.min(100, halfFront); lanes.set(x.id, [c.z - h, c.z + h]); attackTask(x, c.z - h, c.z + h, 0); }
    giveGunTasks();
    return `groups: attacker ${ag.map((x) => `${x.kind}(${x.members.length})`).join(' ')} ; defender ${dg.map((x) => `${x.kind}(${x.members.length})`).join(' ')}`;
  };
  const giveOrder = (): string => {
    return giveGroupTasks();
  };
  let orderSaid = '';
  /** Rung 5: what each side's plan has in hand, a line where it changed, and its groups' tasks every 5 s. */
  const plans: PlanRow[] = [];
  const planSaid = ['', ''];
  const lostWorth = [0, 0];
  const worthAt = new Map<number, number>();
  /** What each was worth whole (as it was put down): the price of its loss. */
  const whole = new Map<number, number>();
  /** Tanks alone (docs/CUTOVER_6.md 7.2, item 11): side, row of the plan and phase -> tank-seconds with an enemy in range, those of them without rifles of ours within 200 m, tanks lost there. */
  const tanks: Record<string, [number, number, number]> = {};
  const tankWas = new Map<number, string>();
  const readTanks = (): void => {
    for (const o of [0, 1] as const) for (const x of groupsOf(w, o)) for (const id of x.members) {
      const u = w.units.get(id);
      if (!u || u.hp <= 0 || !u.def.id.endsWith('tank') || !u.primary) continue;
      if (!w.spatial.queryOwners(u.pos.x, u.pos.z, u.primary.range, 1 << (1 - o)).some((e) => e.hp > 0 && !e.routing)) { tankWas.delete(id); continue; }
      const foot = w.spatial.queryOwners(u.pos.x, u.pos.z, 200, 1 << o).some((e) => e.hp > 0 && e.def.id === 'infantry' && !e.routing);
      // (first: does its operation's first echelon hold foot at all?)
      const row = (w.factions[o].forcePlan?.given[x.id] ?? '-').replace(/:.*/, '');
      const with_ = row === 'attack' && !groupsOf(w, o).some((y) => y.kind === 'infantry' && y.members.length > 0 && (w.factions[o].forcePlan?.given[y.id] ?? '').startsWith('attack:')) ? ' (no foot in the first echelon)' : '';
      const k = `${o} ${row}${with_} ${groupPhase(x) ?? '-'}${foot ? '' : ' ALONE'}`;
      tankWas.set(id, k);
      const c = (tanks[k] ??= [0, 0, 0]);
      c[0]++; if (!foot) c[1]++;
    }
    for (const [id, k] of tankWas) if (!w.unitAlive(id)) { tanks[k][2]++; tankWas.delete(id); }
  };
  const readPlans = (t: number): void => {
    readTanks();
    for (const u of [...atk, ...def]) { if (alive(u)) { worthAt.set(u.id, unitValue(u)); if (!whole.has(u.id)) whole.set(u.id, unitValue(u)); } else if (worthAt.has(u.id)) { lostWorth[u.owner] += whole.get(u.id)!; worthAt.delete(u.id); } }
    for (const o of [0, 1] as const) {
      const pm = w.factions[o].forcePlan;
      if (!pm) continue;
      const gs = groupsOf(w, o).filter((x) => x.members.length > 0);
      const line = [pm.op ? `${pm.op.option.kind}#${pm.op.option.id}/${pm.op.phase}${pm.op.through ? '/through' : ''}` : '-', pm.breakIn ? `${pm.breakIn.answer}@${pm.breakIn.stretch}` : '-', pm.ended?.length ? `${pm.ended[pm.ended.length - 1].at}` : '-', gs.map((x) => `${x.id}:${pm.given[x.id] ?? '-'}`).join(' ')].join(' | ');
      if (line === planSaid[o] && t % 5 !== 0) continue;
      planSaid[o] = line;
      const e = pm.ended?.[pm.ended.length - 1];
      const cl = pm.counterLog?.[pm.counterLog.length - 1];
      plans.push({
        t, side: o,
        op: pm.op ? { id: pm.op.option.id, kind: pm.op.option.kind, since: Math.round(pm.op.since - start), entry: [Math.round(pm.op.option.entry.x - c.x), Math.round(pm.op.option.entry.z - c.z)], enemy: Math.round(pm.op.option.enemy), through: !!pm.op.through } : null,
        ended: e ? { id: e.id, reason: e.reason, at: Math.round(e.at - start), detail: e.detail ?? '' } : null,
        breakIn: pm.breakIn ? { ...pm.breakIn, at: Math.round(pm.breakIn.at - start) } : null, counter: cl ? { ...cl, at: Math.round(cl.at - start) } : null,
        groups: gs.map((x) => [x.id, x.kind, Math.round(x.centre.x - c.x), Math.round(x.centre.z - c.z), pm.given[x.id] ?? '', x.state, groupPhase(x) ?? '', Math.round(x.members.reduce((n, id) => n + (worthAt.get(id) ?? 0), 0)), short(x.reason)]),
        lost: [Math.round(lostWorth[0]), Math.round(lostWorth[1])],
        // (the enemy's rifles east of the line and how deep, for the entry: x of each past the line, z)
        in: A.filter((u) => alive(u) && !u.routing && X(u) > BT.defLineX + BT.pastM).map((u) => [Math.round(X(u) - BT.defLineX), Math.round(Z(u)), Math.round(unitValue(u))]),
        places: w.objectives.filter((q, k) => q.owner === 0 && first[k] !== 0).length,
      });
    }
  };
  if (orderAt === 0) { orderSaid = giveOrder(); orderAt = -1; }

  const rec = new WarRecorder(w, sc.durationS);
  const stageAt = new Map<number, number[]>(A.map((u) => [u.id, STAGES.map((_, i) => (i === 0 ? 0 : -1))]));
  const at0 = new Map<number, V2>(A.map((u) => [u.id, { ...u.pos }]));
  const prevX = new Map<number, number>(A.map((u) => [u.id, u.pos.x]));
  const prevOwner = new Map<number, string>(A.map((u) => [u.id, ownerOf(u)]));
  const homeZ = new Map<number, number>(D.map((u) => [u.id, Z(u)]));
  const wasRouting = new Map<number, boolean>();
  const stuckAt: Record<string, Record<string, number>> = {};
  const lostS: Record<string, number> = {};
  const allS: Record<string, number> = {};
  const ownerChanges: Record<string, number> = {};
  const series: Sample[] = [];
  const film: Frame[] = [];
  const track: number[][] = [];
  const trackKeys: string[] = [];
  const trackOn = process.env.LAB_BT_TRACK === '1';
  const routs: Rout[] = [];
  const taskLines: string[] = [];
  const defLines: string[] = [];
  const places1 = w.objectives.filter((o) => o.owner === 1 && Math.abs(o.pos.z - c.z) <= 700);
  let shortS = 0;
  let advancingS = 0;
  let gapS = NaN;
  let gapOpenS = 0;
  let gapMax = 0;
  let pastMax = 0;
  let takenS = NaN;
  let depth120 = NaN;
  let depthMax = -Infinity;
  let reserveStartS = NaN;
  let follow: { at: number; past: number[]; echelon: Set<number>; reasons: Record<string, number>; tasks: string } | null = null;
  const reserveIds = new Set(def.filter((u) => manoeuvre(u) && X(u) > BT.defLineX + 250).map((u) => u.id));
  const reserveAt0 = new Map<number, V2>(def.filter((u) => reserveIds.has(u.id)).map((u) => [u.id, { ...u.pos }]));
  let reserveFireS = NaN;

  const groupLine = (o: 0 | 1): string => groupsOf(w, o).map((x) => `${x.name} ${x.kind}(${x.members.length}) ${x.task?.kind ?? 'no task'}${o === 0 && stageOf.has(x.id) ? ` stage ${stageOf.get(x.id)}` : ''}: ${x.state} / ${groupPhase(x) ?? '-'} (${short(x.reason)})${o === 1 ? ` x${Math.round(x.centre.x - c.x)}` : ''}`).join(' ; ') || 'no group';
  const ticks = sc.durationS * w.tickHz;
  for (let i = 0; i < ticks && !w.result; i++) {
    step(m);
    rec.tick();
    w.fx.length = 0;
    if (w.tick % w.tickHz !== 0) continue;
    const t = Math.round(w.time - start);
    w.factions.forEach((f, k) => { f.p = money[k].p; f.m = money[k].m; });
    if (!sc.realSupply) for (const u of w.aliveUnits) if (u.hp > 0) { u.ammo = 1; fillRounds(u); }
    if (sc.led) readPlans(t);
    if (orderAt >= 0 && t >= orderAt) { orderSaid = giveOrder(); orderAt = -1; }
    if (orderAt < 0) { giveGo(); giveGunTasks(); if (sc.counter) defenderAnswers(); }
    // (6.0 groups: a group that took the first row goes on to the place in depth, as the force plan would send it)
    // (the entry is made: the second echelon goes)
    // (the shoulders go when the entry has begun: an infantry group of the first echelon is in its assault and in contact, or a stage is taken)
    if (orderAt < 0 && ([...stageOf.values()].some((v) => v >= 1) || groupsOf(w, 0).some((y) => y.kind === 'infantry' && lanes.has(y.id) && groupPhase(y) === 'assault' && y.state === 'engaged'))) for (const x of shoulders) if (x.task && x.task.go === false) x.task.go = true;
    // (a shoulder is clear: the second echelon follows the enemy to the row he went back to, as wide as before)
    if (orderAt < 0) for (const x of shoulders) if (x.state === 'done' && (shoulderStage.get(x.id) ?? 9) < 1) { const z = shoulderZ.get(x.id)!; shoulderTask(x, z[0], z[1], shoulderStage.get(x.id)! + 1); }
    if (orderAt < 0) for (const x of groupsOf(w, 0)) if (x.state === 'done' && (stageOf.get(x.id) ?? 9) < 3 && lanes.has(x.id)) { const z = lanes.get(x.id)!; attackTask(x, z[0], z[1], stageOf.get(x.id)! + 1); }
    unitS += A.filter(alive).length + D.filter(alive).length;
    for (const u of squadIds) {
      let box: string;
      let dx = 0;
      if (!alive(u)) box = 'dead';
      else {
        dx = u.pos.x - (lastX.get(u.id) ?? u.pos.x);
        lastX.set(u.id, u.pos.x);
        const gx = groupsOf(w, 0).find((x) => x.members.includes(u.id));
        const stage = (gx ? `${groupPhase(gx) ?? 'no plan'}${gx.task && (groupPhase(gx) === 'over' || groupPhase(gx) === 'stand') ? `(${gx.task.kind})` : ''}` : 'no group');
        const fire = w.time - u.lastFiredAt <= 3 ? '+fire' : '';
        let motion: string;
        if (u.routing) motion = 'rout';
        else if (dx >= 1) motion = 'fwd';
        else if (dx <= -1) motion = `back ${u.act6?.p.kind ?? '-'}/${short(u.act6?.p.status)}`;
        else if (u.moraleState === 'pinned') motion = 'halt pinned';
        else motion = `halt ${u.act6?.p.kind ?? '-'}/${short(u.act6?.p.status)}${u.order6 && u.order6.role === 'assault' && inArea(u.pos, u.order6.area) ? ' in its lane' : ''}`;
        box = `${stage} | ${motion}${fire}`;
        // (the second echelon's squads apart: where they are, whether an enemy is in reach, whether they fire)
        if (gx && gx.task?.echelon === 1) {
          const far = u.pos.x < c.x + BT.defLineX - 300 ? 'short of the line by 300 m+' : u.pos.x < c.x + BT.defLineX - 60 ? 'before the line' : u.pos.x <= c.x + BT.defLineX + 120 ? 'on the line' : 'beyond the line';
          const reach = u.primary && w.spatial.queryOwners(u.pos.x, u.pos.z, u.primary.range, 1 << 1).some((e) => e.hp > 0) ? 'enemy in reach' : 'no enemy in reach';
          const sb = (budget[`SH ${groupPhase(gx)}${gx.task.go === false ? '(no go)' : ''} | ${far} | ${reach} | ${u.routing ? 'rout' : dx >= 1 ? 'fwd' : dx <= -1 ? 'back' : `halt ${u.act6?.p.kind ?? '-'}/${short(u.act6?.p.status)}`}${fire}`] ??= [0, 0]);
          sb[0]++; sb[1] += dx;
        }
      }
      const b = (budget[box] ??= [0, 0]);
      b[0]++; b[1] += dx;
    }
    // (both structures: the attacker's living squads, and those that fired within 3 s)
    for (const u of A) if (alive(u) && u.def.id === 'infantry') { squads.s++; if (w.time - u.lastFiredAt <= 3) squads.fire++; }
    for (const x of groupsOf(w, 0)) {
      if (groupPhase(x) !== 'assault' || !x.task) continue;
      const still = enemyNear(w, 0, { x: (x.task.area.a.x + x.task.area.b.x) / 2, z: (x.task.area.a.z + x.task.area.b.z) / 2 }, 500) > 0; // (known enemy within 500 m of the objective's middle: the line before it included)
      for (const id of x.members) {
        const u = w.units.get(id);
        if (!u || u.hp <= 0 || !u.order6) continue;
        const fired = w.time - (u.lastFiredAt ?? -99) <= 3;
        if (u.order6.role === 'base') {
          idle.baseS++; if (!fired) idle.baseSilentS++;
          // (is it where it was sent, and does it reach a living enemy from there?)
          if (inArea(u.pos, u.order6.area)) idle.baseInAreaS++;
          let near = Infinity;
          for (const e of D) if (alive(e)) near = Math.min(near, Math.hypot(e.pos.x - u.pos.x, e.pos.z - u.pos.z));
          const reach = u.primary?.range ?? 0;
          // (the honest share: only while a living enemy stands on the ground the group goes for now)
          const tg = x.exec?.ground ?? x.task.area;
          if (D.some((e) => alive(e) && inArea(e.pos, tg))) { idle.baseEnemyOnTargetS++; if (fired) idle.baseEnemyOnTargetFireS++; if (near <= reach) idle.baseEnemyOnTargetInReachS++; }
          if (near <= reach) { idle.baseInReachS++; if (!fired) idle.baseInReachSilentS++; if (u.targetId == null) idle.baseInReachNoTargetS++; }
          else if (near < Infinity) idle.baseGapSumM += near - reach;
        }
        if (u.order6.role !== 'assault') continue;
        idle.assaultS++;
        if (still && inArea(u.pos, u.order6.area) && enemyNear(w, 0, u.pos, 150) <= 0) { idle.clearS++; if (!fired) idle.clearSilentS++; }
      }
    }
    // (a blocked group gets its attack again as the plan gives it: when the echelon is FED, another attacking group that is not itself blocked or
    // spent having come up within 300 m of it, and none of it is pinned or broken. Alone it holds: no re-give a second later)
    const fed = (x: BattleGroup): boolean => groupsOf(w, 0).some((y) => y.id !== x.id && lanes.has(y.id) && y.state !== 'blocked' && y.state !== 'spent' && Math.hypot(y.centre.x - x.centre.x, y.centre.z - x.centre.z) <= 300);
    if (orderAt < 0) for (const x of groupsOf(w, 0)) if (x.state === 'blocked' && lanes.has(x.id) && fed(x) && !x.members.some((id) => { const u = w.units.get(id); return !!u && u.hp > 0 && (u.routing || u.moraleState === 'pinned'); })) { const z = lanes.get(x.id)!; attackTask(x, z[0], z[1], stageOf.get(x.id) ?? 0); retasked++; }

    const liveA = A.filter(alive);
    const liveD = D.filter(alive);
    const enemyOf = (u: Unit, r: number): boolean => w.spatial.queryOwners(u.pos.x, u.pos.z, r, 1 << 1).some((e) => e.hp > 0 && manoeuvre(e));
    let past = 0;
    for (const u of A) {
      const st = stageAt.get(u.id)!;
      const mark = (k: Stage): void => { const j = STAGES.indexOf(k); if (st[j] < 0) st[j] = t; };
      const top = (): number => { let h = 0; for (let j = 0; j < st.length; j++) if (st[j] >= 0) h = j; return h; };
      if (!alive(u)) {
        add(allS, `${prevOwner.get(u.id)} | dead`);
        if (st[STAGES.indexOf('pastLine')] < 0) { add(lostS, `${prevOwner.get(u.id)} | dead`); shortS++; }
        add((stuckAt[STAGES[top()]] ??= {}), `${prevOwner.get(u.id)} | dead`);
        continue;
      }
      const x = X(u);
      const own = ownerOf(u);
      if (own !== prevOwner.get(u.id)) { add(ownerChanges, `${prevOwner.get(u.id)} > ${own}`); prevOwner.set(u.id, own); }
      if (attacking(u)) {
        if (st[1] < 0) at0.set(u.id, { ...u.pos });
        mark('assigned');
        const gx = groupsOf(w, 0).find((y) => y.members.includes(u.id));
        if (gx && groupPhase(gx) !== 'form' && groupPhase(gx) !== undefined) mark('formed');
      }
      const p0 = at0.get(u.id)!;
      if (st[1] >= 0 && Math.hypot(u.pos.x - p0.x, u.pos.z - p0.z) >= BT.onWayM) mark('onWay');
      if (st[1] >= 0 && x >= BT.startLineX + BT.startM) mark('overStart');
      if (enemyOf(u, BT.nearM)) mark('within400');
      if (u.primary && enemyOf(u, u.primary.range)) mark('inRange');
      if (u.targetId !== null) mark('seesTarget');
      if (w.time - u.lastFiredAt <= 1) mark('fires');
      if (x >= BT.defLineX - BT.enterM) mark('entersLine');
      if (x >= BT.defLineX + BT.pastM) { mark('pastLine'); past++; }
      if (places1.some((o) => Math.hypot(o.pos.x - u.pos.x, o.pos.z - u.pos.z) <= BT.objectiveM)) mark('objective');
      const adv = u.pos.x - prevX.get(u.id)! >= BT.advanceM;
      prevX.set(u.id, u.pos.x);
      const why = reasonOf(w, u, adv);
      add(allS, why);
      if (st[STAGES.indexOf('pastLine')] < 0) {
        shortS++;
        if (adv && !u.routing) advancingS++; else add(lostS, why);
      }
      if (!adv || u.routing) add((stuckAt[STAGES[top()]] ??= {}), why);
      if (follow && follow.echelon.has(u.id) && t - follow.at <= BT.followS) add(follow.reasons, why);
    }
    pastMax = Math.max(pastMax, past);
    for (const u of [...A, ...D]) {
      const was = wasRouting.get(u.id) ?? false;
      const now = alive(u) && u.routing;
      if (now && !was && routs.length < 300) routs.push({ t, side: u.owner, cls: u.def.id, x: Math.round(X(u)), z: Math.round(Z(u)), cause: w.time - u.lastDamagedAt <= 5 ? `under fire (hp ${Math.round((100 * u.hp) / u.def.maxHp)} %, suppression ${Math.round(u.suppression)})` : `not hit for ${Math.round(Math.min(999, w.time - u.lastDamagedAt))} s (morale ${Math.round(u.morale)}, suppression ${Math.round(u.suppression)})` });
      wasRouting.set(u.id, now);
    }
    taskLines.push(groupLine(0));
    defLines.push(groupLine(1));
    if (Number.isNaN(reserveStartS) && [...reserveIds].some((id) => { const u = w.unitAlive(id); const p = reserveAt0.get(id)!; return !!u && Math.hypot(u.pos.x - p.x, u.pos.z - p.z) > 40; })) reserveStartS = t;
    if (Number.isNaN(reserveFireS) && [...reserveIds].some((id) => { const u = w.unitAlive(id); return !!u && w.time - u.lastFiredAt <= 1; })) reserveFireS = t;
    const taken = w.objectives.filter((o, k) => o.owner === 0 && first[k] !== 0).length;
    if (taken > 0 && Number.isNaN(takenS)) takenS = t;

    // The defender's line in the drill's width.
    const steady = liveD.filter((u) => !u.routing && Math.abs(X(u) - BT.defLineX) <= BT.bandM).map(Z).filter((z) => Math.abs(z) <= BT.lineHalfM + BT.coverM).sort((a, b) => a - b);
    let gap = 0;
    let gapZ = 0;
    let edge = -BT.lineHalfM;
    for (const z of [...steady, Infinity]) {
      const lo = Math.min(BT.lineHalfM, z - BT.coverM);
      if (lo - edge > gap) { gap = lo - edge; gapZ = (lo + edge) / 2; }
      edge = Math.max(edge, z + BT.coverM);
      if (edge >= BT.lineHalfM) break;
    }
    gap = Math.max(0, gap);
    if (gap >= BT.gapM) {
      gapOpenS++;
      if (Number.isNaN(gapS)) {
        gapS = t;
        follow = { at: t, past: [], echelon: new Set(liveA.filter((u) => !enemyOf(u, BT.nearM)).map((u) => u.id)), reasons: {}, tasks: groupLine(0) };
      }
    }
    gapMax = Math.max(gapMax, gap);
    if (follow && [30, 60, 90].includes(t - follow.at)) { follow.past.push(past); if (t - follow.at === 60) follow.tasks += `  ||  +60 s: ${groupLine(0)}`; }

    const xs = liveA.map((u) => X(u) - BT.defLineX).sort((a, b) => b - a);
    const lead = xs.length ? xs[Math.min(2, xs.length - 1)] : NaN;
    // (the tanks apart from the rifles: the infantry's median, the ground HELD = the foremost line on which three squads stand, the foremost tank)
    const inf = liveA.filter((u) => u.def.id === 'infantry' && !u.routing).map((u) => X(u) - BT.defLineX).sort((a, b) => b - a);
    const tanks = liveA.filter((u) => u.def.id.endsWith('tank')).map((u) => X(u) - BT.defLineX).sort((a, b) => b - a);
    const infMedian = inf.length ? median(inf) : NaN;
    const held = inf.length >= 3 ? inf[2] : NaN;
    const tankLead = tanks.length ? tanks[0] : NaN;
    if (Number.isFinite(lead)) depthMax = Math.max(depthMax, lead);
    if (t === 120) depth120 = lead;
    if (t % BT.sampleS === 0) {
      const fwd = liveA.filter((u) => X(u) - BT.defLineX >= median(xs));
      const cells = new Map<number, [number, number]>();
      let contactA = 0;
      for (const u of liveA) if (X(u) >= BT.defLineX - BT.contactM && !u.routing) { contactA++; const k = Math.floor(Z(u) / BT.cellM); (cells.get(k) ?? cells.set(k, [0, 0]).get(k)!)[0] += unitValue(u); }
      for (const u of liveD) if (Math.abs(X(u) - BT.defLineX) <= BT.bandM + 50 && !u.routing) { const k = Math.floor(Z(u) / BT.cellM); (cells.get(k) ?? cells.set(k, [0, 0]).get(k)!)[1] += unitValue(u); }
      // (a cell's defenders are also faced by the attackers of the two cells beside it: 300 m of the line see each other)
      const ratios = [...cells].filter(([, v]) => v[1] > 0).map(([k, v]) => ((cells.get(k - 1)?.[0] ?? 0) + v[0] + (cells.get(k + 1)?.[0] ?? 0)) / ((cells.get(k - 1)?.[1] ?? 0) + v[1] + (cells.get(k + 1)?.[1] ?? 0))).filter((r) => r > 0);
      const fire = (us: Unit[]): number => us.filter((u) => w.time - u.lastFiredAt <= 3).length;
      series.push({
        t, lead, infMedian, held, tankLead, median: median(xs), tail: quant(xs, 0.1), width: fwd.length > 1 ? quant(fwd.map(Z), 0.9) - quant(fwd.map(Z), 0.1) : 0,
        aliveA: liveA.length, aliveD: liveD.length, firingA: fire(liveA), firingD: fire(liveD),
        routingA: liveA.filter((u) => u.routing).length, routingD: liveD.filter((u) => u.routing).length,
        pinnedA: liveA.filter((u) => u.moraleState === 'pinned').length, pinnedD: liveD.filter((u) => u.moraleState === 'pinned').length,
        moraleA: mean(liveA.map((u) => u.morale)), suppressionA: mean(liveA.map((u) => u.suppression)), moraleD: mean(liveD.map((u) => u.morale)), suppressionD: mean(liveD.map((u) => u.suppression)),
        contactA, localMedian: median(ratios), localMax: ratios.length ? Math.max(...ratios) : NaN, nominal,
        gap, gapZ, past, inTrenchD: liveD.filter((u) => trenchProtection(u) !== null).length,
        shifted: liveD.filter((u) => Math.abs(homeZ.get(u.id)!) > BT.laneHalfM && Math.abs(Z(u)) <= BT.laneHalfM).length,
        assignedA: liveA.filter((u) => attacking(u)).length,
        slotX: median(liveA.flatMap((u) => (u.order6 ? [(u.order6.area.a.x + u.order6.area.b.x) / 2] : []))) - c.x - BT.defLineX,
        contactX: median((w.frontInfo[0]?.cells ?? []).filter((p) => Math.abs(p.z - c.z) <= BT.laneHalfM).map((p) => p.x)) - c.x - BT.defLineX,
      });
    }
    if (trackOn) {
      const row: number[] = [];
      for (const u of w.aliveUnits) {
        if (u.hp <= 0 || u.owner > 1) continue;
        const tg = u.targetId !== null ? w.units.get(u.targetId) : undefined;
        const fo = (u as { fireOrder?: { pos?: V2; at?: V2 } }).fireOrder;
        const fp = fo?.pos ?? fo?.at;
        const gx = u.owner === 0 ? groupsOf(w, 0).find((x) => x.members.includes(u.id)) : undefined;
        const key = gx ? `${gx.kind}#${gx.id} ${groupPhase(gx) ?? '-'}${gx.task?.echelon ? ' e1' : ''}${gx.task?.go === false ? ' nogo' : ''} ${gx.state} | ${u.order6?.role ?? '-'} | ${u.act6?.p.by ?? '-'}` : '';
        let ki = -1;
        if (key) { ki = trackKeys.indexOf(key); if (ki < 0) { ki = trackKeys.length; trackKeys.push(key); } }
        row.push(u.id, classes.indexOf(u.def.id), u.owner, Math.round(X(u) - BT.defLineX), Math.round(Z(u)), Math.round((100 * u.hp) / u.def.maxHp), u.routing ? 3 : u.moraleState === 'pinned' ? 2 : 0, w.time - u.lastFiredAt <= 1 ? 1 : 0, fp ? Math.round(fp.x - c.x - BT.defLineX) : tg ? Math.round(X(tg) - BT.defLineX) : 9999, ki);
      }
      track.push(row);
    }
    if (t % BT.filmS === 0 || t === 1) {
      const us: number[] = [];
      for (const u of w.aliveUnits) {
        if (u.hp <= 0 || u.owner > 1 || isCommander(u.def) && false) continue;
        us.push(Math.round(X(u)), Math.round(Z(u)), u.owner, classes.indexOf(u.def.id), u.routing ? 3 : u.moraleState === 'pinned' ? 2 : w.time - u.lastFiredAt <= 2 ? 1 : 0);
      }
      film.push({ t, u: us });
    }
  }
  const ranS = Math.round(w.time - start);
  const last = series[series.length - 1];
  const funnel = STAGES.map((stage, j) => { const ts = [...stageAt.values()].map((s) => s[j]).filter((x) => x >= 0); return { stage, n: ts.length, medianS: median(ts) }; });
  const record = rec.result(seed);
  const damage: Record<string, [number, number]> = {};
  for (const [k, v] of Object.entries(record.hits)) {
    const [, as, ac, , vs, vc] = k.split('|');
    if (as === vs) continue;
    const key = `${as}|${ac}|${vc}`;
    const r = (damage[key] ??= [0, 0]);
    r[0] += v[2]; r[1] += v[4];
  }
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(SECTOR_COUNT)) { const d = v - (count0[k] ?? 0); if (d !== 0) counts[k] = d; }
  counts[`order: ${orderSaid || 'none'}`] = 1;
  for (const [k, v] of Object.entries(budget)) { counts[`budget: ${k}`] = v[0]; counts[`budgetM: ${k}`] = Math.round(v[1]); }
  {
    // (is the lead alone? what still lives behind it, and who is with it)
    const liveA = squadIds.filter(alive);
    const leadX = Math.max(-Infinity, ...liveA.map((u) => u.pos.x));
    counts['end: defenders alive behind the lead'] = D.filter((u) => alive(u) && u.pos.x < leadX - 60).length;
    counts['end: defenders alive'] = D.filter(alive).length;
    counts[`end: broke through (ground held: third foremost infantry squad ${BROKE_M} m past the line): ${(series[series.length - 1]?.held ?? -Infinity) >= BROKE_M ? 'yes' : 'no'}`] = 1;
    counts['end: attacking squads within 150 m of the lead'] = liveA.filter((u) => leadX - u.pos.x <= 150).length;
    counts['end: attacking squads past the line'] = liveA.filter((u) => u.pos.x >= c.x + BT.defLineX).length;
    counts['end: attacking squads cut off'] = liveA.filter((u) => isCutOff(w, u)).length;
  }
  for (const [k, v] of Object.entries(EXEC_STATS)) counts[`orders: ${k}`] = v - (stats0[k] ?? 0);
  counts['orders: attacker and defender unit-minutes'] = Math.round(unitS / 60);
  for (const x of shoulders) {
    // (why a shoulder is not done: an enemy met before its area, known enemies standing on the area, its assault seats outside the area)
    const t = x.task; const e = x.exec;
    if (!t || !e) continue;
    const on = D.filter((u) => alive(u) && inArea(u.pos, t.area));
    const seats = x.members.map((id) => w.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && e.seats[u.id]?.role === 'assault');
    counts[`shoulder ${x.name} ${x.state}/${groupPhase(x)}: ground ${e.ground ? 'set' : 'none'}, defenders on its area ${on.length} (known ${on.filter((u) => w.knows(0, u)).length}, routing ${on.filter((u) => u.routing).length}), assault seats ${seats.length} of which in the area ${seats.filter((u) => inArea(u.pos, t.area)).length}, routing ${seats.filter((u) => u.routing).length}, aims ${Object.keys(e.aims ?? {}).length}`] = 1;
  }
  counts[`end: ${w.result ? `won by ${w.result.winners.join(',')} (${w.result.reason})` : 'no result'}`] = 1;
  counts['squads: unit-seconds'] = squads.s; counts['squads: firing within 3 s'] = squads.fire;
  if (retasked > 0) counts['groups: attack given again after blocked'] = retasked;
  for (const [k, v] of Object.entries(idle)) counts[`groups: ${k}`] = v;
  // (6.0 probe: where the members of a defender's group stand against their areas while it goes back, at the end)
  for (const x of groupsOf(w, 1)) if ((groupPhase(x) ?? '').startsWith('bound') || x.exec?.back) counts[`probe ${x.name} ${groupPhase(x)}: ` + x.members.map((id) => { const u = w.units.get(id); if (!u || u.hp <= 0 || !u.order6) return ''; const a = u.order6.area; return `${u.def.id}@${Math.round(u.pos.x - c.x)}->${Math.round((a.a.x + a.b.x) / 2 - c.x)}r${Math.round(a.depthM)} ${u.order6.role}/${u.order6.purpose}${u.routing ? ' ROUT' : ''} ${u.act6?.p.kind ?? '-'}/${short(u.act6?.p.status)}`; }).filter(Boolean).join(' | ')] = 1;
  Object.assign(FOCUS_AB, focus0);
  for (const u of A) { const v = u.dest; delete (u as { dest?: V2 | null }).dest; u.dest = v; }
  return {
    seed, ranS, units: n0, lost: [atk.filter((u) => !alive(u)).length, def.filter((u) => !alive(u)).length], n: A.length,
    funnel, stuckAt, lostS, allS, shortS, advancingS, series,
    infMedian300: last?.infMedian ?? NaN, held300: last?.held ?? NaN, tankLead300: last?.tankLead ?? NaN,
    depth120, depth300: last?.lead ?? NaN, depthMax, median300: last?.median ?? NaN,
    taken: w.objectives.filter((o, k) => o.owner === 0 && first[k] !== 0).length, takenS,
    gapS, gapOpenS, gapMax, pastEnd: last?.past ?? 0, pastMax,
    goalChanges, jumps, jumpsPerUnitMin: (jumps * 60) / Math.max(1, A.length * ranS), jumpsBy, jumpList: jumpList.sort((p, q) => q.m - p.m).slice(0, 60), ownerChanges,
    tasks: segments(taskLines), defence: segments(defLines),
    reserveStartS, reserveFireS,
    answers, ...(sc.led ? { plans, tanks } : {}), routs, follow: follow ? { past: follow.past, echelon: follow.echelon.size, reasons: follow.reasons, tasks: follow.tasks } : null,
    film, classes, ...(trackOn ? { track, trackKeys } : {}),
    ground: { halfX: g.halfX, halfZ: g.halfZ, trenches: trenches.flatMap((f) => [Math.round(f.pos.x - c.x), Math.round(f.pos.z - c.z)]), places: w.objectives.flatMap((o, k) => [Math.round(o.pos.x - c.x), Math.round(o.pos.z - c.z), first[k], o.owner]) },
    damage, counts, record: null,
  };
}
