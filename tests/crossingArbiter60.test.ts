import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ARBITER, ARBITER_AB, arbiterInfo, atCrossing, capacityOf, crossingStatus, rowOf, WAIT_STATUS } from '../src/sim/crossingArbiter';
import { CROSSING } from '../src/sim/crossingTable';
import { overRiver } from '../src/sim/deckGeom';
import { frontById } from '../src/sim/frontref';
import { FORMATION } from '../src/sim/formationTable';
import { moveTo, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { STORM_GATE_AB } from '../src/sim/stormGate';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { makeArena } from '../scripts/lab/movement/arena';
import { parseScenario } from '../scripts/lab/movement/scenario';
import { squad, type Field } from './fixtures/firefight';

/**
 * 6.0 stage E: the one crossing arbiter (crossingArbiter.ts). The door's rules on the movement lab's ground (a level map,
 * one deck at the middle: scripts/lab/movement/arena.ts), then the storm's row on a generated map (the scene of the 5.1
 * tests/crossingGate51, whose gate of every front went with crossingGate.ts).
 */
const data = loadGameData();
const SCALE = data.rules.proposed_defaults.army_scale ?? 10;

/** The lab's ground: `map` bridge (a 74 m deck over a 60 m river) or pontoon (one lane, 50 m river). Places are metres from the deck's middle, x along it. */
function ground(map: 'bridge' | 'pontoon', riverM = 60): { f: Field; w: World; at: (x: number, z?: number) => V2 } {
  const sc = parseScenario({ id: 't', map, riverM, groups: [{ units: { infantry: 1 }, from: { x: -100, z: 0 }, to: { x: 100, z: 0 } }] }, data);
  const f = makeArena(data, sc, 1);
  return { f, w: f.world, at: (x, z = 0) => ({ x: f.c.x + x, z: f.c.z + z }) };
}

interface Mover { u: Unit; goal: V2; overAt: number; inAt: number; waited: number }
const mover = (f: Field, id: string, p: V2, goal: V2): Mover => ({ u: squad(f, 0, id, p, goal), goal, overAt: -1, inAt: -1, waited: 0 });

/** Run the movement step for `seconds`: every mover keeps its order (twice a second, as a think does); `each`: once a second. */
function run(f: Field, movers: Mover[], seconds: number, each?: (t: number) => void, everyTick?: () => void): void {
  const w = f.world;
  const t0 = w.time;
  const side = (m: Mover): number => Math.sign(m.goal.x - f.c.x);
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    for (const u of w.aliveUnits) updateMovement(w, u);
    for (const m of movers) {
      if (m.inAt < 0 && i % 10 === 0) moveTo(w, m.u, m.goal);
      if (m.overAt < 0 && (m.u.pos.x - f.c.x) * side(m) > 45) m.overAt = w.time - t0;
      if (m.inAt < 0 && dist(m.u.pos, m.goal) < 25) m.inAt = w.time - t0;
      if (i % w.tickHz === 0 && atCrossing(m.u)) m.waited++;
    }
    everyTick?.();
    if (i % w.tickHz === 0) each?.(w.time - t0);
  }
}

describe('the crossing arbiter: rows and table', () => {
  it('reads a unit\'s row from its order: the player, a retreat, a party, supply, the rest', () => {
    const { f, at } = ground('bridge');
    const u = (id: string): Unit => squad(f, 0, id, at(-200, 40));
    const player = u('infantry');
    player.manual = { type: 'move', dest: at(200), arrivedAt: null, hold: false };
    const back = u('infantry');
    back.behavior = 'retreat';
    const party = u('infantry');
    party.intent = { owner: 'axis', missionId: 3, goal: at(200), successM: 30, stance: 'advance', mayHalt: 'bounds', holdUntil: 0, facing: null, tempo: 'deliberate' };
    const sector = u('infantry');
    sector.intent = { ...party.intent, owner: 'sector' };
    expect([player, back, party, u('supply_truck'), sector, u('medium_tank')].map(rowOf)).toEqual(['player', 'retreat', 'party', 'supply', 'other', 'other']);
    expect(Object.entries(ARBITER.priority).sort((a, b) => a[1] - b[1]).map((e) => e[0])).toEqual(['player', 'retreat', 'party', 'supply', 'other']);
    // The player's own retreat order is the player's.
    back.manual = { type: 'retreat' };
    expect(rowOf(back)).toBe('player');
  });

  it('gives the planners the one table\'s numbers per kind of deck', () => {
    expect(capacityOf('bridge')).toEqual({ squadsPerMin: 60 / CROSSING.squad.releaseS, trucksPerMin: 60 / CROSSING.truck.passS, lanes: 2 });
    expect(capacityOf('pontoon')).toEqual({ squadsPerMin: (60 / CROSSING.squad.releaseS) * CROSSING.pontoon.flowShare, trucksPerMin: (60 / CROSSING.truck.passS) * CROSSING.pontoon.flowShare, lanes: 1 });
    expect(capacityOf('ford').trucksPerMin).toBe(0);
    expect(ARBITER.cap.storm).toBe(CROSSING.squad.stormApproachCap);
  });
});

describe('the far mouth', () => {
  // The rule ships off (the lab found no jam it prevents: docs/LABS.md); it is tested switched on.
  afterEach(() => { ARBITER_AB.farBlock = false; });

  /** Six squads stand in the far mouth for `blockS`, then march off; twelve squads come up the road. */
  function scene(blockS: number): { movers: Mover[]; onDeck: number; queue: number; status: boolean; offRoad: number; blockers: Mover[]; f: Field } {
    const { f, w, at } = ground('bridge');
    const blockers = Array.from({ length: 6 }, (_, i) => mover(f, 'infantry', at(42 + Math.floor(i / 2) * 10, (i % 2) * 5 - 2.5), at(60 + i * 12, 260)));
    for (const b of blockers) b.inAt = 0; // not ordered yet
    const movers = Array.from({ length: 12 }, (_, i) => mover(f, 'infantry', at(-150 - Math.floor(i / 2) * 10, (i % 2) * 5 - 2.5), at(300 - Math.floor(i / 4) * 12, ((i % 4) - 1.5) * 12)));
    const deck = w.terrain.bridges[0];
    let onDeck = 0;
    let queue = 0;
    let status = false;
    let offRoad = Infinity;
    run(f, [...movers, ...blockers], 200, (t) => {
      if (t < blockS) {
        onDeck = Math.max(onDeck, movers.filter((m) => overRiver(deck, m.u.pos.x, m.u.pos.z)).length);
        queue = Math.max(queue, crossingStatus(w, 0).reduce((n, c) => n + c.waiting[0] + c.waiting[1], 0));
        status ||= movers.some((m) => atCrossing(m.u) && m.u.status === WAIT_STATUS);
        if (t > blockS - 5) for (const m of movers) if (atCrossing(m.u) && arbiterInfo(m.u).slot >= 0) offRoad = Math.min(offRoad, Math.abs(m.u.pos.z - f.c.z));
      } else for (const b of blockers) if (b.inAt === 0) b.inAt = -1;
    });
    return { movers, onDeck, queue, status, offRoad, blockers, f };
  }

  it('rule on, blocked: nobody goes onto the deck, the queue waits off the road with its status, and crosses once the mouth is free', () => {
    ARBITER_AB.farBlock = true;
    const s = scene(60);
    process.stdout.write(`ARBITER far block: on deck while blocked ${s.onDeck}, queue ${s.queue}, nearest held ${s.offRoad.toFixed(0)} m off the axis, over at ${s.movers.map((m) => m.overAt.toFixed(0)).join(' ')}\n`);
    expect(s.onDeck).toBe(0);
    expect(s.queue).toBe(12);
    expect(s.status).toBe(true);
    // The hold area keeps the lane of the deck clear (ARBITER.stage.laneHalfM either side of the axis; a unit stands within 2.5 m of its slot).
    expect(s.offRoad).toBeGreaterThanOrEqual(ARBITER.stage.laneHalfM - 3);
    expect(s.movers.every((m) => m.overAt > 60)).toBe(true);
    expect(s.movers.every((m) => m.inAt > 0)).toBe(true);
  }, 120_000);

  it('as shipped (rule off) they walk on through the block and are over sooner', () => {
    const s = scene(60);
    expect(s.onDeck).toBeGreaterThan(0);
    expect(s.queue).toBe(0);
    expect(s.movers.some((m) => m.overAt > 0 && m.overAt < 60)).toBe(true);
  }, 120_000);
});

describe('the queue\'s order', () => {
  afterEach(() => { ARBITER_AB.farBlock = false; });

  it('released from a block: the player\'s unit, the retreat, the party (men before its tank), the rest', () => {
    ARBITER_AB.farBlock = true; // the block forms the queue
    const { f, w, at } = ground('bridge');
    const blockers = Array.from({ length: 6 }, (_, i) => mover(f, 'infantry', at(42 + Math.floor(i / 2) * 10, (i % 2) * 5 - 2.5), at(60 + i * 12, 260)));
    for (const b of blockers) b.inAt = 0;
    // The rows stand the wrong way round on the road: the rest nearest the deck, the player's unit last.
    const start = (k: number): V2 => at(-140 - k * 14, 0);
    const goal = (k: number): V2 => at(300, (k - 3) * 14);
    const rest = [0, 1].map((k) => mover(f, 'infantry', start(k), goal(k)));
    const tank = mover(f, 'medium_tank', start(2), goal(2));
    const men = mover(f, 'infantry', start(3), goal(3));
    const back = mover(f, 'infantry', start(4), goal(4));
    const mine = mover(f, 'infantry', start(5), goal(5));
    for (const m of [tank, men]) m.u.intent = { owner: 'axis', missionId: 1, goal: m.goal, successM: 30, stance: 'advance', mayHalt: 'bounds', holdUntil: 0, facing: null, tempo: 'deliberate' };
    back.u.behavior = 'retreat';
    mine.u.manual = { type: 'move', dest: mine.goal, arrivedAt: null, hold: false };
    const released: number[] = [];
    const all = [...rest, tank, men, back, mine];
    const held = new Set<Mover>();
    run(f, [...all, ...blockers], 160, (t) => {
      if (t >= 40) for (const b of blockers) if (b.inAt === 0) b.inAt = -1;
    }, () => {
      // The door releases one unit a tick at most: the order is seen tick by tick.
      for (const m of all) {
        if (atCrossing(m.u)) held.add(m);
        else if (held.has(m) && !released.includes(m.u.id)) released.push(m.u.id);
      }
    });
    process.stdout.write(`ARBITER order: released ${released.map((id) => all.findIndex((m) => m.u.id === id)).join(' ')} (0, 1 the rest; 2 the party's tank; 3 its men; 4 the retreat; 5 the player's)\n`);
    expect(held.size).toBe(6);
    expect(w.terrain.bridges.length).toBe(1);
    const at_ = (m: Mover): number => released.indexOf(m.u.id);
    expect(at_(mine)).toBe(0);
    expect(at_(back)).toBe(1);
    expect(at_(men)).toBe(2);
    expect(at_(tank)).toBeGreaterThan(at_(men));
    expect(Math.min(...rest.map(at_))).toBeGreaterThan(at_(men));
    expect(all.every((m) => m.inAt > 0)).toBe(true);
  }, 120_000);
});

describe('one lane (an engineer pontoon)', () => {
  afterEach(() => { ARBITER_AB.oneLane = true; });

  /** `n` tanks on each bank bound over the one pontoon at once. */
  function scene(n: number): { west: Mover[]; east: Mover[]; meet: number; f: Field } {
    const { f, w, at } = ground('pontoon', 50);
    const west = Array.from({ length: n }, (_, i) => mover(f, 'medium_tank', at(-150 - i * 16, 0), at(300 + (i % 2) * 14, 20 + Math.floor(i / 2) * 14)));
    const east = Array.from({ length: n }, (_, i) => mover(f, 'medium_tank', at(150 + i * 16, 0), at(-300 - (i % 2) * 14, -20 - Math.floor(i / 2) * 14)));
    const deck = w.terrain.bridges[0];
    let meet = 0;
    run(f, [...west, ...east], 260, () => {
      const on = [...west, ...east].filter((m) => overRiver(deck, m.u.pos.x, m.u.pos.z));
      if (on.some((m) => west.includes(m)) && on.some((m) => east.includes(m))) meet++;
    });
    return { west, east, meet, f };
  }

  it('vehicles go over in batches, bank by bank: never both ways on the deck, and neither bank starves', () => {
    const n = ARBITER.batchN + 4;
    const s = scene(n);
    const order = [...s.west.map((m) => ({ side: 'w', t: m.overAt })), ...s.east.map((m) => ({ side: 'e', t: m.overAt }))].sort((a, b) => a.t - b.t);
    const runs = order.map((o) => o.side).join('').match(/w+|e+/g) ?? [];
    process.stdout.write(`ARBITER one lane: ${runs.map((r) => `${r.length}${r[0]}`).join(' ')}, seconds with both ways on the deck ${s.meet}, last over ${order[order.length - 1].t.toFixed(0)} s\n`);
    expect(order.every((o) => o.t > 0)).toBe(true);
    expect(s.meet).toBe(0);
    // Fair release: no batch longer than the table's, so the bank that came second is over before the first bank's tail.
    expect(Math.max(...runs.map((r) => r.length))).toBeLessThanOrEqual(ARBITER.batchN + 1);
    expect(runs.length).toBeGreaterThanOrEqual(4);
    const lastOf = (side: string): number => Math.max(...order.filter((o) => o.side === side).map((o) => o.t));
    const firstOf = (side: string): number => Math.min(...order.filter((o) => o.side === side).map((o) => o.t));
    expect(firstOf('e')).toBeLessThan(lastOf('w'));
    expect(firstOf('w')).toBeLessThan(lastOf('e'));
  }, 120_000);

  it('with the rule off the two columns meet on the deck (6.0 before the arbiter)', () => {
    ARBITER_AB.oneLane = false;
    expect(scene(4).meet).toBeGreaterThan(0);
  }, 120_000);
});

describe('spacing on a long deck', () => {
  it('two files of squads over a 124 m deck: never nearer than 4.5 m, nobody standing on it', () => {
    const { f, w, at } = ground('bridge', 110);
    const movers = Array.from({ length: 16 }, (_, i) => mover(f, 'infantry', at(-150 - Math.floor(i / 2) * 10, (i % 2) * 5 - 2.5), at(300 - Math.floor(i / 4) * 12, ((i % 4) - 1.5) * 12)));
    const deck = w.terrain.bridges[0];
    let closest = Infinity;
    let stood = 0;
    const last = new Map<Unit, V2>();
    run(f, movers, 150, () => {
      const on = movers.filter((m) => overRiver(deck, m.u.pos.x, m.u.pos.z));
      for (let a = 0; a < on.length; a++) for (let b = a + 1; b < on.length; b++) closest = Math.min(closest, dist(on[a].u.pos, on[b].u.pos));
      for (const m of on) {
        const p = last.get(m.u);
        if (p && dist(p, m.u.pos) < 0.5) stood++;
      }
      for (const m of movers) last.set(m.u, { ...m.u.pos });
    });
    process.stdout.write(`ARBITER long deck: closest ${closest.toFixed(1)} m, unit-seconds standing on it ${stood}, last over ${Math.max(...movers.map((m) => m.overAt)).toFixed(0)} s\n`);
    expect(movers.every((m) => m.overAt > 0)).toBe(true);
    expect(closest).toBeGreaterThanOrEqual(4.5);
    expect(stood).toBe(0);
  }, 120_000);
});

/**
 * The storm's row (the scene of 5.1 tests/crossingGate51 "the storm gate as shipped"; its other scene, the gate of every
 * front with a cap of 9, has no door to test any more: that gate was deleted with crossingGate.ts).
 */
interface Run { crowd: number; last: number; firstAcross: number; lastAcross: number; across: number; staged: number; minStagedGap: number }

/** `n` squads of faction 0, a front storming a capital, in a block 260-400 m before the deck nearest `at`, ordered to a line 300 m beyond it. */
function storm(on: boolean, n: number, at: V2): Run {
  STORM_GATE_AB.on = on;
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: SCALE });
  const world = match.world;
  const nav = world.nav(false, 35);
  const br = world.terrain.bridges.reduce((a, b) => (dist(b, at) < dist(a, at) ? b : a));
  for (const o of world.aliveUnits) if (dist(o.pos, br) < 700) o.hp = 0;
  world.removeDead();
  const ca = Math.cos(br.angle);
  const sa = Math.sin(br.angle);
  const g = FORMATION.infantry.minGapM * 0.6;
  const units: Unit[] = [];
  const goals: V2[] = [];
  for (let i = 0; i < n; i++) {
    const back = 260 + Math.floor(i / 6) * g;
    const side = ((i % 6) - 2.5) * g;
    const p = { x: br.x - ca * back - sa * side, z: br.z - sa * back + ca * side };
    units.push(world.spawnUnit(0, 'infantry', nav.nearestPassable(p, 40) ?? p, world.factions[0].mainFront));
    const lat = (i - (n - 1) / 2) * FORMATION.infantry.lateralM * 0.5;
    const q = { x: br.x + ca * 300 - sa * lat, z: br.z + sa * 300 + ca * lat };
    goals.push(nav.nearestPassable(q, 40) ?? q);
  }
  for (const u of units) u.behavior = 'advance';
  const front = frontById(world.factions[0], world.factions[0].mainFront);
  if (front) Object.assign(front, { targetCity: 1, op: 'siege' });
  world.spatial.rebuild(world.aliveUnits);
  units.forEach((u, k) => moveTo(world, u, goals[k], true));
  const arrive = units.map(() => -1);
  const across = units.map(() => -1);
  let crowd = 0;
  let staged = 0;
  let minStagedGap = Infinity;
  const t0 = world.time;
  for (let i = 0; i < 900 * world.tickHz && arrive.some((t) => t < 0); i++) {
    world.tick++;
    world.spatial.rebuild(world.aliveUnits);
    units.forEach((u, k) => {
      // The front's think re-issues the order every second (as the AI does).
      if (i % world.tickHz === 0) moveTo(world, u, goals[k]);
      updateMovement(world, u);
      if (arrive[k] < 0 && dist(u.pos, goals[k]) < 8) arrive[k] = world.time - t0;
      if (across[k] < 0 && (u.pos.x - br.x) * ca + (u.pos.z - br.z) * sa > br.length / 2 + 10) across[k] = world.time - t0;
    });
    if (i % world.tickHz !== 0) continue;
    const marching = units.filter((u, k) => arrive[k] < 0 && dist(u.pos, br) < br.length / 2 + 120);
    for (const u of marching) crowd = Math.max(crowd, marching.filter((o) => dist(o.pos, u.pos) <= 40).length);
    const waiting = units.filter((u) => atCrossing(u) && u.path.length === 0);
    staged = Math.max(staged, units.filter(atCrossing).length);
    for (let a = 0; a < waiting.length; a++) for (let b = a + 1; b < waiting.length; b++) minStagedGap = Math.min(minStagedGap, dist(waiting[a].pos, waiting[b].pos));
  }
  return { crowd, last: Math.max(...arrive), firstAcross: Math.min(...across.map((t) => (t < 0 ? Infinity : t))), lastAcross: Math.max(...across), across: arrive.filter((t) => t >= 0).length, staged, minStagedGap };
}

describe('the storm\'s row', () => {
  afterEach(() => { STORM_GATE_AB.on = true; });

  it('60 squads of a storm staged spread, fewer at the deck, no slower', () => {
    const at = { x: 1297, z: 1174 };
    const off = storm(false, 60, at);
    const on = storm(true, 60, at);
    process.stdout.write(`STORM GATE 60: off crowd ${off.crowd}, last across ${off.lastAcross.toFixed(0)} s | on crowd ${on.crowd}, last across ${on.lastAcross.toFixed(0)} s, staged max ${on.staged}, closest ${on.minStagedGap.toFixed(1)} m\n`);
    expect(on.across).toBe(60);
    expect(off.staged).toBe(0);
    expect(on.staged).toBeGreaterThan(20);
    // 6.0 (74 m deck): measured 12 at the deck against 15 ungated, and the last across sooner (150 s against 158 s); 5.1: 13 against 18.
    expect(on.crowd).toBeLessThanOrEqual(0.85 * off.crowd);
    expect(on.minStagedGap).toBeGreaterThanOrEqual(ARBITER.stage.slotM * 0.8);
    expect(on.lastAcross).toBeLessThanOrEqual(1.15 * off.lastAcross);
  }, 300_000);
});
