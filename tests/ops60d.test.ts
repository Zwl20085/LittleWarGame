import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { BYPASS, marching } from '../src/sim/bypassTable';
import { assignGarrisons, HQ, type Directive } from '../src/sim/command';
import { DEFENCE, DEFENCE_AB, pressLevel, type ThreatRecord } from '../src/sim/defenceTable';
import { frontAnchor, partyAnchor } from '../src/sim/frontai';
import { HOME, thinkHomeDefence } from '../src/sim/homeguard';
import { pocketOf, updateSupplyField } from '../src/sim/supplyField';
import { missionsDirty } from '../src/sim/supplyMission';
import { feedThreats } from '../src/sim/supplyState';
import { HQ_OPS } from '../src/sim/hqOps';
import { thinkAxes } from '../src/sim/sectorAxis';
import { openAxisTask, planParties, stepAxisTasks } from '../src/sim/drawnAxis';
import { planParty } from '../src/sim/fronts';
import { SECTOR_COUNT } from '../src/sim/sectorTable';
import { thinkSectors } from '../src/sim/sectors';
import { dist } from '../src/sim/vec';
import { mergeable, THEATRE, thinkTheatre } from '../src/sim/theatre';
import type { Match } from '../src/sim/sim';
import type { Faction, Front, Unit } from '../src/sim/types';
import { OWN_COUNT } from '../src/sim/unitIntent';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 P1, fourth file: the three tests the stage D review asked for (the merge freeze of the defender's ladder, the
 * garrison minimum of a side that strips its garrisons, the home guard against a pocket), and the party's contact line
 * (bypassTable.ts).
 */
const data = loadGameData();
const W = 3200;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 2600, z: 800 }, kind: 'town', owner: 1 },
];
const def = labMap({ id: 'lab_ops_d', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: W - 40, z: 800 }]], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function put(world: World, owner: number, id: string, p: V2): Unit {
  const u = world.spawnUnit(owner, id, p, world.factions[owner].fronts[0].id);
  u.behavior = 'advance';
  return u;
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) out.push(put(world, owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }));
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
function ring(world: World, owner: number, c: V2, r: number, n: number): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push(put(world, owner, 'infantry', { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r })); }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
/** A confirmed threat of the defender's ladder, as defence.ts records one. */
const threat = (over: Partial<ThreatRecord>): ThreatRecord => ({
  id: 1, sectors: [0, 1], centre: 0, place: null, pos: { x: 1800, z: 800 }, strength: 1000, units: 10, own: 1000, ownAll: 1000, dir: 0, closing: 0,
  confidence: 1, since: 0, confirmedAt: 1, seenAt: 0, level: 2, levelAt: 0, contact: true, pocket: [], shoulders: [-1, -1], depthM: 0, inPocket: 0, lead: 0, leadAt: 0, leadPos: null, feedM: 1e9,
  ...over,
} as ThreatRecord);

describe('the merge freeze of the defender\'s ladder (theatre.mergeable)', () => {
  afterEach(() => { DEFENCE_AB.on = true; });

  it('a front is not merged while a threat presses at the level that holds the fronts; it is again when the threat is gone or the ladder is off', () => {
    const { world, f } = field();
    const s = f.fronts[0];
    thinkTheatre(world, f); // (the front's record: its age counts from here)
    world.tick += Math.round((THEATRE.minAgeS + 5) * world.tickHz);
    expect(mergeable(world, f, s)).toBe(true);
    // a penetration two sectors wide: pressLevel reads the threat's own level
    f.command.defence = { ...(f.command.defence ?? {}), threats: [threat({ level: 2, pocket: [0, 1], depthM: 100, inPocket: 500 })], reserves: f.command.defence?.reserves ?? [], noBlow: f.command.defence?.noBlow ?? [] } as Faction['command']['defence'];
    expect(pressLevel(f)).toBeGreaterThanOrEqual(DEFENCE.frontsHoldLevel);
    expect(mergeable(world, f, s)).toBe(false);
    // an enemy line that only stands opposite (no pocket, not outweighing) is no reason to freeze
    f.command.defence!.threats = [threat({ level: 2, pocket: [], strength: 1000, ownAll: 1000 })];
    expect(pressLevel(f)).toBe(0);
    expect(mergeable(world, f, s)).toBe(true);
    // one that outweighs what we can bring there is
    f.command.defence!.threats = [threat({ level: 2, pocket: [], strength: 1000 * DEFENCE.outweighRatio + 10, ownAll: 1000 })];
    expect(mergeable(world, f, s)).toBe(false);
    DEFENCE_AB.on = false;
    expect(mergeable(world, f, s)).toBe(true);
  });
});

describe('the garrison minimum of a side that strips its garrisons (command.assignGarrisons)', () => {
  it('a duel sends the minimum to a threatened town and keeps it: no surplus is sent, stripped and sent again', () => {
    const { world, f } = field();
    const town = world.objectives.find((o) => o.id === 'mid')!;
    const near = blob(world, 0, { x: town.pos.x - 250, z: town.pos.z }, 10);
    // (the rest of the army: the garrison budget is a share of it)
    const rest = blob(world, 0, { x: 300, z: 300 }, 30);
    // the known enemy at the town is worth far more than the minimum garrison: `want` asks for all ten
    blob(world, 1, { x: town.pos.x + 200, z: town.pos.z }, 12);
    const d: Directive[] = [{ kind: 'defend', obj: town.id, pos: town.pos, priority: 1, assigned: 0 }];
    f.command.threatAt[town.id] = world.time;
    const garrison = (): number[] => [...near, ...rest].filter((u) => u.opRole === 'garrison' && u.opObjective === town.id).map((u) => u.id);
    assignGarrisons(world, f, d);
    const first = garrison();
    expect(first.length).toBe(HQ.minGarrison);
    const moved = OWN_COUNT.claimed;
    for (let k = 0; k < 4; k++) {
      world.tick += Math.round(HQ.everySeconds * world.tickHz);
      f.command.threatAt[town.id] = world.time;
      assignGarrisons(world, f, d);
      expect(garrison()).toEqual(first);
    }
    // (nobody else was claimed in those four looks)
    expect(OWN_COUNT.claimed).toBe(moved);
    expect(d[0].assigned).toBe(HQ.minGarrison);
  });
});

describe('the home guard and a pocket (homeguard.ts with supplyField pockets)', () => {
  it('an alarm at the capital recalls free squads with a way home, never those that stand in a pocket', () => {
    const run = (pocket: boolean): { inside: number; outside: number; alarm: boolean } => {
      const { world, f } = field();
      const hq = world.hqPos(0);
      const c = { x: 900, z: 350 };
      const inside = blob(world, 0, c, 6);
      const outside = blob(world, 0, { x: 500, z: 1300 }, 6);
      if (pocket) ring(world, 1, c, 240, 44);
      // the raid on the capital
      blob(world, 1, { x: hq.x + 330, z: hq.z }, 14);
      for (const u of world.unitsOf(1)) world.visibleTo[0]?.add(u.id);
      updateSupplyField(world, 0);
      expect(pocketOf(world, inside[0]) !== null).toBe(pocket);
      for (let k = 0; k < 5; k++) {
        world.tick += Math.round(5 * world.tickHz);
        thinkHomeDefence(world, f);
      }
      const guard = (u: Unit): boolean => u.opRole === 'garrison' && !!u.opObjective && u.opObjective.startsWith('hq:');
      return { inside: inside.filter(guard).length, outside: outside.filter(guard).length, alarm: f.command.homeThreat.active };
    };
    const a = run(true);
    expect(a.alarm).toBe(true);
    expect(a.outside).toBeGreaterThan(0);
    expect(a.inside).toBe(0);
    // (the same squads with a way home are guards like any other: the rule is the pocket, not the place)
    const b = run(false);
    expect(b.alarm).toBe(true);
    expect(b.inside + b.outside).toBeGreaterThan(0);
    expect(b.inside).toBeGreaterThan(0);
    expect(HOME.guardRadiusM).toBeGreaterThan(900);
  });
});

describe('a party fights the contact on its way (bypassTable.ts, frontai.partyAnchor)', () => {
  afterEach(() => { (BYPASS as { on: boolean }).on = true; });

  it('contact off to a side of the way is not its contact line; contact ahead and contact round the objective are; a marching party takes none', () => {
    const { world, f } = field();
    const s: Front = f.fronts[0];
    const from = { x: 1000, z: 400 };
    const to = { x: 1800, z: 400 };
    const side = { x: 1300, z: 400 + BYPASS.corridorM + 120 }; // a body abeam of the way
    const cells = (list: V2[]): void => { world.frontInfo[0] = { ...(world.frontInfo[0] ?? {}), cells: list } as World['frontInfo'][number]; };
    cells([side]);
    expect(frontAnchor(world, 0, to)).toEqual(side);
    expect(partyAnchor(world, 0, s, from, to)).toBeNull();
    const ahead = { x: 1400, z: 430 };
    cells([side, ahead]);
    expect(partyAnchor(world, 0, s, from, to)).toEqual(ahead);
    // behind the body: not its fight
    cells([{ x: from.x - 80, z: 400 }]);
    expect(partyAnchor(world, 0, s, from, to)).toBeNull();
    // round the objective every contact counts, whatever the side
    const atObj = { x: to.x + 40, z: to.z + BYPASS.corridorM - 30 };
    cells([atObj]);
    expect(partyAnchor(world, 0, s, from, to)).toEqual(atObj);
    cells([ahead]);
    marching.add(s);
    expect(partyAnchor(world, 0, s, from, to)).toBeNull();
    marching.delete(s);
    (BYPASS as { on: boolean }).on = false;
    cells([side]);
    expect(partyAnchor(world, 0, s, from, to)).toEqual(side);
  });
});

describe('reopen the route (hqOps.ts, sectorAxis.reopens: the consumer of supplyState.feedThreats)', () => {
  afterEach(() => { (HQ_OPS as { reopen: boolean }).reopen = true; });
  const kill = (world: World, us: readonly Unit[]): void => { for (const u of us) u.hp = 0; world.removeDead(); world.spatial.rebuild(world.aliveUnits); };
  const setup = (): { world: World; f: Faction; foes: Unit[] } => {
    const { world, f } = field();
    // our line far forward on the road, a free body near home, an enemy party on the road between them
    for (let z = 700; z <= 900; z += 40) put(world, 0, 'infantry', { x: 2000, z });
    f.fronts[0].front = { x: 2000, z: 800 };
    blob(world, 0, { x: 800, z: 860 }, 14);
    const foes: Unit[] = [];
    for (let z = 760; z <= 840; z += 20) foes.push(put(world, 1, 'infantry', { x: 1300, z }));
    world.spatial.rebuild(world.aliveUnits);
    for (const u of foes) world.visibleTo[0]?.add(u.id);
    world.tick += world.tickHz * 4;
    updateSupplyField(world, 0);
    missionsDirty(world);
    return { world, f, foes };
  };
  const reopenTasks = (f: Faction) => f.command.tasks.list.filter((t) => t.kind === 'axis' && t.reopen !== undefined && t.state !== 'failed' && t.state !== 'done');

  it('a hit on a line of communication gets one party sized against the enemy there, from the home side; it ends when the hit is gone', () => {
    const { world, f, foes } = setup();
    const hits = feedThreats(world, 0);
    expect(hits.length).toBe(1);
    thinkSectors(world, f);
    thinkAxes(world, f);
    const ts = reopenTasks(f);
    expect(ts.length).toBe(1);
    const t = ts[0];
    expect(dist(t.pos!, hits[0].at)).toBeLessThan(100);
    expect(t.axis![0].x).toBeLessThan(hits[0].at.x - 100); // (its tail is nearer home)
    expect(t.assigned).toBeGreaterThanOrEqual(HQ_OPS.reopenMin);
    expect(t.assigned).toBeLessThanOrEqual(HQ_OPS.reopenMax);
    expect(t.press).toBe(true);
    // not a second one for the same hit
    world.tick += world.tickHz * 40;
    updateSupplyField(world, 0);
    missionsDirty(world);
    thinkAxes(world, f);
    expect(reopenTasks(f).length).toBe(1);
    // the enemy is gone (and forgotten): the party goes back to its owners
    kill(world, foes);
    world.tick += world.tickHz * 120;
    updateSupplyField(world, 0);
    missionsDirty(world);
    expect(feedThreats(world, 0)).toEqual([]);
    const done = SECTOR_COUNT['reopenDone'] ?? 0;
    thinkAxes(world, f);
    expect(reopenTasks(f).length).toBe(0);
    expect((SECTOR_COUNT['reopenDone'] ?? 0) - done).toBe(1);
  });

  it('switched off: the hit is left alone', () => {
    (HQ_OPS as { reopen: boolean }).reopen = false;
    const { world, f } = setup();
    thinkSectors(world, f);
    thinkAxes(world, f);
    expect(reopenTasks(f).length).toBe(0);
  });
});

describe('the bypass (bypassTable.ts, sectorAxis.bypasses)', () => {
  const setup = (head: V2): { world: World; f: Faction; us: Unit[]; foes: Unit[]; id: number } => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1700, z: 800 }, 14);
    const foes = blob(world, 1, { x: 2100, z: 800 }, 24);
    for (const u of foes) world.visibleTo[0]?.add(u.id);
    thinkSectors(world, f);
    const r = openAxisTask(world, f, { points: [{ x: 1700, z: 800 }, head], unitIds: us.map((u) => u.id), manual: false, press: true });
    if (!r.ok) throw new Error(r.reason);
    // assembled and off; the contact line is in front of the body, on the party's way
    world.tick += 95 * world.tickHz;
    stepAxisTasks(world, f);
    world.frontInfo[0] = { ...(world.frontInfo[0] ?? {}), cells: [{ x: 1960, z: 800 }] } as World['frontInfo'][number];
    return { world, f, us, foes, id: r.task.id };
  };
  const held = (world: World, f: Faction, s: number): void => {
    planParties(world, f, planParty);
    world.tick += s * world.tickHz;
    planParties(world, f, planParty);
  };

  it('a party held by a body in its way goes round it by a waypoint abeam and leaves a screen; it marches there without taking up the contact', () => {
    const { world, f, id } = setup({ x: 2600, z: 800 });
    const t = f.command.tasks.list.find((x) => x.id === id)!;
    expect(t.state).toBe('active');
    held(world, f, BYPASS.afterS + 2);
    expect(t.party!.mode).toBe('hold');
    const before = SECTOR_COUNT['bypassOpened'] ?? 0;
    const n0 = t.assigned;
    thinkAxes(world, f);
    expect((SECTOR_COUNT['bypassOpened'] ?? 0) - before).toBe(1);
    expect(t.bypassed).toBe(1);
    expect(t.axis!.length).toBe(3);
    const via = t.axis![1];
    // abeam of the body (x near its middle), clear of its edge
    expect(Math.abs(via.x - 2100)).toBeLessThan(80);
    expect(Math.abs(via.z - 800)).toBeGreaterThan(BYPASS.aroundM);
    expect(marching.has(t.party!)).toBe(true);
    const screen = f.command.tasks.list.find((x) => x.screen && x.shoulderOf === t.id)!;
    expect(screen).toBeDefined();
    expect(screen.assigned).toBeGreaterThanOrEqual(BYPASS.screenMin);
    expect(screen.assigned).toBeLessThanOrEqual(BYPASS.screenMax);
    stepAxisTasks(world, f);
    expect(t.assigned).toBe(n0 - screen.assigned);
    expect(OWN_COUNT.takenWithoutTransfer).toBe(0);
    // it is bound for the waypoint and its planner does not hold at the old contact
    planParties(world, f, planParty);
    expect(t.party!.mode).not.toBe('hold');
    expect(dist(t.party!.targetPos, via)).toBeLessThan(5);
    // not a second look before its time, and not more than BYPASS.max
    thinkAxes(world, f);
    expect(t.bypassed).toBe(1);
  });

  it('not when the body sits on the objective: that is the fight it was sent for', () => {
    const { world, f, id } = setup({ x: 2140, z: 800 });
    const t = f.command.tasks.list.find((x) => x.id === id)!;
    held(world, f, BYPASS.afterS + 2);
    const before = SECTOR_COUNT['bypassRefused:objective'] ?? 0;
    thinkAxes(world, f);
    expect(t.bypassed ?? 0).toBe(0);
    expect((SECTOR_COUNT['bypassRefused:objective'] ?? 0) - before).toBe(1);
  });
});
