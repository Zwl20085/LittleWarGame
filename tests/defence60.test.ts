import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE, DEFENCE_AB, threatsOf } from '../src/sim/defenceTable';
import { openPincer, splitArms, thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTORS, onScreen } from '../src/sim/sectorTable';
import { attackForce, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { roleOf } from '../src/sim/squadLadder';
import { ROLES } from '../src/sim/squadTable';
import { distToRoute, feedRoute, routeCapacity, vulnerablePoints } from '../src/sim/supplyLines';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { OWNER_PRIORITY, transfer, withdrawing } from '../src/sim/unitIntent';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 stage B round 3: the defender's ladder (defence.ts), operations (sectorAxis.ts), the supply-line interface
 * (supplyLines.ts) and unit intents / ownership (unitIntent.ts; docs/AI_DESIGN.md package P1). The map of
 * sectors60.test.ts: one straight north-south line of about 1.66 km between two columns of towns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_defence', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const front = world.factions[owner].fronts[0].id;
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }, front);
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
const look = (world: World, f: Faction): readonly Sector[] => {
  if (f.command.sectors) f.command.sectors.cutAt = 0;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const again = (world: World, f: Faction, s: number = SECTORS.contactEveryS + 1): readonly Sector[] => {
  world.tick += s * world.tickHz;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const nearest = (list: readonly Sector[], z: number): Sector => list.reduce((best, x) => (Math.abs(x.mid.z - z) < Math.abs(best.mid.z - z) ? x : best));
const show = (world: World, us: readonly Unit[]): void => { for (const e of us) world.visibleTo[0]?.add(e.id); world.spatial.rebuild(world.aliveUnits); };

afterEach(() => { SECTOR_AB.on = true; SECTOR_AB.axes = true; SECTOR_AB.pincer = true; DEFENCE_AB.on = true; });

describe('unit intents and ownership (unitIntent.ts)', () => {
  it('a sector gives its squad a hold intent at its post; the squad holds whatever its front is doing', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    const list = look(world, f);
    const held = mine.filter((u) => u.intent?.owner === 'sector');
    expect(held.length).toBeGreaterThanOrEqual(list.length);
    for (const u of held) {
      const s = list.find((x) => x.taskId === u.intent!.missionId)!;
      expect(dist(u.intent!.goal, s.posts[u.id] ?? f.command.sectors!.resPosts[u.id])).toBeLessThan(1);
      expect([u.intent!.stance, u.manual]).toEqual(['hold', null]);
    }
    const front = f.fronts[0];
    front.posture = 'assault';
    front.mode = 'push';
    expect(roleOf(held[0], front)).toBe(ROLES.hold);
    // (hqOps: nobody is free of a mission while the front holds; one taken back from the reserve is its front's again)
    const free = mine.find((u) => u.intent?.owner !== 'sector')!;
    transfer(free, null, 'test');
    expect(roleOf(free, front)).toBe(ROLES.line);
  });

  it('transfer is the one door: a higher mission takes a unit and the loser is told; a lower one does not; the player beats all', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    look(world, f);
    const u = mine.find((x) => x.intent?.owner === 'sector')!;
    const task = u.taskId;
    expect(OWNER_PRIORITY.axis).toBeGreaterThan(OWNER_PRIORITY.reserve);
    // A reserve (50) takes it from its sector (40): the sector's roll loses it at once.
    expect(transfer(u, { owner: 'reserve', missionId: 900, goal: { x: 1500, z: 800 }, stance: 'hold' }, 'test')).toBe(true);
    expect([u.intent!.owner, u.taskId === task, onScreen(u)]).toEqual(['reserve', false, true]);
    // The sector's budget does not take it back; the sector is filled with another squad.
    look(world, f);
    expect(u.intent!.owner).toBe('reserve');
    expect(world.unitsOf(0).some((x) => x.taskId === task && x !== u)).toBe(true);
    // An axis (60) takes it from the reserve; a reserve cannot take it back.
    expect(transfer(u, { owner: 'axis', missionId: 901, goal: { x: 2000, z: 800 }, stance: 'advance' }, 'test')).toBe(true);
    expect(transfer(u, { owner: 'reserve', missionId: 900, goal: { x: 1500, z: 800 }, stance: 'hold' }, 'test')).toBe(false);
    expect(u.intent!.missionId).toBe(901);
    // Released: its front's again.
    expect(transfer(u, null, 'done')).toBe(true);
    expect([u.intent, onScreen(u)]).toEqual([undefined, false]);
    // A unit under the player's direct order is nobody's to take.
    u.manual = { x: 1500, z: 800 } as never;
    expect(transfer(u, { owner: 'counter', missionId: 902, goal: { x: 2000, z: 800 }, stance: 'assault' }, 'test')).toBe(false);
  });

  it('a sector that falls back gives a withdraw intent: its squad goes to the new post and does not stop to fight on the way', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const list = look(world, f);
    const s = nearest(list, 800);
    const squad = world.unitsOf(0).find((u) => u.taskId === s.taskId && s.posts[u.id])!;
    squad.pos = { ...s.posts[squad.id] };
    show(world, blob(world, 1, { x: s.mid.x + 150, z: s.mid.z }, 40));
    again(world, f);
    expect(s.shiftM).toBeLessThan(0);
    expect(squad.intent!.stance).toBe('withdraw');
    expect(squad.intent!.mayHalt).toBe('never');
    expect(dist(squad.intent!.goal, s.posts[squad.id])).toBeLessThan(1);
    expect(withdrawing(squad)).toBe(true);
    // There: it holds again.
    squad.pos = { ...s.posts[squad.id] };
    again(world, f);
    expect(squad.intent!.stance).toBe('hold');
    expect(withdrawing(squad)).toBe(false);
  });
});

describe("the defender's ladder (defence.ts)", () => {
  it('a known mass opposite a lane is a threat after sustainS, not before; an unseen one is none; it clears only after clearS', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const list = look(world, f);
    const s = nearest(list, 600);
    const foe = blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, 30);
    // Not seen: nothing. (The lab arena is an open-information match; here the fog is on.)
    (world.config as { infoMode: string }).infoMode = 'fog';
    world.visibleTo[0].clear();
    again(world, f);
    again(world, f, DEFENCE.sustainS + 2);
    expect(threatsOf(f).length).toBe(0);
    // Seen: a candidate at once, a threat when it has lasted.
    show(world, foe);
    again(world, f);
    expect(threatsOf(f).length).toBe(0);
    again(world, f, DEFENCE.sustainS + 2);
    const th = threatsOf(f);
    expect(th.length).toBe(1);
    expect(th[0].sectors).toContain(s.id);
    expect(th[0].level).toBeGreaterThanOrEqual(1);
    expect(th[0].units).toBeGreaterThanOrEqual(DEFENCE.massMinSquads);
    // The threatened sector is thickened: more squads on it than its need.
    expect(s.thicken).toBeGreaterThan(0);
    expect(world.unitsOf(0).filter((u) => u.taskId === s.taskId && s.posts[u.id]).length).toBeGreaterThan(1);
    // The mass goes: the record stays for clearS, then goes; the thickening with it.
    for (const e of foe) { e.hp = 0; }
    world.removeDead?.();
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    expect(threatsOf(f).length).toBe(1);
    again(world, f, DEFENCE.clearS + 2);
    again(world, f);
    expect(threatsOf(f).length).toBe(0);
    expect(s.thicken).toBe(0);
  });

  it('keeps an operational reserve off the attack force and commits it behind the threatened lane', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 26);
    blob(world, 0, { x: 1450, z: 800 }, 6, 'medium_tank');
    const list = look(world, f);
    const d = f.command.defence!;
    const withUnits = d.reserves.filter((x) => x.units.length > 0);
    expect(withUnits.length).toBe(1);
    const r = withUnits[0];
    expect(r.state).toBe('held');
    expect(r.units.length).toBeGreaterThanOrEqual(DEFENCE.opMin);
    const units = r.units.map((id) => world.units.get(id)!);
    // Tanks first; they are the reserve's, behind the line, and not the attack force's.
    expect(units.filter((u) => u.def.id === 'medium_tank').length).toBe(Math.min(6, r.units.length));
    expect(units.every((u) => u.intent?.owner === 'reserve' && u.intent.stance === 'hold' && u.intent.goal.x < 1900)).toBe(true);
    const force = new Set(attackForce(world, f).map((u) => u.id));
    // (no operation of the HQ under way: the front may attack, the reserve is its old share and not lent — hqOps.ts lends it only while the reserve takes the rest)
    expect(r.units.some((id) => force.has(id))).toBe(false);
    // A serious mass opposite the northern lane: the reserve is committed behind it.
    const s = nearest(list, 300);
    show(world, blob(world, 1, { x: s.mid.x + 300, z: s.mid.z }, 45));
    again(world, f);
    again(world, f, DEFENCE.sustainS + 2);
    again(world, f);
    expect(threatsOf(f)[0].level).toBeGreaterThanOrEqual(DEFENCE.commitLevel);
    expect(r.state).not.toBe('held');
    const mid = units.reduce((a, u) => ({ x: a.x + u.intent!.goal.x / units.length, z: a.z + u.intent!.goal.z / units.length }), { x: 0, z: 0 });
    expect(Math.abs(mid.z - threatsOf(f)[0].pos.z)).toBeLessThan(260);
    // The HQ's own axes stand down while the threat is that serious.
    thinkAxes(world, f);
    expect(f.command.tasks.list.some((t) => t.kind === 'axis' && !d.reserves.some((x) => x.counterTask === t.id || x.counterTask2 === t.id))).toBe(false);
    // Switch off: no reserve, no threats, its units their front's again.
    DEFENCE_AB.on = false;
    again(world, f);
    expect(f.command.defence?.reserves.length ?? 0).toBe(0);
    expect(units.every((u) => u.intent?.owner !== 'reserve')).toBe(true);
  });
});

describe('operations (sectorAxis.ts)', () => {
  it('a pincer is one operation with two arms that wait for each other; its units carry intents, not manual orders', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1550, z: 800 }, 40);
    look(world, f);
    const force = attackForce(world, f);
    const tails: [V2, V2] = [{ x: 1800, z: 300 }, { x: 1800, z: 1300 }];
    const arms = splitArms(force, tails, 12);
    expect([arms[0].length, arms[1].length]).toEqual([12, 12]);
    expect(arms[0].some((u) => arms[1].includes(u))).toBe(false);
    const op = openPincer(world, f, { junction: { x: 2300, z: 800 }, tails, arms }, true)!;
    expect([op.kind, op.state, op.arms.length]).toEqual(['pincer', 'forming', 2]);
    const tasks = op.arms.map((id) => f.command.tasks.list.find((t) => t.id === id)!);
    expect(tasks.every((t) => t.kind === 'axis' && t.manual === false && t.hold === true && t.state === 'forming')).toBe(true);
    expect(f.command.tasks.list.filter((t) => t.kind === 'operation').length).toBe(1);
    for (let k = 0; k < 2; k++) expect(arms[k].every((u) => u.manual === null && u.intent?.owner === 'axis' && u.intent.missionId === tasks[k].id && u.intent.stance === 'march')).toBe(true);
    // They are nobody else's: not the attack force's, not the budget's.
    look(world, f);
    const left = new Set(attackForce(world, f).map((u) => u.id));
    expect([...arms[0], ...arms[1]].some((u) => left.has(u.id))).toBe(false);
    expect([...arms[0], ...arms[1]].every((u) => u.intent?.owner === 'axis')).toBe(true);
  });
});

describe('supply lines (supplyLines.ts)', () => {
  it('feedRoute runs from the capital to the point; capacity and distance read off it', () => {
    const { world } = field();
    const p = { x: 1700, z: 600 };
    const r = feedRoute(world, 0, p);
    expect(r.ok).toBe(true);
    expect(r.lengthM).toBeGreaterThan(1500);
    expect(dist(r.path[0], world.hqPos(0))).toBeLessThan(120);
    expect(distToRoute(r, p)).toBeLessThan(60);
    expect(distToRoute(r, { x: 1700, z: 1500 })).toBeGreaterThan(300);
    // No river on this map: nothing to cut it at but its junctions; the road is the limit.
    expect(vulnerablePoints(r).every((v) => v.kind !== 'bridge' && v.kind !== 'ford')).toBe(true);
    const c = routeCapacity(r);
    expect([c.squadsPerMin, c.secondsFor(20)]).toEqual([Infinity, 0]);
    // One crossing on the way: it sets the flow, and the time for a force to pass.
    const one = routeCapacity({ ...r, crossings: [{ kind: 'bridge', pos: { x: 900, z: 800 } } as never] });
    expect(one.squadsPerMin).toBeGreaterThan(0);
    expect(one.secondsFor(20)).toBeGreaterThan(one.secondsFor(5));
  });
});
