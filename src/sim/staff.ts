import { copyDumps, type Dump, dumpsOf } from './supplyDumps';
import type { GameData } from '../data/types';
import { shareBridgeSites } from './bridgeSites';
import { bridgeCutVersion, ledger } from './bridgeLedger';
import type { Plane } from './air';
import { collapsedList, copyCollapsed, razedOf } from './buildings';
import type { DefenceBoard } from './defenceTable';
import { isSupplyTruck } from './formulas';
import type { FrontInfo } from './frontai';
import { preparationOf } from './groups/groupFires';
import { groupsOf } from './groups/battleGroups';
import type { UnitTask } from './groups/contracts';
import type { PlanMemory } from './groups/forcePlan';
import { copyTrenchMask, trenchMask, trenchRev } from './navWorks';
import { judgeForce, type Judgement } from './groups/forcePlanInput';
import { stormsCapital } from './groups/storms';
import { copyReports, infiltrationReports } from './infiltration';
import type { PactState } from './pactRules';
import { matchData } from './scale';
import type { SectorBoard } from './sectors';
import { STORM } from './stormGate';
import { isGarrisoned, rebind } from './structures';
import { copyCut, cutSince } from './supplyState';
import type { Bridge, Terrain } from './terrain';
import { mirrorRide } from './transportsnap';
import { aboard } from './rail';
import type { RailLine, TransportState } from './transportstate';
import type { MapDef } from './mapdef';
import type { Behavior, EconBuilding, Faction, Fort, FortKind, LogEntry, MatchConfig, Objective, Unit } from './types';
import { refit } from './upgradestats';
import type { V2 } from './vec';
import { TERRAIN_CHANGE_PAD_M, World } from './world';

/**
 * 6.1 THE STAFF: the force plan is judged beside the war, on a copy of it.
 *
 * At its look (groups/command6.ts) a side writes down what the plan reads (`StaffAsk`, plain data) and hands it over; at its order, a fixed
 * number of ticks later, it takes the answer. In between the judgement (forcePlanInput.judgeForce, a quarter of all the work of a big war) is
 * nobody's business in the war itself. WHO does it is a matter of the machine and never of the war:
 *   in the game     a thread of its own (staff.worker.ts, started by sim.worker.ts);
 *   everywhere else the same thread, at once (labs, tests, headless wars, or where a second thread cannot be had).
 * Both do the same with the same data: the judgement ALWAYS runs on a copy (`StaffCopy`), a World with navigation grids and caches of its own,
 * brought up to the look by the ask alone. So the same seed gives the same war with and without the thread, and if the answer is not
 * there at the order the war waits for it (`staffWait`) and never goes on without.
 *
 * What the plan reads and the ask does not carry is wrong on the copy: who adds a reading adds it here (tests/staff61.test.ts
 * holds the judgements of short wars on the copy against those on the war itself: it finds what matters there, not everything).
 */

const BEHAVIORS: readonly Behavior[] = ['rally', 'advance', 'hold', 'retreat', 'recover', 'routing', 'evacuate', 'garrison'];
/** One unit in the ask. `cut`: since when it is cut off from supply (-1: it is not); `flags`: FLAG. */
const U = { id: 0, owner: 1, def: 2, upg: 3, x: 4, z: 5, y: 6, heading: 7, hp: 8, ammo: 9, cover: 10, fired: 11, fort: 12, tank: 13, cut: 14, behavior: 15, flags: 16 } as const;
const U_STRIDE = 17;
const FLAG = { fixed: 1, routing: 2, wavering: 4, moving: 8, mounted: 16, aboard: 32, garrison: 64, task: 128, move: 256 } as const;
/** One work in the ask. */
const W = { id: 0, owner: 1, kind: 2, x: 3, z: 4, facing: 5, hp: 6, maxHp: 7, progress: 8, occupant: 9, bay: 10, tier: 11, ax: 12, az: 13, bx: 14, bz: 15 } as const;
const W_STRIDE = 16;

/** Cells of the terrain as they are now in a box (inclusive), for a copy that has a ground of its own. */
interface GroundPatch { readonly i0: number; readonly j0: number; readonly nx: number; readonly nz: number; readonly ground: Uint8Array; readonly heights: Float32Array; readonly water: Float32Array }

export interface StaffAsk {
  readonly side: number;
  readonly tick: number;
  readonly units: Float64Array;
  /** Own supply trucks on their way: the rest of it. */
  readonly ways: readonly (readonly [number, V2[]])[];
  readonly forts: { readonly rows: Float64Array; readonly kinds: readonly FortKind[]; readonly occupants: readonly (readonly [number, number[]])[] };
  /** All of them when their number has changed (or at the first ask), else what can change of each. */
  readonly objectives: { readonly all?: Objective[]; readonly owner: Int8Array; readonly contested: Uint8Array; readonly progress: readonly (readonly [number, Record<number, number>])[] };
  readonly lines: { readonly all?: RailLine[]; readonly cut: Uint8Array; readonly heldBy: Int8Array } | null;
  readonly econ: EconBuilding[];
  readonly dumps: readonly Dump[];
  readonly planes: Plane[];
  readonly factions: readonly FactionRow[];
  /** The side's own: its register, orders and what it knows. */
  readonly own: Pick<Faction, 'groups' | 'directive' | 'stance' | 'salvo'>;
  readonly sectors: readonly (readonly [number, SectorBoard | undefined])[];
  readonly defence: DefenceBoard | undefined;
  readonly m: PlanMemory;
  /** Group -> how the fires for its attack stand (groupFires.preparationOf; not in it: none). */
  readonly prep: readonly (readonly [number, ReturnType<typeof preparationOf>])[];
  readonly reports: ReturnType<typeof infiltrationReports>;
  readonly visible: Int32Array;
  readonly lastSeen: readonly (readonly [number, number, number, number])[];
  readonly pacts: PactState | null;
  readonly hostile: boolean[][];
  /** Where the enemy's ground is, when it has been read anew. */
  readonly front?: FrontInfo;
  /** What has changed of the ground since the last ask. `patches`, `bridges`: only for a copy with a ground of its own. */
  readonly ground: { readonly boxes: [V2, V2][]; readonly patches?: GroundPatch[]; readonly bridges?: { list: Bridge[]; rev: number } };
  readonly cuts?: { readonly cut: Uint8Array; readonly state: Uint8Array; readonly version: number };
  readonly collapsed?: number[];
  /** Where finished trenches cost vehicles their way (navWorks.ts), when that has changed. */
  readonly trenches?: Uint8Array;
}

export interface StaffAnswer extends Judgement {
  readonly side: number;
  readonly tick: number;
  /** What is told to the side's log. */
  readonly notes: readonly Pick<LogEntry, 'faction' | 'key' | 'params' | 'severity'>[];
}

/** Who does it: gets each ask, and calls `done` with the answer, at once or later. */
export interface StaffDesk {
  /** Its copy has a ground of its own (another thread), which must be told what has changed of it. */
  readonly ownGround: boolean;
  send(ask: StaffAsk, done: (a: StaffAnswer) => void): void;
}

// ------------------------------------------------------------------------------------------------ the war's side

/** What the copy has been told already of the things that seldom change. */
interface Told { changes: number; bridges: number; cuts: number; collapsed: number; trenches: number; objectives: number; lines: number; readonly front: (FrontInfo | undefined)[] }
interface Office { desk: StaffDesk; told: Told; readonly open: Map<number, { readonly tick: number; answer?: StaffAnswer }>; wake: (() => void) | null }
const offices = new WeakMap<World, Office>();
const nothingTold = (): Told => ({ changes: 0, bridges: 0, cuts: 0, collapsed: 0, trenches: 0, objectives: -1, lines: -1, front: [] });

/** Who judges for this war from now on (before its first look; without it: the same thread, on a copy of this world). */
export function setStaff(world: World, desk: StaffDesk): void {
  offices.set(world, { desk, told: nothingTold(), open: new Map(), wake: null });
}

function officeOf(world: World): Office {
  let o = offices.get(world);
  if (!o) {
    setStaff(world, deskHere(world));
    o = offices.get(world)!;
  }
  return o;
}

/** The look of side `f` goes to the staff. */
export function askStaff(world: World, f: Faction, m: PlanMemory): void {
  const o = officeOf(world);
  const job: { readonly tick: number; answer?: StaffAnswer } = { tick: world.tick };
  o.open.set(f.id, job);
  o.desk.send(packAsk(world, f, m, o.told, o.desk.ownGround), (a) => {
    job.answer = a;
    o.wake?.();
  });
}

/** The answer to the last look of side `f`, once; null: it has not looked. */
export function takeStaff(world: World, f: Faction): StaffAnswer | null {
  const o = offices.get(world);
  const job = o?.open.get(f.id);
  if (!o || !job) return null;
  if (!job.answer) throw new Error('staff: the order came before the answer (staffWait was not asked)');
  o.open.delete(f.id);
  return job.answer;
}

/**
 * Does the next tick need an answer that is not there yet? Then the promise of it: whoever steps a war whose staff is a thread of
 * its own waits for it before he steps on. `needs`: the sides that order at that tick (command6.commandWait).
 */
export function staffWait(world: World, needs: (side: number) => boolean): Promise<void> | null {
  if (!staffMissing(world, needs)) return null;
  const o = offices.get(world)!;
  return new Promise((resolve) => { o.wake = () => { if (staffMissing(world, needs)) return; o.wake = null; resolve(); }; });
}

/** Is an answer missing that one of these sides needs? */
export function staffMissing(world: World, needs: (side: number) => boolean): boolean {
  const o = offices.get(world);
  if (!o) return false;
  for (const [side, job] of o.open) if (!job.answer && world.factions[side]?.alive && needs(side)) return true;
  return false;
}

/** What has been asked and is neither answered nor waited for (`waits`): the judgement has failed. The side goes without. */
export function dropAsks(world: World, waits: (side: number) => boolean): void {
  const o = offices.get(world);
  if (o) for (const [side, job] of o.open) if (!job.answer && !waits(side)) o.open.delete(side);
}

function packUnits(world: World, own: number): { units: Float64Array; ways: [number, V2[]][] } {
  const list = world.aliveUnits;
  const units = new Float64Array(list.length * U_STRIDE);
  const ways: [number, V2[]][] = [];
  const defs = defIndex(world.data);
  let o = 0;
  for (const u of list) {
    units[o + U.id] = u.id; units[o + U.owner] = u.owner; units[o + U.def] = defs.get(u.def.id)!; units[o + U.upg] = u.upg;
    units[o + U.x] = u.pos.x; units[o + U.z] = u.pos.z; units[o + U.y] = u.y; units[o + U.heading] = u.heading;
    units[o + U.hp] = u.hp; units[o + U.ammo] = u.ammo; units[o + U.cover] = u.cover; units[o + U.fired] = u.lastFiredAt;
    units[o + U.fort] = u.fortId ?? -1; units[o + U.tank] = u.ridingTankId ?? -1; units[o + U.cut] = cutSince(u) ?? -1;
    units[o + U.behavior] = BEHAVIORS.indexOf(u.behavior);
    units[o + U.flags] = (u.fixed ? FLAG.fixed : 0) | (u.routing ? FLAG.routing : 0) | (u.wavering ? FLAG.wavering : 0) | (u.moving ? FLAG.moving : 0) | (u.mounted ? FLAG.mounted : 0)
      | (aboard(u) ? FLAG.aboard : 0) | (isGarrisoned(u) ? FLAG.garrison : 0) | (u.order6 ? FLAG.task : 0) | (u.order6?.purpose === 'move' ? FLAG.move : 0);
    o += U_STRIDE;
    if (u.owner === own && u.hp > 0 && u.pathIdx < u.path.length && isSupplyTruck(u.def)) ways.push([u.id, u.path.slice(u.pathIdx)]);
  }
  return { units, ways };
}

function packForts(world: World): StaffAsk['forts'] {
  const rows = new Float64Array(world.forts.length * W_STRIDE);
  const kinds: FortKind[] = [];
  const occupants: [number, number[]][] = [];
  let o = 0;
  for (const w of world.forts) {
    let kind = kinds.indexOf(w.kind);
    if (kind < 0) kind = kinds.push(w.kind) - 1;
    rows[o + W.id] = w.id; rows[o + W.owner] = w.owner; rows[o + W.kind] = kind; rows[o + W.x] = w.pos.x; rows[o + W.z] = w.pos.z; rows[o + W.facing] = w.facing;
    rows[o + W.hp] = w.hp; rows[o + W.maxHp] = w.maxHp; rows[o + W.progress] = w.progress; rows[o + W.occupant] = w.occupant ?? -1; rows[o + W.bay] = w.bayId ?? -1; rows[o + W.tier] = w.tier ?? -1;
    rows[o + W.ax] = w.start?.x ?? NaN; rows[o + W.az] = w.start?.z ?? NaN; rows[o + W.bx] = w.end?.x ?? NaN; rows[o + W.bz] = w.end?.z ?? NaN;
    if (w.occupants) occupants.push([w.id, w.occupants]);
    o += W_STRIDE;
  }
  return { rows, kinds, occupants };
}

/** What everybody may know of a side, and what the judgement of any side reads of it. */
type FactionRow = Pick<Faction, 'id' | 'isPlayer' | 'cityIdx' | 'template' | 'difficulty' | 'alive' | 'popPresent' | 'autoCommand' | 'besieged' | 'raidGroups' | 'upgrades' | 'trucksUnderFire'>;
const factionRow = (f: Faction): FactionRow => ({
  id: f.id, isPlayer: f.isPlayer, cityIdx: f.cityIdx, template: f.template, difficulty: f.difficulty,
  alive: f.alive, popPresent: f.popPresent, autoCommand: f.autoCommand, besieged: f.besieged, raidGroups: f.raidGroups, upgrades: f.upgrades, trucksUnderFire: f.trucksUnderFire,
});

function packAsk(world: World, f: Faction, m: PlanMemory, told: Told, ownGround: boolean): StaffAsk {
  const os = world.objectives;
  const lines = world.transport?.lines;
  const boxes = world.terrainChanges.slice(told.changes);
  told.changes = world.terrainChanges.length;
  const bridges = ownGround && told.bridges !== world.terrain.bridgesRev ? { list: world.terrain.bridges, rev: world.terrain.bridgesRev } : undefined;
  told.bridges = world.terrain.bridgesRev;
  const cutsAt = bridgeCutVersion(world);
  const cuts = told.cuts !== cutsAt ? { cut: ledger(world).cut, state: ledger(world).state, version: cutsAt } : undefined;
  told.cuts = cutsAt;
  const fallen = razedOf(world.terrain).size;
  const collapsed = fallen !== told.collapsed ? collapsedList(world).slice(told.collapsed) : undefined;
  told.collapsed = fallen;
  const dug = trenchRev(world.terrain);
  const trenches = dug !== told.trenches ? trenchMask(world.terrain) : undefined;
  told.trenches = dug;
  const info = world.frontInfo[f.id];
  const front = info && told.front[f.id] !== info ? { cells: [], enemyDist: info.enemyDist, nx: info.nx, nz: info.nz, cell: info.cell } : undefined;
  told.front[f.id] = info;
  const prep: [number, ReturnType<typeof preparationOf>][] = [];
  for (const g of groupsOf(world, f.id)) { const p = g.task ? preparationOf(world, g.id) : 'none'; if (p !== 'none') prep.push([g.id, p]); }
  const members = world.pacts?.pact?.members;
  const ask: StaffAsk = {
    side: f.id, tick: world.tick, ...packUnits(world, f.id), forts: packForts(world),
    objectives: {
      ...(told.objectives !== os.length ? { all: os } : {}), owner: Int8Array.from(os, (o) => o.owner), contested: Uint8Array.from(os, (o) => (o.contested ? 1 : 0)),
      progress: os.map((o, i): [number, Record<number, number>] => [i, o.progress]).filter(([, p]) => { for (const _ in p) return true; return false; }),
    },
    lines: lines ? { ...(told.lines !== lines.length ? { all: lines } : {}), cut: Uint8Array.from(lines, (l) => (l.cut ? 1 : 0)), heldBy: Int8Array.from(lines, (l) => l.heldBy) } : null,
    econ: world.econ, dumps: dumpsOf(world), planes: world.planes,
    factions: world.factions.map(factionRow),
    own: { groups: f.groups, directive: f.directive, stance: f.stance, salvo: f.salvo },
    // (its own line, and those of its allies: forcePlanInput.planLine)
    sectors: world.factions.filter((e) => e === f || (!!members?.includes(f.id) && members.includes(e.id))).map((e): [number, SectorBoard | undefined] => [e.id, e.command.sectors]),
    defence: f.command.defence, m, prep, reports: infiltrationReports(f),
    visible: Int32Array.from(world.visibleTo[f.id]), lastSeen: Array.from(world.lastSeen[f.id], ([id, s]): [number, number, number, number] => [id, s.tick, s.pos.x, s.pos.z]),
    pacts: world.pacts, hostile: world.hostile, front,
    ground: { boxes, ...(ownGround ? { patches: boxes.map((b) => groundPatch(world.terrain, b)), bridges } : {}) }, cuts, collapsed, trenches,
  };
  told.objectives = os.length;
  told.lines = lines?.length ?? -1;
  return ask;
}

function groundPatch(t: Terrain, [a, b]: [V2, V2]): GroundPatch {
  const pad = TERRAIN_CHANGE_PAD_M;
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - pad) / t.cell));
  const i1 = Math.min(t.nx - 1, Math.ceil((Math.max(a.x, b.x) + pad) / t.cell));
  const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - pad) / t.cell));
  const j1 = Math.min(t.nz - 1, Math.ceil((Math.max(a.z, b.z) + pad) / t.cell));
  const nx = i1 - i0 + 1;
  const nz = j1 - j0 + 1;
  const p = { i0, j0, nx, nz, ground: new Uint8Array(nx * nz), heights: new Float32Array(nx * nz), water: new Float32Array(nx * nz) };
  for (let j = 0; j < nz; j++) {
    const from = (j0 + j) * t.nx + i0;
    p.ground.set(t.ground.subarray(from, from + nx), j * nx);
    p.heights.set(t.heights.subarray(from, from + nx), j * nx);
    p.water.set(t.waterSurface.subarray(from, from + nx), j * nx);
  }
  return p;
}

// ------------------------------------------------------------------------------------------------ the staff's side

const indexOfDefs = new WeakMap<GameData['units'], Map<string, number>>();
function defIndex(data: GameData): Map<string, number> {
  let m = indexOfDefs.get(data.units);
  if (!m) indexOfDefs.set(data.units, (m = new Map(data.unitOrder.map((id, i) => [id, i]))));
  return m;
}

function replace<T>(list: T[], by: readonly T[]): void {
  list.length = 0;
  for (const x of by) list.push(x);
}

/** The staff's copy of a war: as much of it as the judgement reads, as it was at the look of the last ask. */
export class StaffCopy {
  readonly world: World;
  private readonly ownGround: boolean;
  /** Whose ground this is, where it is not the copy's own. */
  private readonly shared: Terrain | null;

  /** `of`: over the ground of that world (the same thread); else a ground of its own, made from the config. */
  constructor(data: GameData, config: MatchConfig, of?: World, map?: MapDef) {
    this.ownGround = !of;
    this.shared = of?.terrain ?? null;
    if (of) {
      // (the same cells through another object: grids, fields and all that is kept by terrain are the copy's own)
      const terrain = Object.create(of.terrain) as Terrain;
      shareBridgeSites(of.terrain, terrain);
      const w = (this.world = new World(data, config, { map: of.map, terrain }));
      // (what is told only when it changes, as it is now: the thread may have been told it, and failed)
      replace(w.objectives, structuredClone(of.objectives));
      if (of.transport) w.transport = { lines: structuredClone(of.transport.lines) } as unknown as TransportState;
      const l = ledger(w);
      l.cut.set(ledger(of).cut);
      l.state.set(ledger(of).state);
      l.cutVersion = bridgeCutVersion(of);
      copyCollapsed(w, collapsedList(of), false);
      copyTrenchMask(terrain, trenchMask(of.terrain));
      w.frontInfo = [...of.frontInfo];
    } else {
      this.world = new World(data, config, map && { map });
      ledger(this.world); // (the bridge sites are those of the map as it was made)
    }
  }

  /** `ask` is the copy's own from here on: nobody else may hold anything of it. */
  judge(ask: StaffAsk): StaffAnswer {
    const w = this.world;
    this.apply(ask);
    const f = w.factions[ask.side];
    const prep = new Map(ask.prep);
    STORM.of = stormsCapital;
    w.log.length = 0;
    const j = judgeForce(w, f, ask.m, (id) => prep.get(id) ?? 'none');
    return { ...j, side: ask.side, tick: ask.tick, notes: w.log.map(({ faction, key, params, severity }) => ({ faction, key, params, severity })) };
  }

  /** The copy is brought up to the look of `ask`. */
  apply(ask: StaffAsk): void {
    const w = this.world;
    w.tick = ask.tick;
    // (the cells are the same ones; the counters of their changes are numbers, and each object has its own: core/ copies the object)
    if (this.shared) { w.terrain.surfaceRev = this.shared.surfaceRev; w.terrain.bridgesRev = this.shared.bridgesRev; }
    for (const row of ask.factions) {
      const f = w.factions[row.id];
      if (f) Object.assign(f, row, { groups: undefined, forcePlan: undefined });
      else w.factions.push({ ...row, command: {}, upgrades: { owned: 0 } } as unknown as Faction);
    }
    const f = w.factions[ask.side];
    Object.assign(f, ask.own, { forcePlan: ask.m });
    for (const e of w.factions) e.command.sectors = undefined;
    for (const [id, board] of ask.sectors) w.factions[id].command.sectors = board;
    f.command.defence = ask.defence;
    copyReports(f, ask.reports);
    this.ground(ask);
    this.places(ask);
    this.forts(ask.forts);
    this.units(ask);
    w.pacts = ask.pacts;
    ask.hostile.forEach((row, a) => { w.hostile[a] = row; });
    const vis = w.visibleTo[f.id];
    vis.clear();
    for (const id of ask.visible) vis.add(id);
    const seen = w.lastSeen[f.id];
    seen.clear();
    for (const [id, tick, x, z] of ask.lastSeen) seen.set(id, { tick, pos: { x, z } });
    if (ask.front) w.frontInfo[f.id] = ask.front;
    w.spatial.rebuild(w.aliveUnits);
  }

  private ground(ask: StaffAsk): void {
    const w = this.world;
    const t = w.terrain;
    if (ask.collapsed) copyCollapsed(w, ask.collapsed, this.ownGround);
    if (this.ownGround) for (const p of ask.ground.patches ?? []) for (let j = 0; j < p.nz; j++) {
      const to = (p.j0 + j) * t.nx + p.i0;
      t.ground.set(p.ground.subarray(j * p.nx, (j + 1) * p.nx), to);
      t.heights.set(p.heights.subarray(j * p.nx, (j + 1) * p.nx), to);
      t.waterSurface.set(p.water.subarray(j * p.nx, (j + 1) * p.nx), to);
    }
    if (this.ownGround && ask.ground.bridges) {
      replace(t.bridges, ask.ground.bridges.list);
      t.bridgesRev = ask.ground.bridges.rev;
    }
    if (ask.cuts) {
      const l = ledger(w);
      l.cut.set(ask.cuts.cut);
      l.state.set(ask.cuts.state);
      l.cutVersion = ask.cuts.version;
    }
    if (ask.trenches) copyTrenchMask(t, ask.trenches);
    for (const [a, b] of ask.ground.boxes) w.onTerrainChanged!(a, b);
  }

  private places(ask: StaffAsk): void {
    const w = this.world;
    if (ask.objectives.all) replace(w.objectives, ask.objectives.all);
    w.objectives.forEach((o, i) => { o.owner = ask.objectives.owner[i]; o.contested = ask.objectives.contested[i] === 1; o.progress = {}; });
    for (const [i, p] of ask.objectives.progress) w.objectives[i].progress = p;
    if (ask.lines) {
      if (ask.lines.all) w.transport = { lines: ask.lines.all } as unknown as TransportState;
      w.transport!.lines.forEach((l, i) => { l.cut = ask.lines!.cut[i] === 1; l.heldBy = ask.lines!.heldBy[i]; });
    }
    replace(w.econ, ask.econ);
    copyDumps(w, ask.dumps);
    replace(w.planes, ask.planes);
  }

  private forts({ rows, kinds, occupants }: StaffAsk['forts']): void {
    const w = this.world;
    const inside = new Map(occupants);
    const list: Fort[] = [];
    for (let o = 0; o < rows.length; o += W_STRIDE) {
      const none = (k: number): number | undefined => (rows[o + k] < 0 ? undefined : rows[o + k]);
      const at = (k: number): V2 | undefined => (Number.isNaN(rows[o + k]) ? undefined : { x: rows[o + k], z: rows[o + k + 1] });
      const id = rows[o + W.id];
      list.push({
        id, owner: rows[o + W.owner], kind: kinds[rows[o + W.kind]], pos: { x: rows[o + W.x], z: rows[o + W.z] }, facing: rows[o + W.facing], start: at(W.ax), end: at(W.bx),
        hp: rows[o + W.hp], maxHp: rows[o + W.maxHp], progress: rows[o + W.progress], occupant: none(W.occupant) ?? null, bayId: none(W.bay), tier: none(W.tier), occupants: inside.get(id),
      });
    }
    replace(w.forts, list);
  }

  private units(ask: StaffAsk): void {
    const w = this.world;
    const buf = ask.units;
    const order = w.data.unitOrder;
    for (const u of w.aliveUnits) u.hp = 0;
    // (in the order of the war's own list: whoever is nearest or first by it is the same one here)
    const list: Unit[] = [];
    for (let o = 0; o < buf.length; o += U_STRIDE) {
      const id = buf[o + U.id];
      const flags = buf[o + U.flags];
      const pos = { x: buf[o + U.x], z: buf[o + U.z] };
      let u = w.units.get(id);
      if (!u) u = w.spawnUnit(buf[o + U.owner], order[buf[o + U.def]], pos, { fixed: (flags & FLAG.fixed) !== 0, mirrorId: id });
      if (u.upg !== buf[o + U.upg]) refit(w, u, buf[o + U.upg]);
      u.pos.x = pos.x; u.pos.z = pos.z; u.y = buf[o + U.y]; u.heading = buf[o + U.heading]; u.hp = buf[o + U.hp]; u.ammo = buf[o + U.ammo];
      u.cover = buf[o + U.cover] as Unit['cover']; u.lastFiredAt = buf[o + U.fired]; u.fortId = buf[o + U.fort] < 0 ? null : buf[o + U.fort]; u.ridingTankId = buf[o + U.tank] < 0 ? null : buf[o + U.tank];
      u.behavior = BEHAVIORS[buf[o + U.behavior]];
      u.routing = (flags & FLAG.routing) !== 0; u.wavering = (flags & FLAG.wavering) !== 0; u.moving = (flags & FLAG.moving) !== 0; u.mounted = (flags & FLAG.mounted) !== 0;
      u.rail = (flags & FLAG.aboard) !== 0 ? u.rail ?? mirrorRide(u) : null;
      u.order6 = (flags & FLAG.task) !== 0 ? ({ purpose: (flags & FLAG.move) !== 0 ? 'move' : 'hold' } as UnitTask) : undefined;
      if (u.path.length > 0) { u.path = []; u.pathIdx = 0; }
      copyCut(u, buf[o + U.cut] < 0 ? null : buf[o + U.cut]);
      if ((flags & FLAG.garrison) !== 0) rebind(w, u);
      list.push(u);
    }
    w.removeDead();
    replace(w.aliveUnits, list);
    for (const [id, way] of ask.ways) w.units.get(id)!.path = way;
  }
}

/** The staff on the thread of the war: judged as soon as it is asked, on a copy over the same ground. */
export function deskHere(world: World): StaffDesk {
  let copy: StaffCopy | null = null;
  return {
    ownGround: false,
    send: (ask, done) => {
      copy ??= new StaffCopy(world.data, world.config, world);
      // (copied in and out: the two worlds share nothing that either of them changes)
      done(structuredClone(copy.judge(structuredClone(ask))));
    },
  };
}

// ------------------------------------------------------------------------------------------------ the thread

export type ToStaff = { t: 'open'; config: MatchConfig } | { t: 'ask'; ask: StaffAsk };
export type FromStaff = { t: 'answer'; answer: StaffAnswer } | { t: 'error'; message: string };

/** The staff in a thread of its own. When the thread fails its work is done here from then on (the copy starts anew: what it is asked is the same,
 * but what it keeps by age, sight and the enemy's field, is fresh; so after a failure the war may differ from one without). */
export function deskThere(worker: Worker, world: World, onFail: (message: string) => void): StaffDesk & { giveUp(why: string): void } {
  const waiting = new Map<number, { ask: StaffAsk; done: (a: StaffAnswer) => void }>();
  let here: StaffDesk | null = null;
  const fail = (message: string): void => {
    if (here) return;
    onFail(message);
    worker.terminate();
    here = deskHere(world);
    for (const { ask, done } of waiting.values()) here.send(ask, done);
    waiting.clear();
  };
  worker.onmessage = (e: MessageEvent<FromStaff>) => {
    const msg = e.data;
    if (msg.t === 'error') { fail(msg.message); return; }
    const w = waiting.get(msg.answer.side);
    waiting.delete(msg.answer.side);
    w?.done(msg.answer);
  };
  worker.onerror = (e) => fail(e.message);
  return {
    ownGround: true,
    giveUp: fail,
    send: (ask, done) => {
      if (here) { here.send(ask, done); return; }
      waiting.set(ask.side, { ask, done });
      worker.postMessage({ t: 'ask', ask } satisfies ToStaff);
    },
  };
}

/** The copy in the thread (staff.worker.ts): made from the config as the match itself is. */
export const openCopy = (base: GameData, config: MatchConfig, map?: MapDef): StaffCopy => new StaffCopy(matchData(base, config), config, undefined, map);
