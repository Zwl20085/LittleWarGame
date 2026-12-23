import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { thinkFronts } from '../src/sim/fronts';
import { frontRuns } from '../src/sim/sectorLine';
import { onScreen, SECTOR_AB, SECTORS } from '../src/sim/sectorTable';
import { attackForce, frontCoverage, leaveSector, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { step, type Match } from '../src/sim/sim';
import { strengthAt, unitValue } from '../src/sim/strength';
import type { Faction, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { tick } from './fixtures/firefight';

/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1; sectors.ts). A hand-made level map: two capitals on
 * the west and east edges, a column of four towns each 600 m apart, so the front is one straight north-south line of
 * about 1.66 km (7 sectors) half-way between the columns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_sectors', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}

/** `n` rifle squads of `owner` in a blob round `c`. */
function blob(world: World, owner: number, c: V2, n: number): Unit[] {
  const front = world.factions[owner].fronts[0].id;
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, 'infantry', { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }, front);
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
const taskOfSector = (f: Faction, s: Sector) => f.command.tasks.list.find((t) => t.id === s.taskId)!;
const squadsOn = (world: World, f: Faction, s: Sector): Unit[] => world.unitsOf(f.id).filter((u) => u.hp > 0 && u.taskId === s.taskId);

afterEach(() => { SECTOR_AB.on = true; SECTOR_AB.digIn = true; });

describe('the line and its sectors', () => {
  it('is cut into sectors of about 250 m, each a task of one front', () => {
    const { world, f } = field();
    const runs = frontRuns(world, 0);
    expect(runs.length).toBe(1);
    expect(runs[0].lengthM).toBeGreaterThan(1500);
    const list = look(world, f);
    expect(list.length).toBe(Math.round(runs[0].lengthM / SECTORS.lengthM));
    for (const s of list) {
      expect(s.lengthM).toBeGreaterThan(SECTORS.lengthM * 0.7);
      expect(s.lengthM).toBeLessThan(SECTORS.lengthM * 1.3);
      expect(Math.cos(s.facing)).toBeGreaterThan(0.9); // the enemy is to the east
      expect(f.fronts.some((x) => x.id === s.frontId)).toBe(true);
      const t = taskOfSector(f, s);
      expect([t.kind, t.owner, t.target]).toEqual(['sector', 'front', `sector:${s.id}`]);
    }
    // In order along the line, end to end.
    for (let i = 1; i < list.length; i++) expect(dist(list[i - 1].b, list[i].a)).toBeLessThan(1);
  });

  it('stays as it is while the line does, and keeps its ids where a place changes hands elsewhere', () => {
    const { world, f } = field();
    const before = look(world, f).map((s) => ({ id: s.id, a: { ...s.a }, b: { ...s.b }, taskId: s.taskId }));
    world.tick += 30 * world.tickHz;
    expect(look(world, f).map((s) => ({ id: s.id, a: s.a, b: s.b, taskId: s.taskId }))).toEqual(before);
    // A sector that has drifted less than the threshold is not cut again.
    const first = sectorsOf(f)[0];
    first.pts = first.pts.map((p) => ({ x: p.x - SECTORS.recutMoveM * 0.5, z: p.z }));
    look(world, f);
    expect(sectorsOf(f)[0]).toBe(first);
    expect(sectorsOf(f).length).toBe(before.length);
    // The northernmost enemy town falls: the line there swings east; the southern half is untouched.
    world.objectives.find((o) => o.id === 'e0')!.owner = 0;
    const after = look(world, f);
    const south = before.filter((s) => s.a.z > 900);
    expect(south.length).toBeGreaterThanOrEqual(2);
    for (const s of south) expect(after.find((x) => x.id === s.id)).toMatchObject({ a: s.a, b: s.b, taskId: s.taskId });
    expect(after.length).toBeGreaterThan(before.length);
  });

  it('goes away with the switch off', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    expect(look(world, f).length).toBeGreaterThan(0);
    SECTOR_AB.on = false;
    thinkSectors(world, f);
    expect(sectorsOf(f).length).toBe(0);
    expect(f.command.tasks.list.some((t) => t.kind === 'sector')).toBe(false);
    expect(mine.some((u) => u.taskId !== undefined || onScreen(u))).toBe(false);
  });
});

describe('the force budget', () => {
  it('fills every screen first; the attack force is what remains', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    const list = look(world, f);
    for (const s of list) {
      expect(s.assigned).toBeGreaterThanOrEqual(1);
      expect(['manned', 'thin']).toContain(s.state);
      expect(taskOfSector(f, s)).toMatchObject({ state: 'active', assigned: s.assigned });
      expect(squadsOn(world, f, s).length).toBe(s.assigned);
      expect(Object.keys(s.posts).length).toBe(s.assigned);
    }
    const screens = mine.filter((u) => onScreen(u));
    expect(screens.length).toBe(list.length);
    const rest = attackForce(world, f);
    expect(rest.length).toBe(mine.length - list.length);
    expect(rest.some((u) => onScreen(u))).toBe(false);
    expect(f.command.sectors!.attackForce).toBe(rest.length);
    expect(f.command.sectors!.cover).toBe(1);
  });

  it('a unit taken away is a transfer: the sector is told at once and filled again at the next look', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const s = look(world, f)[2];
    const u = squadsOn(world, f, s)[0];
    leaveSector(f, u, 'recalled');
    expect([u.taskId, onScreen(u), s.assigned]).toEqual([undefined, false, 0]);
    expect(taskOfSector(f, s)).toMatchObject({ state: 'blocked', reason: 'recalled' });
    // The player's direct order: the unit is not dealt again, another squad takes the screen.
    u.manual = { type: 'hold', pos: { ...u.pos } } as Unit['manual'];
    thinkSectors(world, f);
    expect(s.assigned).toBe(1);
    expect(squadsOn(world, f, s)[0]).not.toBe(u);
    expect(taskOfSector(f, s).state).toBe('active');
    // … and one found under a manual order at a look is struck off the same way.
    const v = squadsOn(world, f, sectorsOf(f)[4])[0];
    v.manual = { type: 'hold', pos: { ...v.pos } } as Unit['manual'];
    thinkSectors(world, f);
    expect(v.taskId).toBeUndefined();
    expect(sectorsOf(f)[4].assigned).toBe(1);
  });

  it('with too few squads coverage is widened and reported; nothing is silently empty', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 3);
    const list = look(world, f);
    expect(f.command.sectors!.cover).toBe(SECTORS.maxCoverSectors);
    expect(list.filter((s) => s.state === 'stretched').length).toBe(6);
    const empty = list.filter((s) => s.state === 'unmanned');
    expect(empty.length).toBe(1);
    for (const s of list) {
      if (s.state === 'stretched') expect(taskOfSector(f, s)).toMatchObject({ state: 'active', reason: 'stretched' });
      else expect(taskOfSector(f, s)).toMatchObject({ state: 'blocked', reason: 'noForce' });
      expect(s.host === null).toBe(s.state === 'unmanned');
    }
    // One squad pickets three sectors from the middle one.
    expect(list.reduce((n, s) => n + s.assigned, 0)).toBe(2);
    // Nobody at all: every sector says so.
    const none = field();
    for (const s of look(none.world, none.f)) expect([s.state, s.reason, taskOfSector(none.f, s).state]).toEqual(['unmanned', 'noForce', 'blocked']);
  });

  it('a side that defends its capital, contracts or withdraws still mans its line', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    for (const s of f.fronts) { s.reason = 'reason.homeDefence'; s.posture = 'withdraw'; s.mode = 'hold'; }
    f.directive = { ...f.directive, kind: 'contract' };
    f.command.homeThreat.active = true;
    const list = look(world, f);
    expect(list.every((s) => s.state !== 'unmanned' && s.host !== null)).toBe(true);
    expect(list.reduce((n, s) => n + s.assigned, 0)).toBeGreaterThanOrEqual(4);
    // The squads stay in their own fronts: no transfer for a sector.
    expect(world.unitsOf(0).every((u) => f.fronts.some((x) => x.id === u.frontId))).toBe(true);
  });

  it('hysteresis: a threat that goes again does not send the extra squads back before minStayS; coverage per squad changes only after coverHoldS', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    const foe = blob(world, 1, { x: 2150, z: 300 }, 4);
    for (const e of foe) world.visibleTo[0]?.add(e.id);
    const s = look(world, f).reduce((best, x) => (x.enemy > best.enemy ? x : best));
    const n = s.assigned;
    expect(n).toBeGreaterThan(1);
    for (const e of foe) e.hp = 0;
    world.removeDead();
    world.spatial.rebuild(world.aliveUnits);
    world.tick += 20 * world.tickHz;
    look(world, f);
    expect([s.enemy, s.desired, s.assigned]).toEqual([0, 1, n]);
    world.tick += SECTORS.minStayS * world.tickHz;
    look(world, f);
    expect(s.assigned).toBe(1);
    // Twelve of the sixteen squads go: the screens no longer fit one a sector, but the line is not re-dealt at once.
    for (const u of mine.filter((x) => !onScreen(x)).slice(0, 9)) u.hp = 0;
    for (const u of mine.filter((x) => onScreen(x)).slice(0, 3)) u.hp = 0;
    world.removeDead();
    world.spatial.rebuild(world.aliveUnits);
    look(world, f);
    expect(f.command.sectors!.cover).toBe(1);
    world.tick += (SECTORS.coverHoldS + 1) * world.tickHz;
    look(world, f);
    expect(f.command.sectors!.cover).toBeGreaterThan(1);
    expect(sectorsOf(f).some((x) => x.state === 'stretched')).toBe(true);
  });

  it("the player's side is dealt only while the auto-HQ is on; its sectors are reported either way", () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    (f as { isPlayer: boolean }).isPlayer = true;
    f.autoCommand = false;
    expect(look(world, f).every((s) => s.assigned === 0 && s.state === 'unmanned')).toBe(true);
    f.autoCommand = true;
    expect(look(world, f).every((s) => s.assigned >= 1)).toBe(true);
  });

  it('one strength estimate: the enemy opposite is strength.strengthAt', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const foe = blob(world, 1, { x: 2150, z: 300 }, 4);
    for (const e of foe) world.visibleTo[0]?.add(e.id);
    const list = look(world, f);
    const s = list.reduce((best, x) => (x.enemy > best.enemy ? x : best));
    expect(s.mid.z).toBeLessThan(600);
    const ahead = { x: s.mid.x + Math.cos(s.facing) * SECTORS.oppositeAheadM, z: s.mid.z + Math.sin(s.facing) * SECTORS.oppositeAheadM };
    expect(s.enemy).toBeCloseTo(strengthAt(world, 0, ahead, SECTORS.oppositeM));
    expect(s.enemy).toBeGreaterThanOrEqual(unitValue(foe[0]));
    expect(s.desired).toBeGreaterThan(1);
    expect(s.assigned).toBe(s.desired);
  });
});

describe('extension and defence', () => {
  /** Sixteen squads from a blob, the front planner (fronts.thinkFronts: sectors, slots) and the unit executor for five minutes; no HQ. */
  function hold(digIn: boolean): { world: World; f: Faction; mine: Unit[] } {
    SECTOR_AB.digIn = digIn;
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1800, z: 800 }, 16);
    for (let i = 0; i < 300 * world.tickHz; i++) {
      if (world.tick % (2 * world.tickHz) === 0) thinkFronts(world, f);
      tick({ world, c: { x: 2000, z: 800 }, shots: [] });
    }
    return { world, f, mine };
  }

  it('the squads of the sectors spread along the line, touch their neighbours, and dig in for nothing', () => {
    const { world, f, mine } = hold(true);
    const list = sectorsOf(f);
    const line = mine.filter((u) => onScreen(u)).sort((a, b) => a.pos.z - b.pos.z);
    expect(line.length).toBe(list.length);
    // Every squad stands at its post, just behind the line …
    for (const s of list) for (const u of squadsOn(world, f, s)) {
      expect(dist(u.pos, s.posts[u.id])).toBeLessThan(SECTORS.standM);
      expect(u.pos.x).toBeGreaterThan(1900);
    }
    // … a sector apart from its neighbours, the ends of the line within half a sector of a squad.
    const zs = line.map((u) => u.pos.z);
    const gaps = zs.slice(1).map((z, i) => z - zs[i]);
    expect(Math.max(...gaps)).toBeLessThan(SECTORS.lengthM * 1.3);
    expect(zs[0]).toBeLessThan(SECTORS.lengthM * 0.75);
    expect(D - zs[zs.length - 1]).toBeLessThan(SECTORS.lengthM * 0.75);
    expect(frontCoverage(world, 0)).toBeGreaterThan(0.95);
    // Dug in: a finished own trench bay at the post of (nearly) every squad …
    const bays = world.forts.filter((w) => w.owner === 0 && w.kind === 'trench');
    const dug = line.filter((u) => bays.some((w) => w.progress >= 1 && dist(w.pos, u.pos) < 20));
    expect(dug.length).toBeGreaterThanOrEqual(list.length - 1);
    // … for nothing: the same five minutes without the dig-in leave the same production in stock, and no trench.
    const plain = hold(false);
    expect(plain.world.forts.filter((w) => w.kind === 'trench').length).toBe(0);
    expect(f.p).toBeCloseTo(plain.f.p, 6);
    console.log(`spread: gaps ${gaps.map((g) => g.toFixed(0)).join(' ')} m; dug in ${dug.length}/${line.length} squads; ${bays.filter((w) => w.progress >= 1).length}/${bays.length} bays finished`);
  });
});

describe('coverage, with the whole planner (sim.step)', () => {
  /** Two blobs of 20 rifle squads 900 m apart; coverage of both sides' fronts every 30 s for 5 minutes. */
  function war(on: boolean): number[][] {
    SECTOR_AB.on = on;
    const { match, world } = field();
    blob(world, 0, { x: 1550, z: 800 }, 20);
    blob(world, 1, { x: 2450, z: 800 }, 20);
    const out = [[frontCoverage(world, 0), frontCoverage(world, 1)]];
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 30 * world.tickHz; i++) step(match);
      out.push([frontCoverage(world, 0), frontCoverage(world, 1)]);
    }
    return out;
  }
  const mean = (rows: number[][], from: number, to: number): number => rows.slice(from, to + 1).flat().reduce((a, b) => a + b, 0) / ((to - from + 1) * 2);

  it('rises from a blob start to a manned line; without the mechanism it does not', () => {
    const off = war(false);
    const on = war(true);
    const fmt = (rows: number[][]): string => rows.map((r) => r.map((x) => x.toFixed(2)).join('/')).join(' ');
    console.log(`coverage side0/side1 every 30 s\n  off: ${fmt(off)}\n  on:  ${fmt(on)}\n  mean 90-150 s: off ${mean(off, 3, 5).toFixed(2)} on ${mean(on, 3, 5).toFixed(2)}; mean 90-300 s: off ${mean(off, 3, 10).toFixed(2)} on ${mean(on, 3, 10).toFixed(2)}`);
    expect(off[0]).toEqual([0, 0]);
    expect(mean(on, 3, 5)).toBeGreaterThan(0.6);
    expect(mean(on, 3, 5)).toBeGreaterThan(mean(off, 3, 5) + 0.3);
    expect(mean(on, 3, 10)).toBeGreaterThan(mean(off, 3, 10) + 0.2);
  });
});
