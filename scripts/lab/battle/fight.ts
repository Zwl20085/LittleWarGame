import type { GameData } from '../../../src/data/types';
import { bindOccupant, placeStructure, type StructureKind } from '../../../src/sim/structures';
import { fillRounds } from '../../../src/sim/rounds';
import { ROCKET } from '../../../src/sim/rocketTeam';
import { COMMAND6_AB, type Area } from '../../../src/sim/groups/contracts';
import { dist, type V2 } from '../../../src/sim/vec';
import type { Unit } from '../../../src/sim/types';
import { at, setFront, squad, tick, work, type Field } from '../../../tests/fixtures/firefight';
import { FiresMeter, type Fires } from '../core/fires';
import type { WarRecord } from '../record/record';
import { WarRecorder } from '../record/recorder';
import { makeArena, refreshFrontInfo } from './arena';
import { costOf, LAYOUT, roster, type Scenario, type SideDef } from './scenario';

/** What one side had and lost in one fight. Money is P + M (units.csv). */
export interface SideResult {
  /** Unit type -> [fielded, killed, broken (alive but out of the fight)]. */
  readonly types: Readonly<Record<string, readonly [number, number, number]>>;
  readonly cost: number;
  /** Money lost: every unit's cost times the share of its strength it lost (a dead unit = its full cost). */
  readonly lost: number;
  /** Ammunition used, in supply units (share of a full load times the unit's supply_demand). */
  readonly ammo: number;
  readonly shots: number;
}

export interface FightResult {
  readonly win: 'a' | 'b' | 'none';
  /** Seconds from the first shot (or from the start, when nobody fired) to the end. */
  readonly t: number;
  readonly sides: readonly [SideResult, SideResult];
  /** Shooting events of foot squads / vehicles, and how many of them on the move. */
  readonly foot: readonly [number, number];
  readonly veh: readonly [number, number];
  /** Kills by arm and the guns' time (scenario key `fires`). */
  readonly fires?: Fires;
  /** What the war recorder kept (scenario key `record`, or --record). */
  readonly record?: WarRecord;
}

/** When a unit or a fight is out: strength share, seconds without a shot, seconds between front-info refreshes, placement scatter (m). */
export const FIGHT = { brokenHp: 0.2, quietS: 60, infoEveryS: 2, jitterM: 3, rowBackM: 25, maxHalfWidthM: 240, mortarBackM: 90, settleS: 2, trenchM: 12, groundAtSuppression: 15, areaM: 60 } as const;
const GUNS: ReadonlySet<string> = new Set(['howitzer', 'mortar']);
const isGun = (id: string): boolean => GUNS.has(id);

const broken = (u: Unit): boolean => u.hp <= u.def.maxHp * FIGHT.brokenHp || u.routing || u.behavior === 'retreat' || u.behavior === 'recover' || u.behavior === 'routing';

/** Place `i` of `n` in a line: across the front, further rows behind when the field is full. */
export function linePlace(n: number, i: number, spacingM: number = LAYOUT.spacingM): { z: number; back: number } {
  const perRow = Math.max(1, Math.floor((2 * FIGHT.maxHalfWidthM) / spacingM));
  const row = Math.floor(i / perRow);
  const inRow = Math.min(perRow, n - row * perRow);
  return { z: ((i % perRow) - (inRow - 1) / 2) * spacingM, back: row * FIGHT.rowBackM };
}

interface Placed { readonly units: Unit[]; readonly started: Map<number, number>; /** Attackers: each one's place across the front (m). */ readonly across: Map<number, number> | null }

function placeBuildings(f: Field, owner: 0 | 1, s: SideDef, lineX: number, facing: number): Unit[] {
  const kinds = s.buildings.flatMap((b) => Array.from({ length: b.n }, () => b));
  return kinds.flatMap((b, i) => {
    const p = at(f, lineX, linePlace(kinds.length, i).z * 2 + LAYOUT.spacingM / 2);
    const fort = placeStructure(f.world, owner, b.kind as StructureKind, p, facing);
    if (!fort) throw new Error(`no room for a ${b.kind}`);
    if (!b.crew) return [];
    const u = squad(f, owner, b.crew, fort.pos);
    if (!bindOccupant(f.world, u, fort)) throw new Error(`a ${b.crew} does not fit into a ${b.kind}`);
    return [u];
  });
}

/** Put one side on the field with its orders. Side a stands at -x and faces +x. */
function placeSide(f: Field, sc: Scenario, owner: 0 | 1, data: GameData): Placed {
  const s = owner === 0 ? sc.a : sc.b;
  const dir = owner === 0 ? 1 : -1;
  const lineX = (-dir * sc.range) / 2;
  const facing = owner === 0 ? 0 : Math.PI;
  const attack = s.posture === 'attack';
  const goalX = attack ? -lineX : lineX;
  setFront(f, owner, attack ? { posture: 'assault', mode: 'push', advancing: true, targetPos: at(f, goalX), slots: {} } : { posture: 'hold', mode: 'hold', targetPos: at(f, lineX), slots: {} });
  const housed = placeBuildings(f, owner, s, lineX, facing);
  const ids = roster(s, data);
  const line = ids.filter((id) => !isGun(id));
  const guns = ids.filter(isGun);
  const jitter = (): number => (s.cover === 'open' ? f.world.rngScatter.range(-FIGHT.jitterM, FIGHT.jitterM) : 0);
  // Stage E: the last flankN stand flankDeg round the enemy line's centre, at the same distance, in a row across their own line of fire.
  const nFront = Math.max(0, line.length - s.flankN);
  const th = (s.flankDeg * Math.PI) / 180;
  const men = line.map((id, i) => {
    const flanker = i >= nFront;
    const p = flanker ? linePlace(line.length - nFront, i - nFront, s.spacingM) : linePlace(nFront, i, s.spacingM);
    const x = lineX - dir * p.back;
    const pos = flanker
      ? at(f, -lineX + dir * (-Math.cos(th) * (sc.range + p.back) - Math.sin(th) * p.z), Math.sin(th) * (sc.range + p.back) - Math.cos(th) * p.z)
      : at(f, x + jitter(), p.z + jitter());
    if (s.cover !== 'open' && data.units.get(id)!.kind !== 'vehicle') work(f, owner, s.cover, pos, facing, FIGHT.trenchM).tier = s.level;
    return squad(f, owner, id, pos, attack ? at(f, goalX, p.z) : pos);
  });
  const crews = guns.map((id, i) => squad(f, owner, id, at(f, lineX - dir * Math.min(sc.gunsBack, id === 'mortar' ? FIGHT.mortarBackM : Infinity), linePlace(guns.length, i).z)));
  const units = [...men, ...crews, ...housed];
  for (const u of units) u.ammo = s.ammo;
  const rifles = units.filter((u) => ROCKET.types.includes(u.def.id));
  // (every third squad of the line, from the second on: spread over it)
  const wanted = s.launchers < 0 ? Math.round(rifles.length * ROCKET.share) : Math.min(s.launchers, rifles.length);
  for (let i = 0; i < wanted; i++) rifles[Math.floor(((i + 0.5) * rifles.length) / wanted)].launcher = true;
  for (const u of units) {
    fillRounds(u);
    if (s.nades >= 0) u.nades = Math.min(u.nades, s.nades);
  }
  if (s.suppressed > 0) for (const u of men) { u.suppression = s.suppressed; u.lastSuppressedAt = f.world.time; }
  const foeMid = at(f, -lineX);
  men.forEach((u, i) => {
    const nose = i >= nFront ? Math.atan2(foeMid.z - u.pos.z, foeMid.x - u.pos.x) : facing;
    if (i >= nFront || s.facing !== 0) u.heading = u.turret = nose + (s.facing * Math.PI) / 180;
    if (s.ready && u.def.setupSeconds > 0) { u.setup = 'set'; u.heading = u.turret = nose; }
  });
  return { units, started: new Map(units.map((u) => [u.id, u.ammo])), across: attack ? new Map(men.map((u, i) => [u.id, linePlace(line.length, i, s.spacingM).z])) : null };
}

/**
 * Stand-in for the front planner: an attack goes for where the enemy's unbroken line is now, every unit in its
 * place across the front. (With fixed goals two tank attacks drove past each other and the fight just ended.)
 */
function chase(f: Field, owner: 0 | 1, own: Placed, foe: Placed): void {
  if (!own.across) return;
  const live = foe.units.filter((u) => !broken(u) && !isGun(u.def.id));
  const marks = live.length > 0 ? live : foe.units.filter((u) => !broken(u));
  if (marks.length === 0) return;
  const mid = { x: marks.reduce((n, u) => n + u.pos.x, 0) / marks.length, z: marks.reduce((n, u) => n + u.pos.z, 0) / marks.length };
  const s = f.world.factions[owner].fronts[0];
  s.targetPos = mid;
  s.front = { ...mid };
  for (const [id, z] of own.across) s.slots[id] = { x: mid.x, z: mid.z + z };
  if (COMMAND6_AB.on) takeTasks(own, live.length > 0 ? live : marks, mid, owner === 0 ? 0 : Math.PI);
}

/** 6.0 command structure (COMMAND6_AB.on): what a battle group would give these units. The defender's area is round where it was put. */
function holdTasks(own: Placed, facing: number): void {
  for (const u of own.units) u.order6 = { groupId: 1, role: isGun(u.def.id) ? 'support' : 'line', purpose: isGun(u.def.id) ? 'fireSupport' : 'hold', area: { a: { ...u.pos }, b: { ...u.pos }, depthM: FIGHT.areaM }, facing, revision: 1 };
}

/** The attacker's lanes over the enemy's line; a squad whose lane is clear gets the ground of the nearest enemy who still fights. */
function takeTasks(own: Placed, foes: readonly Unit[], mid: V2, facing: number): void {
  const near = (p: V2, area: Area): boolean => Math.abs(p.x - area.a.x) <= area.depthM && p.z >= area.a.z - area.depthM && p.z <= area.b.z + area.depthM;
  for (const u of own.units) {
    const z = own.across?.get(u.id);
    const old = u.order6?.purpose === 'take' ? u.order6 : null;
    if (z === undefined || u.hp <= 0 || (old && foes.some((e) => near(e.pos, old.area)))) continue;
    const foe = foes.reduce((m, e) => (dist(e.pos, u.pos) < dist(m.pos, u.pos) ? e : m));
    const c = old ? foe.pos : { x: mid.x, z: mid.z + z };
    u.order6 = { groupId: 1, role: 'assault', purpose: 'take', area: { a: { x: c.x, z: c.z - 20 }, b: { x: c.x, z: c.z + 20 }, depthM: FIGHT.areaM }, facing, revision: (old?.revision ?? 0) + 1 };
  }
}

/** A side is out when every unit of its line is broken; a battery behind it counts only when it is all there is. */
function out(p: Placed): boolean {
  const line = p.units.filter((u) => !isGun(u.def.id));
  return (line.length > 0 ? line : p.units).every(broken);
}

function sideResult(f: Field, owner: 0 | 1, p: Placed, ammo: number): SideResult {
  const types: Record<string, [number, number, number]> = {};
  for (const u of p.units) {
    const t = (types[u.def.id] ??= [0, 0, 0]);
    t[0]++;
    if (u.hp <= 0) t[1]++;
    else if (broken(u)) t[2]++;
  }
  const shots = Object.values(f.world.stats.byType[owner]).reduce((n, r) => n + r.shots, 0);
  return {
    types, shots, ammo, cost: p.units.reduce((n, u) => n + costOf(u.def), 0),
    lost: p.units.reduce((n, u) => n + costOf(u.def) * (1 - Math.max(0, u.hp) / u.def.maxHp), 0),
  };
}

/** Counts what is fired, tick by tick (per-fight scratch, mutated in place). */
class Counter {
  foot: [number, number] = [0, 0];
  veh: [number, number] = [0, 0];
  ammo: [number, number] = [0, 0];
  firstShot = -1;
  lastShot = -1;
  constructor(private readonly units: readonly Unit[], private readonly held: Map<number, number>) {}

  /** After a tick that ran at time `t`. */
  read(t: number): void {
    for (const u of this.units) {
      if (u.lastFiredAt !== t) continue;
      if (this.firstShot < 0) this.firstShot = t;
      this.lastShot = t;
      const c = u.def.kind === 'infantry' ? this.foot : u.def.kind === 'vehicle' ? this.veh : null;
      if (c) { c[0]++; if (u.moving) c[1]++; }
      const had = this.held.get(u.id) ?? u.ammo;
      if (u.ammo < had) this.ammo[u.owner as 0 | 1] += (had - u.ammo) * u.def.supplyDemand;
      this.held.set(u.id, u.ammo);
    }
  }
}

/** One realisation of a scenario. The same scenario, data and seed give the same fight, on any worker. */
export function fight(sc: Scenario, data: GameData, seed: number): FightResult {
  const f = makeArena(data, sc.terrain, seed, sc.range / 2);
  const a = placeSide(f, sc, 0, data);
  const b = placeSide(f, sc, 1, data);
  refreshFrontInfo(f.world);
  if (sc.fires || (sc.record && sc.mode !== 'range')) {
    const meter = sc.fires ? new FiresMeter(f.world) : null;
    const rec = sc.record ? new WarRecorder(f.world, sc.durationS) : null;
    const r = battle(f, sc, a, b, () => { meter?.tick(); rec?.tick(); });
    return { ...r, ...(meter ? { fires: meter.result() } : {}), ...(rec ? { record: rec.result(seed) } : {}) };
  }
  return sc.mode === 'range' ? shootingRange(f, sc, a, b) : battle(f, sc, a, b);
}

function finish(f: Field, c: Counter, a: Placed, b: Placed, win: FightResult['win']): FightResult {
  const from = c.firstShot < 0 ? f.world.time : c.firstShot;
  return { win, t: f.world.time - from, sides: [sideResult(f, 0, a, c.ammo[0]), sideResult(f, 1, b, c.ammo[1])], foot: c.foot, veh: c.veh };
}

function battle(f: Field, sc: Scenario, a: Placed, b: Placed, each: () => void = () => undefined): FightResult {
  const w = f.world;
  const c = new Counter([...a.units, ...b.units], new Map([...a.started, ...b.started]));
  const start = w.time;
  if (COMMAND6_AB.on) {
    holdTasks(a, 0);
    holdTasks(b, Math.PI);
    chase(f, 0, a, b);
    chase(f, 1, b, a);
  }
  const every = Math.round(FIGHT.infoEveryS * w.tickHz);
  while (w.time - start < sc.durationS) {
    const now = w.time;
    tick(f);
    c.read(now);
    each();
    if (w.tick % every === 0) {
      refreshFrontInfo(w);
      chase(f, 0, a, b);
      chase(f, 1, b, a);
    }
    const [oa, ob] = [out(a), out(b)];
    if (oa || ob) return finish(f, c, a, b, oa && ob ? 'none' : oa ? 'b' : 'a');
    if (w.time - Math.max(start, c.lastShot) > FIGHT.quietS) break;
  }
  return finish(f, c, a, b, 'none');
}

/** Pure lethality: fresh standing shooters, one squad that stays put (it may go to ground), until it is broken. */
function shootingRange(f: Field, sc: Scenario, a: Placed, b: Placed): FightResult {
  const w = f.world;
  const target = b.units[0];
  for (const u of [...a.units, ...b.units]) u.thinkAt = Infinity;
  const settled = w.time + FIGHT.settleS;
  while (w.time < settled) tick(f);
  for (const u of a.units) if (u.def.setupSeconds > 0) u.setup = 'set';
  const c = new Counter(a.units, new Map(a.started));
  const start = w.time;
  while (w.time - start < sc.durationS && target.hp > target.def.maxHp * FIGHT.brokenHp) {
    for (const u of a.units) { u.hp = u.def.maxHp; u.morale = 100; u.routing = false; u.targetId = target.id; }
    target.morale = 100;
    target.routing = false;
    if (target.suppression >= FIGHT.groundAtSuppression) target.groundUntil = w.time + 5;
    const now = w.time;
    tick(f);
    c.read(now);
    for (const u of a.units) { u.ammo = 1; }
  }
  return { ...finish(f, c, a, b, target.hp <= target.def.maxHp * FIGHT.brokenHp ? 'a' : 'none'), t: w.time - start };
}
