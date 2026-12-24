import { appendFileSync } from 'node:fs';
import type { GameData } from '../../../src/data/types';
import { thinkUnit } from '../../../src/sim/behavior';
import { updateProjectiles, updateWeapons } from '../../../src/sim/combat';
import { convoySecond } from '../../../src/sim/convoy';
import { mouthNear } from '../../../src/sim/crossingTraffic';
import { newFront } from '../../../src/sim/fronts';
import { updateMorale } from '../../../src/sim/morale';
import { updateHeight, updateMovement } from '../../../src/sim/movement';
import { serviceRoutes } from '../../../src/sim/routeQueue';
import { drawSecond, logisticsRules, placeById } from '../../../src/sim/settlements';
import { updateVisibility } from '../../../src/sim/sim';
import type { Front, Unit } from '../../../src/sim/types';
import type { V2 } from '../../../src/sim/vec';
import type { World } from '../../../src/sim/world';
import { makeArena } from './arena';
import type { Scenario } from './scenario';
import { cutCrossing, onBridgeDestroyed } from '../../../src/sim/bridgeCut';
import { bridgeSites } from '../../../src/sim/bridgeSites';
import { NEEDY_PROF, truckMission } from '../../../src/sim/convoy';
import { dumpsOf, tallyOf } from '../../../src/sim/supplyDumps';
import { pocketsOf } from '../../../src/sim/supplyField';
import { missionOfUnit, missionsOf } from '../../../src/sim/supplyMission';
import { reach } from '../../../src/sim/supplyNet';
import { transfer } from '../../../src/sim/unitIntent';
import { supplyGivesUp, supplyStateSecond, supplyVerdict } from '../../../src/sim/supplyState';
import { openTask, type Task } from '../../../src/sim/tasks';
import { groupsOf, setTask as setGroupTask, thinkGroups } from '../../../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../../../src/sim/groups/contracts';
import { stepGroups } from '../../../src/sim/groups/groupExec';

/** LAB_SUPPLY_DEBUG=<file>: one line per mission and the trucks' states every 60 s, appended to the file. */
const DEBUG = process.env.LAB_SUPPLY_DEBUG ?? '';
const say = (line: string): void => { if (DEBUG) appendFileSync(DEBUG, `${line}\n`); };

/** What one run of a supply scenario gave. Cargo is in cargo units (a full load of a unit costs its supply demand). */
export interface SupplyResult {
  readonly frontUnits: number;
  readonly trucks: number;
  /** Trucks out for a front (driving to it, or standing at it with cargo): most at one time, and the mean over the run. */
  readonly outPeak: number;
  readonly outMean: number;
  /** Cargo handed to units; cargo the fronts used up in the run (burnPerMin); a truck's load. */
  readonly delivered: number;
  readonly burned: number;
  readonly truckLoad: number;
  /** Share of the front units at or above SUPPLY.fedAt of a full load: at the end, and its lowest value from SUPPLY.settleS on. */
  readonly fedEnd: number;
  readonly fedMin: number;
  /** Mean ammunition of the front units at the end and at its lowest; share below the rules' rearm_below at the end (out of the fight). */
  readonly ammoEnd: number;
  readonly ammoMin: number;
  readonly emptyEnd: number;
  /** The same end values for the worst front of the scenario (two fronts competing). */
  readonly worstFrontAmmoEnd: number;
  /** 6.0 battle groups (COMMAND6_AB.on; NaN otherwise): groups of the side with front units, groups with a supply mission at the end, and the lowest mean ammunition of a group at the end. */
  readonly groups: number;
  readonly groupsFed: number;
  readonly worstGroupAmmoEnd: number;
  /** Most vehicles standing within SUPPLY.mouthM of a crossing mouth at one time. */
  readonly mouthPeak: number;
  /** Trucks standing with cargo and handing nothing over for SUPPLY.idleS s: mean number over the run, and at the end. */
  readonly idleMean: number;
  readonly idleEnd: number;
  /** Game second of the first hand-over (the run's length when there was none). */
  readonly firstS: number;
  /** Trucks lost; trucks neither alive on the map nor lost (must be 0); front units lost. */
  readonly trucksLost: number;
  readonly trucksAstray: number;
  readonly unitsLost: number;
  /** 6.0 stage D. Seconds the worst-off mission's ground was cut / interdicted; trucks on the way to a mission no route reaches, most at one time. */
  readonly cutS: number;
  readonly interdictedS: number;
  readonly sentCutPeak: number;
  /** Units in pockets at most, the best seal (0..1), the second the first sealed pocket was listed (NaN: none). */
  readonly pocketUnits: number;
  readonly seal: number;
  readonly sealedAtS: number;
  /** Forward dumps made, cargo unloaded into them, cargo lost in them. */
  readonly dumps: number;
  readonly dumped: number;
  readonly lostCargo: number;
  /** A party's reach (supplyNet.reach) when it sets out and where it ends: what can be brought / what it uses in contact; NaN: no party. Its feed route's length at the end (m), detour included. */
  readonly reachStart: number;
  readonly reachEnd: number;
  readonly routeEndM: number;
  /** delivered / used in the first and second half of the run. */
  readonly ratioHalf1: number;
  readonly ratioHalf2: number;
  /** Step 3. Squads of ours that surrendered; seconds a party was blocked by supply (culminated / noSupply / cutOff) and the second it first was (NaN: never); the second the operations layer could recall it (supplyGivesUp; NaN: never); how far the party got (m). */
  readonly prisoners: number;
  readonly haltedS: number;
  readonly haltedAtS: number;
  readonly givenUpAtS: number;
  readonly advancedM: number;
  /** Ammunition of the live front units at the end: 10th percentile, median, 90th. */
  readonly ammoP10: number;
  readonly ammoP50: number;
  readonly ammoP90: number;
  /** Lowest mean ammunition over the run (from second 60) by arm: mortars and howitzers, machine guns, the rest. NaN: none of that arm. */
  readonly gunsMin: number;
  readonly mgMin: number;
  readonly footMin: number;
  /** When the guns' mean was lowest (s), and the guns' and machine guns' mean over the last 120 s. */
  readonly gunsMinAtS: number;
  readonly gunsLate: number;
  readonly mgLate: number;
}

/**
 * The run: every unit thinks and moves by the sim's own unit executor (trucks: convoy.ts thinkConvoyTruck through
 * behavior.ts; squads: they hold the place the lab gave them and walk to a truck or stock to rearm as in a game),
 * weapons fire, and once a second convoySecond (loading, hand-over) and drawSecond (stocks) run. No HQ, no front
 * planner, no production: the fronts stand where the scenario puts them. The capital's stock does not run out.
 */
export const SUPPLY = { fedAt: 0.8, mouthM: 150, idleS: 30, standM: 0.5, settleS: 60, stock: 1e6, parkM: 215, cargoMin: 2 } as const;

interface FrontRun { task?: Task; readonly front: Front; readonly units: Unit[]; readonly burn: number; readonly spec: Scenario['fronts'][number]; readonly at: V2[]; readonly mid0: V2; moved: number }

function tick(w: World): void {
  const units = w.aliveUnits;
  w.spatial.rebuild(units);
  for (const u of units) if (u.hp > 0 && w.time >= u.thinkAt) {
    thinkUnit(w, u);
    u.thinkAt = w.time + 0.4 + ((u.id * 7) % 10) / 50;
  }
  for (const u of units) if (u.hp > 0) {
    updateMorale(w, u, w.dt);
    updateMovement(w, u);
    updateHeight(w, u);
  }
  serviceRoutes(w);
  if (w.tick % 10 === 0) updateVisibility(w);
  for (const u of units) updateWeapons(w, u);
  for (const apply of w.deferred) apply();
  w.deferred.length = 0;
  updateProjectiles(w);
  w.fx.length = 0;
  w.removeDead();
  w.tick++;
}

/** A unit of `front` holding `p` (as tests/fixtures/firefight.ts squad()). */
function hold(w: World, owner: number, id: string, p: V2, front: Front): Unit {
  const u = w.spawnUnit(owner, id, p, front.id);
  u.behavior = 'advance';
  u.opRole = 'line';
  front.slots[u.id] = { ...p };
  updateHeight(w, u);
  return u;
}

const holding = (s: Front, p: V2): void => { Object.assign(s, { posture: 'hold', mode: 'hold', op: 'frontal', opPhase: '', targetCity: null, targetObjective: null, crossing: null, advancing: false, targetPos: { ...p }, front: { ...p } }); };
const ids = (units: Readonly<Record<string, number>>): string[] => Object.entries(units).flatMap(([id, n]) => Array.from({ length: n }, () => id));
const pctl = (us: readonly Unit[], q: number): number => { const v = us.map((u) => u.ammo).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : NaN; };
const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

export function runSupply(sc: Scenario, data: GameData, seed: number): SupplyResult {
  const { match, home } = makeArena(data, sc, seed);
  const w = match.world;
  const me = w.factions[0];
  const foe = w.factions[1];
  const nav = w.nav(true, 22);
  if (sc.river === 'two-bridges' && w.terrain.bridges.length !== 2) throw new Error(`${sc.id}: the map has ${w.terrain.bridges.length} bridges, expected 2`);
  if (sc.river === 'bridge' && w.terrain.bridges.length !== 1) throw new Error(`${sc.id}: the map has ${w.terrain.bridges.length} bridges, expected 1`);
  // One front per scenario front, standing where the scenario says; nobody plans for them.
  const target = w.objectives[0];
  me.frontSeq = 0;
  me.fronts = sc.fronts.map((_, i) => newFront(w, me, target, i === 0 ? 0 : 1, 1 / sc.fronts.length));
  me.mainFront = me.fronts[0].id;
  const fronts: FrontRun[] = sc.fronts.map((fs, i) => {
    const s = me.fronts[i];
    const cols = Math.max(1, Math.round(fs.widthM / fs.gapM));
    const list = ids(fs.units);
    const rows = Math.ceil(list.length / cols);
    holding(s, { x: home.x + fs.x + (rows * fs.gapM) / 2, z: home.z + fs.z });
    s.facing = 0;
    const units = list.map((id, k) => {
      const back = id === 'mortar' ? fs.mortarBackM : id === 'howitzer' ? fs.howitzerBackM : 0;
      const p = { x: home.x + fs.x + Math.floor(k / cols) * fs.gapM - back, z: home.z + fs.z + ((k % cols) - (cols - 1) / 2) * fs.gapM };
      const u = hold(w, 0, id, nav.nearestPassable(p, 30) ?? p, s);
      u.ammo = fs.ammo;
      // a party: its units carry an axis intent (supply feeds it as its own mission)
      return u;
    });
    // a party: a real axis task on the HQ's board (supplyState judges it) and its units carry the task's intent (supply feeds it as its own mission)
    const task = fs.party ? openTask(me.command.tasks, { kind: 'axis', target: `axis:lab${i}`, pos: { x: s.front.x + fs.advanceM, z: s.front.z }, value: 0, need: 0, owner: 'hq' }, w.time) : undefined;
    if (task) { task.state = 'active'; for (const u of units) transfer(u, { owner: 'axis', missionId: task.id, goal: { ...u.pos }, stance: 'advance' }, 'lab'); }
    return { task, front: s, units, burn: fs.burnPerMin / 60, spec: fs, at: units.map((u) => ({ ...u.pos })), mid0: { ...s.front }, moved: 0 };
  });
  const es = foe.fronts[0];
  /** The enemy of spec `e` takes its place: a block, a north-south line, or a ring with a gap toward the capital (`closing`: only the gap's units). */
  const place = (e: Scenario['enemy'][number], closing = false): void => {
    holding(es, { x: home.x + e.x, z: home.z + e.z });
    es.facing = Math.PI;
    const list = ids(e.units);
    const gap = (e.closeAtS > 0 ? e.gapDeg : 0) / 360;
    const inGap = Math.round(list.length * gap);
    list.forEach((id, k) => {
      let p: V2;
      if (e.ringM > 0) {
        // the ring's units stand evenly; those of the gap (round the bearing to the capital, west) come at closeAtS
        const late = k < inGap;
        if (late !== closing) return;
        const share = late ? (k + 0.5) / Math.max(1, inGap) * gap - gap / 2 : gap / 2 + ((k - inGap + 0.5) / Math.max(1, list.length - inGap)) * (1 - gap);
        const a = Math.PI + share * Math.PI * 2;
        p = { x: home.x + e.x + Math.cos(a) * e.ringM, z: home.z + e.z + Math.sin(a) * e.ringM };
      } else if (closing) return;
      else if (e.lineM > 0) p = { x: home.x + e.x, z: home.z + e.z + ((k + 0.5) / list.length - 0.5) * e.lineM };
      else p = { x: home.x + e.x + (Math.floor(k / 6) - 1) * 10, z: home.z + e.z + ((k % 6) - 2.5) * 10 };
      const u = hold(w, 1, id, nav.nearestPassable(p, 30) ?? p, es);
      u.ammo = 1;
    });
  };
  for (const e of sc.enemy) if (e.atS <= 0) place(e);
  const depot = placeById(w, 'cap:0')!;
  depot.stock = SUPPLY.stock;
  const load = logisticsRules(w).truck_capacity ?? 40;
  const trucks = Array.from({ length: sc.trucks }, (_, k) => {
    const a = (k / sc.trucks) * Math.PI * 2;
    const p = { x: depot.pos.x + Math.cos(a) * SUPPLY.parkM, z: depot.pos.z + Math.sin(a) * SUPPLY.parkM };
    const t = w.spawnUnit(0, 'supply_truck', nav.nearestPassable(p, 60) ?? p, me.fronts[k % me.fronts.length].id);
    t.truckState = 'load';
    t.cargo = load;
    updateHeight(w, t);
    return t;
  });
  const all = fronts.flatMap((f) => f.units);
  const start = w.time;
  if (DEBUG) Object.assign(NEEDY_PROF, { on: true, calls: 0, ms: 0, clock: () => { const c = process.cpuUsage(); return (c.user + c.system) / 1000; } });
  const last = new Map<number, V2>(w.aliveUnits.map((u) => [u.id, { x: u.pos.x, z: u.pos.z }]));
  const outFor = (t: Unit): boolean => t.hp > 0 && (t.truckState === 'out' || (t.truckState === 'unload' && t.cargo > SUPPLY.cargoMin));
  const ammoOf = (us: readonly Unit[]): number => mean(us.filter((u) => u.hp > 0).map((u) => u.ammo));
  let outPeak = 0;
  let outSum = 0;
  let mouthPeak = 0;
  let idleSum = 0;
  let idleEnd = 0;
  let burned = 0;
  let delivered = 0;
  let firstS = sc.durationS;
  let fedMin = Infinity;
  let ammoMin = Infinity;
  let cutS = 0;
  let interdictedS = 0;
  let sentCutPeak = 0;
  let pocketUnits = 0;
  let seal = 0;
  let sealedAtS = NaN;
  let dumpIds = 0;
  let reachStart = NaN;
  const armOf = (u: Unit): number => (u.def.id === 'mortar' || u.def.id === 'howitzer' ? 0 : u.def.id === 'mg' ? 1 : 2);
  const byArm = [0, 1, 2].map((k) => all.filter((u) => armOf(u) === k));
  const armMin = [Infinity, Infinity, Infinity];
  let gunsMinAtS = NaN;
  const lateSum = [0, 0, 0];
  const lateN = [0, 0, 0];
  let haltedS = 0;
  let haltedAtS = NaN;
  let givenUpAtS = NaN;
  const lastAmmo = new Map<number, number>();
  let half1 = [0, 0];
  const halfAt = Math.floor(sc.durationS / 2);
  const party = fronts.find((f) => f.spec.party);
  const reachOf = (f: FrontRun): number => {
    const live = f.units.filter((u) => u.hp > 0);
    const to = { x: f.mid0.x + f.spec.advanceM, z: f.mid0.z };
    return live.length ? reach(w, 0, f.front.front, to, live, sc.trucks).ratio : NaN;
  };
  for (let i = 0; i < sc.durationS * w.tickHz; i++) {
    tick(w);
    if (w.tick % w.tickHz !== 0) continue;
    const t = Math.round(w.time - start);
    // the scenario's events: enemy that comes later, the gap of a ring closed, the bridge blown, a party on the move
    for (const e of sc.enemy) {
      if (e.atS > 0 && t === e.atS) place(e);
      if (e.closeAtS > 0 && t === e.closeAtS) place(e, true);
    }
    if (sc.blowAtS > 0 && t === sc.blowAtS) {
      const sites = bridgeSites(w.terrain);
      let best = 0;
      sites.forEach((b, k) => { if (Math.abs(b.z - home.z) < Math.abs(sites[best].z - home.z)) best = k; });
      onBridgeDestroyed(w, best, 1);
      cutCrossing(w, best); // (when bridges do not block movement in this world the worker above leaves the span: the lab blows it in any case)
      say(`[${sc.id} ${t}s] bridge site ${best} of ${sites.length} blown at ${Math.round(sites[best].x - home.x)},${Math.round(sites[best].z - home.z)}`);
    }
    for (const f of fronts) {
      // the operation's reaction, as the lab plays it (no HQ here): a party blocked by supply halts; one the operations layer may recall stays where it is
      if (f.task && supplyVerdict(f.task)) { haltedS++; if (Number.isNaN(haltedAtS)) haltedAtS = t; if (supplyGivesUp(w, f.task) && Number.isNaN(givenUpAtS)) givenUpAtS = t; continue; }
      if (f.spec.advanceM <= 0 || t < f.spec.advanceFromS || f.moved >= f.spec.advanceM) continue;
      if (party === f && Number.isNaN(reachStart)) reachStart = reachOf(f);
      f.moved = Math.min(f.spec.advanceM, f.moved + f.spec.advanceSpeed);
      const mid = { x: f.mid0.x + f.moved, z: f.mid0.z };
      Object.assign(f.front, { targetPos: { ...mid }, front: { ...mid } });
      if (COMMAND6_AB.on && f.task) continue;
      f.units.forEach((u, k) => {
        if (u.hp <= 0) return;
        const p = { x: f.at[k].x + f.moved, z: f.at[k].z };
        f.front.slots[u.id] = p;
        if (u.intent) u.intent.goal = p;
      });
    }
    // what the weapons used since the last second (the fall of each live unit's ammunition)
    for (const u of all) { if (u.hp <= 0) continue; const la = lastAmmo.get(u.id); if (la !== undefined && la > u.ammo) burned += (la - u.ammo) * u.def.supplyDemand; }
    // (6.0 command structure, --ab COMMAND6_AB.on=on: the register of battle groups is kept as the sim keeps it; supply is then per group)
    if (COMMAND6_AB.on) {
      thinkGroups(w, me);
      thinkGroups(w, foe);
      // a party: its groups carry an `attack` task to the party's objective, by hand as the force plan would give it (supply then feeds them as a party)
      for (const f of fronts) {
        if (!f.task?.pos || t < f.spec.advanceFromS) continue;
        const ids = new Set(f.units.map((u) => u.id));
        const obj = f.task.pos;
        for (const g of groupsOf(w, 0)) {
          if (g.task?.opId === f.task.id || g.members.filter((id) => ids.has(id)).length * 2 < g.members.length) continue;
          setGroupTask(w, g, { kind: 'attack', area: { a: { ...obj }, b: { ...obj }, depthM: 250 }, facing: 0, axis: [{ ...g.centre }, { ...obj }], opId: f.task.id, echelon: 0, level: 1 });
        }
      }
      // (and the real executor moves them: groupExec.stepGroups; the lab's own march below is not used for them)
      if (fronts.some((f) => f.task)) stepGroups(w, groupsOf(w, 0));
    }
    supplyStateSecond(w);
    const before = all.reduce((a, u) => a + (u.hp > 0 ? u.ammo * u.def.supplyDemand : 0), 0);
    convoySecond(w, me);
    convoySecond(w, foe);
    drawSecond(w);
    depot.stock = SUPPLY.stock;
    const got = all.reduce((a, u) => a + (u.hp > 0 ? u.ammo * u.def.supplyDemand : 0), 0) - before;
    delivered += got;
    if (got > 1e-6 && firstS === sc.durationS) firstS = t;
    for (const f of fronts) for (const u of f.units) if (u.hp > 0 && f.burn > 0) { const use = Math.min(u.ammo, f.burn); u.ammo -= use; burned += use * u.def.supplyDemand; }
    for (const u of all) if (u.hp > 0) lastAmmo.set(u.id, u.ammo);
    if (DEBUG && t % 60 === 0) {
      const r = (p: V2): string => `${Math.round(p.x - home.x)},${Math.round(p.z - home.z)}`;
      for (const m of missionsOf(w, 0).values()) say(`[${sc.id} ${t}s] mission ${m.key} ${m.kind} units ${m.count} need ${m.need.toFixed(0)} use/min ${(m.useRate * 60).toFixed(1)} mid ${r(m.mid)} point ${r(m.point)} route ${Math.round(m.routeM)} m fire ${Math.round(m.fireM)} fed ${m.fed} trace ${m.trace} half ${Math.round(m.halfWidthM)} dir ${m.dir.x.toFixed(2)},${m.dir.z.toFixed(2)}`);
      const foes = w.aliveUnits.filter((u) => u.owner === 1 && u.hp > 0);
      if (foes.length) say(`   enemy ${foes.length} x ${Math.round(Math.min(...foes.map((u) => u.pos.x)) - home.x)}..${Math.round(Math.max(...foes.map((u) => u.pos.x)) - home.x)} z ${Math.round(Math.min(...foes.map((u) => u.pos.z)) - home.z)}..${Math.round(Math.max(...foes.map((u) => u.pos.z)) - home.z)} known ${foes.filter((u) => w.knows(0, u)).length}`);
      const by = new Map<string, number>();
      for (const tr of trucks) if (tr.hp > 0) { const k = `${tr.truckState}${tr.truckState === 'out' || tr.truckState === 'unload' ? `>${truckMission(tr)}@${r(tr.pos)} c${tr.cargo.toFixed(0)} id${tr.id % 5} dest ${tr.truckDest ? r(tr.truckDest) : "-"}` : ''}`; by.set(k, (by.get(k) ?? 0) + 1); }
      say(`   trucks ${[...by].map(([k, n]) => `${n}x ${k}`).join('  ')}`);
      if (COMMAND6_AB.on) for (const g of groupsOf(w, 0)) {
        const us = g.members.map((id) => w.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0);
        if (us.length === 0) continue;
        const near = (u: Unit): number => Math.min(Infinity, ...trucks.filter((tr) => tr.hp > 0 && tr.truckState === 'unload' && tr.cargo > SUPPLY.cargoMin).map((tr) => Math.hypot(tr.pos.x - u.pos.x, tr.pos.z - u.pos.z)));
        const low = us.filter((u) => u.ammo < SUPPLY.fedAt);
        for (const u of us.filter((x) => x.ammo < 0.05).slice(0, 2)) {
          const tr = trucks.filter((x) => x.hp > 0).sort((p, q) => Math.hypot(p.pos.x - u.pos.x, p.pos.z - u.pos.z) - Math.hypot(q.pos.x - u.pos.x, q.pos.z - u.pos.z))[0];
          const o = u as unknown as { rearmAt?: number; act6?: { p?: { by?: string } }; order6?: { purpose?: string } };
          say(`   EMPTY ${u.def.id} ${u.id} at ${r(u.pos)} rearming ${u.rearming} rearmAt-now ${o.rearmAt !== undefined ? (o.rearmAt - w.time).toFixed(0) : '-'} target ${u.targetId ?? '-'} by ${o.act6?.p?.by ?? '-'} purpose ${o.order6?.purpose ?? '-'} status ${u.status}; nearest truck ${tr ? `${Math.round(Math.hypot(tr.pos.x - u.pos.x, tr.pos.z - u.pos.z))} m ${tr.truckState} c${tr.cargo.toFixed(0)}` : 'none'}`);
        }
        say(`   spread ${g.id}: ${us.map((u) => `${u.def.id[0]}${Math.round(Math.hypot(u.pos.x - g.centre.x, u.pos.z - g.centre.z))}`).join(' ')}`);
        say(`   group ${g.id} ${g.kind} mission ${missionOfUnit(w, us[0])?.key} at ${r(g.centre)} ammo ${Math.round(ammoOf(us) * 100)} % low ${low.length}/${us.length}: ${low.slice(0, 6).map((u) => `${u.def.id} ${Math.round(u.ammo * 100)}% ${r(u.pos)} truck ${Math.round(near(u))} m${u.rearming ? ' rearming' : ''}`).join('; ')}`);
      }
    }
    if (t === halfAt) half1 = [delivered, burned];
    let worst = 0;
    const ms = missionsOf(w, 0);
    for (const m of ms.values()) worst = Math.max(worst, m.trace);
    if (worst === 2) cutS++;
    else if (worst === 1) interdictedS++;
    sentCutPeak = Math.max(sentCutPeak, trucks.filter((tr) => tr.hp > 0 && tr.truckState === 'out' && ms.get(truckMission(tr))?.fed === false).length);
    const pk = pocketsOf(w, 0, true);
    pocketUnits = Math.max(pocketUnits, pk.reduce((a, p) => a + p.units.length, 0));
    for (const p of pk) { seal = Math.max(seal, p.sealQuality); if (p.sealed && Number.isNaN(sealedAtS)) sealedAtS = t; }
    for (const d of dumpsOf(w)) dumpIds = Math.max(dumpIds, d.id);
    const out = trucks.filter(outFor).length;
    outPeak = Math.max(outPeak, out);
    outSum += out;
    let mouth = 0;
    for (const u of w.aliveUnits) {
      const p = last.get(u.id);
      const stands = !!p && Math.hypot(u.pos.x - p.x, u.pos.z - p.z) < SUPPLY.standM;
      last.set(u.id, { x: u.pos.x, z: u.pos.z });
      if (u.hp > 0 && u.owner === 0 && u.def.kind === 'vehicle' && stands && mouthNear(w, u.pos, SUPPLY.mouthM)) mouth++;
    }
    mouthPeak = Math.max(mouthPeak, mouth);
    idleEnd = trucks.filter((tr) => tr.hp > 0 && tr.cargo > SUPPLY.cargoMin && tr.truckState === 'unload' && w.time - tr.truckIdleSince > SUPPLY.idleS).length;
    idleSum += idleEnd;
    if (t >= Math.min(SUPPLY.settleS, sc.durationS - 1)) {
      const live = all.filter((u) => u.hp > 0);
      fedMin = Math.min(fedMin, live.length ? live.filter((u) => u.ammo >= SUPPLY.fedAt).length / live.length : NaN);
      ammoMin = Math.min(ammoMin, ammoOf(all));
      for (const k of [0, 1, 2]) { const a = ammoOf(byArm[k]); if (Number.isFinite(a)) { if (k === 0 && a < armMin[0]) gunsMinAtS = t; armMin[k] = Math.min(armMin[k], a); if (t > sc.durationS - 120) { lateSum[k] += a; lateN[k]++; } } }
    }
  }
  if (DEBUG) say(`[${sc.id}] needyBeyond: ${NEEDY_PROF.calls} calls, ${NEEDY_PROF.ms.toFixed(1)} CPU ms in ${sc.durationS} s of game (${NEEDY_PROF.calls ? (NEEDY_PROF.ms / NEEDY_PROF.calls).toFixed(3) : '-'} ms a call, ${(NEEDY_PROF.ms / sc.durationS).toFixed(4)} ms a game second)`);
  const live = all.filter((u) => u.hp > 0);
  const below = logisticsRules(w).rearm_below;
  const inMap = (u: Unit): boolean => u.pos.x >= 0 && u.pos.x <= w.terrain.width && u.pos.z >= 0 && u.pos.z <= w.terrain.depth;
  const trucksLost = trucks.filter((t) => t.hp <= 0).length;
  const gs = COMMAND6_AB.on ? groupsOf(w, 0).map((g) => ({ g, us: g.members.map((id) => w.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && all.includes(u)) })).filter((x) => x.us.length > 0) : [];
  const endMs = missionsOf(w, 0);
  return {
    groups: COMMAND6_AB.on ? gs.length : NaN, groupsFed: COMMAND6_AB.on ? gs.filter((x) => x.us.some((u) => !!missionOfUnit(w, u))).length : NaN,
    worstGroupAmmoEnd: gs.length ? Math.min(...gs.map((x) => ammoOf(x.us))) : NaN,
    frontUnits: all.length, trucks: trucks.length, outPeak, outMean: outSum / sc.durationS, delivered, burned, truckLoad: load,
    fedEnd: live.filter((u) => u.ammo >= SUPPLY.fedAt).length / Math.max(1, live.length), fedMin, ammoEnd: ammoOf(all), ammoMin, emptyEnd: live.filter((u) => u.ammo < below).length / Math.max(1, live.length),
    worstFrontAmmoEnd: Math.min(...fronts.map((f) => ammoOf(f.units))), mouthPeak, idleMean: idleSum / sc.durationS, idleEnd, firstS,
    cutS, interdictedS, sentCutPeak, pocketUnits, seal, sealedAtS, dumps: dumpIds, dumped: tallyOf(w, 0).dumped, lostCargo: tallyOf(w, 0).lost,
    reachStart, reachEnd: party ? reachOf(party) : NaN, routeEndM: Math.max(0, ...[...missionsOf(w, 0).values()].map((m) => (m.fed ? m.routeM : 0))),
    ratioHalf1: half1[1] > 0 ? half1[0] / half1[1] : NaN, ratioHalf2: burned - half1[1] > 0 ? (delivered - half1[0]) / (burned - half1[1]) : NaN,
    prisoners: w.stats.report.f[0]?.prisonersLost ?? 0, haltedS, haltedAtS, givenUpAtS, advancedM: party ? party.moved : NaN,
    gunsMinAtS, gunsLate: lateN[0] > 0 ? lateSum[0] / lateN[0] : NaN, mgLate: lateN[1] > 0 ? lateSum[1] / lateN[1] : NaN,
    gunsMin: Number.isFinite(armMin[0]) ? armMin[0] : NaN, mgMin: Number.isFinite(armMin[1]) ? armMin[1] : NaN, footMin: Number.isFinite(armMin[2]) ? armMin[2] : NaN,
    ammoP10: pctl(live, 0.1), ammoP50: pctl(live, 0.5), ammoP90: pctl(live, 0.9),
    trucksLost, trucksAstray: trucks.length - trucksLost - trucks.filter((t) => t.hp > 0 && inMap(t) && w.units.get(t.id) === t).length, unitsLost: all.length - live.length,
  };
}
