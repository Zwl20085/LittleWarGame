import { appendFileSync } from 'node:fs';
import type { GameData } from '../../../src/data/types';
import { atCrossing, crossingStatus } from '../../../src/sim/crossingArbiter';
import { trafficHeld, truckWait } from '../../../src/sim/crossingTraffic';
import { overRiver } from '../../../src/sim/deckGeom';
import { moveTo, stop, updateHeight, updateMovement } from '../../../src/sim/movement';
import { serviceRoutes } from '../../../src/sim/routeQueue';
import { Ground } from '../../../src/sim/terrain';
import type { Unit } from '../../../src/sim/types';
import type { V2 } from '../../../src/sim/vec';
import { at, squad, type Field } from '../../../tests/fixtures/firefight';
import { makeArena } from './arena';
import type { Group, Scenario } from './scenario';

/** What one run of a movement scenario gave. Seconds are game seconds from the order. */
export interface MoveResult {
  readonly units: number;
  readonly vehicles: number;
  /** Units at their places when the run ended, and units lost on the way (drowned, ...). */
  readonly arrived: number;
  readonly lost: number;
  /** When the last unit arrived (the scenario's durationS when not all did), and the first, median and last arrival. */
  readonly allS: number;
  readonly firstS: number;
  readonly t50: number;
  readonly lastS: number;
  /** Most vehicles within MOVE.jamM of a watched point (a bridge end, the ford, the crossroads) at one time. */
  readonly peakJam: number;
  /** Unit-seconds standing: a unit that has not arrived moved less than MOVE.stuckM in a second. */
  readonly stuckS: number;
  /** The longest any one unit stood without a break (s). */
  readonly longestStopS: number;
  /** Units that crossed by the ford, the foot units among all, and the foot units that crossed by the ford. */
  readonly forded: number;
  readonly foot: number;
  readonly footForded: number;
  /** Most vehicles within MOVE.jamM of an end of a bridge deck at one time (the ford's own point is not counted). */
  readonly peakBridge: number;
  /** 6.0 stage E, the crossing arbiter: most units waiting at one crossing's door at one time (both banks; trucks in their holding area included). */
  readonly maxQueue: number;
  /** Unit-seconds waiting at a door (in the hold area, at the mouth, a truck in its roadside file). */
  readonly waitS: number;
  /** Unit-seconds standing over the water: on a bridge's deck or in a ford (moved less than MOVE.stuckM in a second). */
  readonly deckStopS: number;
  /** The nearest two units over the water of one crossing came to each other (m; sampled every MOVE.spacingTicks): two of one class (men, or vehicles), and any two. */
  readonly closestM: number;
  readonly closestAnyM: number;
  /** Per row of the door (player, retreat, party, supply, other): when the last unit of that row was in (s; NaN: none of that row). */
  readonly rowLastS: readonly number[];
}

/**
 * The lab's stand-in for the unit executor: every unit keeps its one order (as a think does, MOVE.orderEveryS
 * apart), then the sim's own movement step runs. No unit AI, no convoy jobs, no supply, no enemy.
 */
export const MOVE = { orderEveryS: 0.5, jamM: 60, stuckM: 0.5, placeM: 12, placeAbreast: 8, sideM: 5, jitterM: 1.5, spacingTicks: 4, parkM: 12 } as const;

interface Mover { readonly u: Unit; readonly place: V2; readonly g: Group; readonly row: number; arrivedAt: number; last: V2; stop: number; forded: boolean }

/** The door's row a group's units ask in (crossingArbiter.ARBITER.priority). */
const rowOfGroup = (g: Group, id: string): number => (g.player ? 0 : g.retreat ? 1 : g.party > 0 ? 2 : id === 'supply_truck' ? 3 : 4);

/** The units of a column in order: the first row stands on `from`, the rest behind it, away from `to`. */
function placeGroup(f: Field, g: Group): Mover[] {
  const len = Math.hypot(g.to.x - g.from.x, g.to.z - g.from.z) || 1;
  const dx = (g.to.x - g.from.x) / len;
  const dz = (g.to.z - g.from.z) / len;
  const ids = Object.entries(g.units).flatMap(([id, n]) => Array.from({ length: n }, () => id));
  return ids.map((id, i) => {
    const row = Math.floor(i / g.abreast);
    const side = ((i % g.abreast) - (g.abreast - 1) / 2) * MOVE.sideM;
    // The dice of the realisation: nobody stands exactly on its mark.
    const jit = (): number => f.world.rngScatter.range(-MOVE.jitterM, MOVE.jitterM);
    const pos = at(f, g.from.x - dx * row * g.gapM - dz * side + jit(), g.from.z - dz * row * g.gapM + dx * side + jit());
    // Its place: a block behind `to` (seen from the column), the first rows furthest on.
    const prow = Math.floor(i / MOVE.placeAbreast);
    const pside = ((i % MOVE.placeAbreast) - (MOVE.placeAbreast - 1) / 2) * MOVE.placeM;
    const rows = Math.ceil(ids.length / MOVE.placeAbreast);
    const on = (rows - 1 - prow) * MOVE.placeM;
    const place = at(f, g.to.x + dx * on - dz * pside, g.to.z + dz * on + dx * pside);
    const u = squad(f, 0, id, pos, place);
    u.heading = Math.atan2(dz, dx);
    // The rows of the crossing arbiter (crossingArbiter.rowOf reads these fields of a unit).
    if (g.player) u.manual = { type: 'move', dest: { ...place }, arrivedAt: null, hold: false };
    if (g.retreat) u.behavior = 'retreat';
    if (g.party > 0) u.intent = { owner: 'axis', missionId: g.party, goal: { ...place }, successM: 30, stance: 'advance', mayHalt: 'bounds', holdUntil: 0, facing: null, tempo: 'deliberate' };
    if (g.convoy && id === 'supply_truck') u.truckState = 'out';
    return { u, place, g, row: rowOfGroup(g, id), arrivedAt: -1, last: { ...pos }, stop: 0, forded: false };
  });
}

/** Where vehicles are counted: both ends of every bridge deck, every ford; without a river, the middle of the map. */
function watched(f: Field): V2[] {
  const t = f.world.terrain;
  const ends = t.bridges.flatMap((b) => [-1, 1].map((s) => ({ x: b.x + (Math.cos(b.angle) * s * b.length) / 2, z: b.z + (Math.sin(b.angle) * s * b.length) / 2 })));
  const fords = f.world.map.rivers.flatMap((r) => r.fords);
  return ends.length + fords.length > 0 ? [...ends, ...fords] : [{ ...f.c }];
}

function tick(f: Field): void {
  const w = f.world;
  const units = w.aliveUnits;
  w.spatial.rebuild(units);
  for (const u of units) if (u.hp > 0) {
    updateMovement(w, u);
    updateHeight(w, u);
  }
  serviceRoutes(w);
  w.removeDead();
  w.tick++;
}

const quantile50 = (v: readonly number[]): number => {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
};

export function runMove(sc: Scenario, data: GameData, seed: number): MoveResult {
  const f = makeArena(data, sc, seed);
  const w = f.world;
  if (sc.map !== 'junction' && w.terrain.bridges.length !== 1) throw new Error(`${sc.id}: the map has ${w.terrain.bridges.length} bridges, expected 1`);
  const all = sc.groups.flatMap((g) => placeGroup(f, g));
  // A group that holds is a block on the ground, not a mover.
  const movers = all.filter((m) => !m.g.hold);
  const decks = w.terrain.bridges;
  /** A mover's order, as its executor gives it: a convoy truck asks for its crossing pass first (convoy.ts does the same). */
  const order = (m: Mover, force = false): void => {
    if (m.g.convoy && m.u.def.id === 'supply_truck') {
      const wait = truckWait(w, m.u);
      if (wait) {
        if (Math.hypot(m.u.pos.x - wait.at.x, m.u.pos.z - wait.at.z) <= MOVE.parkM) stop(m.u);
        else moveTo(w, m.u, wait.at);
        return;
      }
    }
    moveTo(w, m.u, m.place, force);
  };
  let maxQueue = 0;
  let waitS = 0;
  let deckStopS = 0;
  let closestM = Infinity;
  let closestAnyM = Infinity;
  const watch = watched(f);
  const mouths = w.terrain.bridges.length * 2;
  let peakBridge = 0;
  const start = w.time;
  const orderEvery = Math.max(1, Math.round(MOVE.orderEveryS * w.tickHz));
  for (const m of movers) if (m.g.startS <= 0) order(m, true);
  let peakJam = 0;
  let stuckS = 0;
  let longestStopS = 0;
  let pending = movers.length;
  while (pending > 0 && w.time - start < sc.durationS) {
    tick(f);
    const t = w.time - start;
    const second = w.tick % w.tickHz === 0;
    const orderNow = w.tick % orderEvery === 0;
    for (const m of movers) {
      if (m.arrivedAt >= 0) continue;
      if (m.u.hp <= 0) { m.arrivedAt = Infinity; pending--; continue; }
      if (Math.hypot(m.u.pos.x - m.place.x, m.u.pos.z - m.place.z) <= sc.arriveM) { m.arrivedAt = t; pending--; continue; }
      if (t < m.g.startS) continue;
      if (orderNow) order(m);
      if (!second) continue;
      const wet = w.terrain.groundAt(m.u.pos.x, m.u.pos.z) === Ground.Ford || decks.some((b) => overRiver(b, m.u.pos.x, m.u.pos.z));
      if (atCrossing(m.u) || trafficHeld(m.u)) waitS++;
      if (w.terrain.groundAt(m.u.pos.x, m.u.pos.z) === Ground.Ford) m.forded = true;
      if (Math.hypot(m.u.pos.x - m.last.x, m.u.pos.z - m.last.z) < MOVE.stuckM) { stuckS++; m.stop++; longestStopS = Math.max(longestStopS, m.stop); if (wet) deckStopS++; } else m.stop = 0;
      m.last = { x: m.u.pos.x, z: m.u.pos.z };
    }
    if (w.tick % MOVE.spacingTicks === 0) {
      for (const b of decks) {
        const on = all.filter((m) => m.u.hp > 0 && overRiver(b, m.u.pos.x, m.u.pos.z));
        for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
          const d = Math.hypot(on[i].u.pos.x - on[j].u.pos.x, on[i].u.pos.z - on[j].u.pos.z);
          closestAnyM = Math.min(closestAnyM, d);
          if ((on[i].u.def.kind === 'vehicle') === (on[j].u.def.kind === 'vehicle')) closestM = Math.min(closestM, d);
        }
      }
    }
    if (second && process.env.LAB_MOVE_DEBUG && Math.round(t) % 10 === 0) appendFileSync(process.env.LAB_MOVE_DEBUG, `t ${t.toFixed(0)} ` + JSON.stringify(crossingStatus(w).map((c) => [c.waitingByRow, c.passing, c.farBlocked, c.vehDir])) + ' ' + movers.filter((m) => m.arrivedAt < 0).map((m) => `${m.u.def.id.slice(0, 2)}${m.row}:${(m.u.pos.x - f.c.x).toFixed(0)}${atCrossing(m.u) ? 'w' : ''}`).join(' ') + '\n');
    if (second) {
      for (const c of crossingStatus(w)) maxQueue = Math.max(maxQueue, c.waiting[0] + c.waiting[1]);
      for (const p of watch) {
        let n = 0;
        for (const m of movers) if (m.u.hp > 0 && m.u.def.kind === 'vehicle' && Math.hypot(m.u.pos.x - p.x, m.u.pos.z - p.z) <= MOVE.jamM) n++;
        peakJam = Math.max(peakJam, n);
        if (watch.indexOf(p) < mouths) peakBridge = Math.max(peakBridge, n);
      }
    }
  }
  const times = movers.map((m) => m.arrivedAt).filter((x) => x >= 0 && Number.isFinite(x));
  const lost = movers.filter((m) => m.arrivedAt === Infinity).length;
  return {
    units: movers.length, vehicles: movers.filter((m) => m.u.def.kind === 'vehicle').length, arrived: times.length, lost,
    allS: times.length === movers.length ? Math.max(...times) : sc.durationS, firstS: times.length ? Math.min(...times) : NaN, t50: quantile50(times), lastS: times.length ? Math.max(...times) : NaN,
    peakJam, stuckS, longestStopS, forded: movers.filter((m) => m.forded).length,
    foot: movers.filter((m) => m.u.def.kind !== 'vehicle').length, footForded: movers.filter((m) => m.forded && m.u.def.kind !== 'vehicle').length, peakBridge,
    maxQueue, waitS, deckStopS, closestM: Number.isFinite(closestM) ? closestM : NaN, closestAnyM: Number.isFinite(closestAnyM) ? closestAnyM : NaN,
    rowLastS: [0, 1, 2, 3, 4].map((row) => { const v = movers.filter((m) => m.row === row); return v.length === 0 ? NaN : v.every((m) => m.arrivedAt >= 0 && Number.isFinite(m.arrivedAt)) ? Math.max(...v.map((m) => m.arrivedAt)) : sc.durationS; }),
  };
}
