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
}

/**
 * The run: every unit thinks and moves by the sim's own unit executor (trucks: convoy.ts thinkConvoyTruck through
 * behavior.ts; squads: they hold the place the lab gave them and walk to a truck or stock to rearm as in a game),
 * weapons fire, and once a second convoySecond (loading, hand-over) and drawSecond (stocks) run. No HQ, no front
 * planner, no production: the fronts stand where the scenario puts them. The capital's stock does not run out.
 */
export const SUPPLY = { fedAt: 0.8, mouthM: 150, idleS: 30, standM: 0.5, settleS: 60, stock: 1e6, parkM: 215, cargoMin: 2 } as const;

interface FrontRun { readonly front: Front; readonly units: Unit[]; readonly burn: number }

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
const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

export function runSupply(sc: Scenario, data: GameData, seed: number): SupplyResult {
  const { match, home } = makeArena(data, sc, seed);
  const w = match.world;
  const me = w.factions[0];
  const foe = w.factions[1];
  const nav = w.nav(true, 22);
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
      const p = { x: home.x + fs.x + Math.floor(k / cols) * fs.gapM, z: home.z + fs.z + ((k % cols) - (cols - 1) / 2) * fs.gapM };
      const u = hold(w, 0, id, nav.nearestPassable(p, 30) ?? p, s);
      u.ammo = fs.ammo;
      return u;
    });
    return { front: s, units, burn: fs.burnPerMin / 60 };
  });
  const es = foe.fronts[0];
  for (const e of sc.enemy) {
    holding(es, { x: home.x + e.x, z: home.z + e.z });
    es.facing = Math.PI;
    ids(e.units).forEach((id, k) => { const p = { x: home.x + e.x + (Math.floor(k / 6) - 1) * 10, z: home.z + e.z + ((k % 6) - 2.5) * 10 }; hold(w, 1, id, nav.nearestPassable(p, 30) ?? p, es); });
  }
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
  for (let i = 0; i < sc.durationS * w.tickHz; i++) {
    tick(w);
    if (w.tick % w.tickHz !== 0) continue;
    const t = w.time - start;
    const before = all.reduce((a, u) => a + (u.hp > 0 ? u.ammo * u.def.supplyDemand : 0), 0);
    convoySecond(w, me);
    convoySecond(w, foe);
    drawSecond(w);
    depot.stock = SUPPLY.stock;
    const got = all.reduce((a, u) => a + (u.hp > 0 ? u.ammo * u.def.supplyDemand : 0), 0) - before;
    delivered += got;
    if (got > 1e-6 && firstS === sc.durationS) firstS = t;
    for (const f of fronts) for (const u of f.units) if (u.hp > 0 && f.burn > 0) { const use = Math.min(u.ammo, f.burn); u.ammo -= use; burned += use * u.def.supplyDemand; }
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
    }
  }
  const live = all.filter((u) => u.hp > 0);
  const below = logisticsRules(w).rearm_below;
  const inMap = (u: Unit): boolean => u.pos.x >= 0 && u.pos.x <= w.terrain.width && u.pos.z >= 0 && u.pos.z <= w.terrain.depth;
  const trucksLost = trucks.filter((t) => t.hp <= 0).length;
  return {
    frontUnits: all.length, trucks: trucks.length, outPeak, outMean: outSum / sc.durationS, delivered, burned, truckLoad: load,
    fedEnd: live.filter((u) => u.ammo >= SUPPLY.fedAt).length / Math.max(1, live.length), fedMin, ammoEnd: ammoOf(all), ammoMin, emptyEnd: live.filter((u) => u.ammo < below).length / Math.max(1, live.length),
    worstFrontAmmoEnd: Math.min(...fronts.map((f) => ammoOf(f.units))), mouthPeak, idleMean: idleSum / sc.durationS, idleEnd, firstS,
    trucksLost, trucksAstray: trucks.length - trucksLost - trucks.filter((t) => t.hp > 0 && inMap(t) && w.units.get(t.id) === t).length, unitsLost: all.length - live.length,
  };
}
