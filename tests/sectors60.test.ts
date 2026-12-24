import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { thinkFronts } from '../src/sim/fronts';
import { frontRuns } from '../src/sim/sectorLine';
import { FRONTAGE, onScreen, SECTOR_AB, SECTORS } from '../src/sim/sectorTable';
import { HQ_OPS } from '../src/sim/hqOps';
import { AXES, thinkAxes } from '../src/sim/sectorAxis';
import { DEFENCE_AB } from '../src/sim/defenceTable';
import { teamPoints } from '../src/sim/squadFrontage';
import { resolveBlast } from '../src/sim/damage';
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

afterEach(() => { HQ_OPS.restToReserve = true; HQ_OPS.concentrate = true; SECTOR_AB.ops = true; SECTOR_AB.on = true; SECTOR_AB.digIn = true; SECTOR_AB.axes = true;
    SECTOR_AB.pincer = true;
    DEFENCE_AB.on = true; });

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
    DEFENCE_AB.on = false; // (the ladder's operational reserve has its own tests below)
    SECTOR_AB.pincer = false;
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

  it('hysteresis: a threat that goes again does not send the reserve back before minStayS; coverage per squad changes only after coverHoldS', () => {
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 16);
    const foe = blob(world, 1, { x: 2150, z: 300 }, 4);
    for (const e of foe) world.visibleTo[0]?.add(e.id);
    look(world, f);
    const b = f.command.sectors!;
    const n = Object.keys(b.reserves).length;
    expect(n).toBeGreaterThan(0);
    for (const e of foe) e.hp = 0;
    world.removeDead();
    world.spatial.rebuild(world.aliveUnits);
    world.tick += 20 * world.tickHz;
    look(world, f);
    expect(sectorsOf(f).every((s) => s.enemy === 0 && s.desired === 1)).toBe(true);
    expect(Object.keys(b.reserves).length).toBe(n);
    world.tick += SECTORS.minStayS * world.tickHz;
    look(world, f);
    expect(Object.keys(b.reserves).length).toBe(0);
    // Twelve of the sixteen squads go: the screens no longer fit one a sector, but the line is not re-dealt at once.
    for (const u of mine.filter((x) => !onScreen(x)).slice(0, 9)) u.hp = 0;
    for (const u of mine.filter((x) => onScreen(x)).slice(0, 3)) u.hp = 0;
    world.removeDead();
    world.spatial.rebuild(world.aliveUnits);
    look(world, f);
    expect(b.cover).toBe(1);
    world.tick += (SECTORS.coverHoldS + 1) * world.tickHz;
    look(world, f);
    expect(b.cover).toBeGreaterThan(1);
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
    const ahead = { x: s.standMid.x + Math.cos(s.facing) * SECTORS.oppositeAheadM, z: s.standMid.z + Math.sin(s.facing) * SECTORS.oppositeAheadM };
    expect(s.enemy).toBeCloseTo(strengthAt(world, 0, ahead, SECTORS.oppositeM));
    expect(s.enemy).toBeGreaterThanOrEqual(unitValue(foe[0]));
    expect(s.desired).toBeGreaterThan(1);
    // The strength above the screen is not put on the line: it is the block's reserve, behind it (depth, not a film).
    expect(s.assigned).toBe(1);
    const b = f.command.sectors!;
    const res = world.unitsOf(0).filter((u) => b.reserves[u.id] !== undefined);
    expect(res.length).toBeGreaterThanOrEqual(1);
    expect(res.length).toBeLessThanOrEqual(SECTORS.reserveMaxPerBlock * Math.ceil(list.length / SECTORS.reserveSpan));
    for (const u of res) {
      expect(onScreen(u)).toBe(true);
      const post = b.resPosts[u.id];
      const near = list.reduce((best, x) => (dist(x.standMid, post) < dist(best.standMid, post) ? x : best));
      // Behind the line (the enemy is east): not on it.
      expect(near.standMid.x - post.x).toBeGreaterThan(20);
    }
    expect(attackForce(world, f).some((u) => b.reserves[u.id] !== undefined)).toBe(false);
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
    DEFENCE_AB.on = false; // (the ladder's operational reserve has its own tests below)
    SECTOR_AB.pincer = false;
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
    // … one short bay for each fire team along the squad's frontage, not one long trench.
    const u0 = dug[Math.floor(dug.length / 2)];
    expect(u0.frontageM).toBe(FRONTAGE.frontageM);
    for (const p of teamPoints(u0)) expect(bays.some((w) => w.progress >= 1 && dist(w.pos, p) < FRONTAGE.teamBayM)).toBe(true);
    // … for nothing: the same five minutes without the dig-in leave the same production in stock, and no trench.
    const plain = hold(false);
    expect(plain.world.forts.filter((w) => w.kind === 'trench').length).toBe(0);
    expect(f.p).toBeCloseTo(plain.f.p, 6);
    console.log(`spread: gaps ${gaps.map((g) => g.toFixed(0)).join(' ')} m; dug in ${dug.length}/${line.length} squads; ${bays.filter((w) => w.progress >= 1).length}/${bays.length} bays finished`);
  });
});

describe('the line at contact, and the fall-back line (sectorContact.ts)', () => {
  const tanks = (world: World, owner: number, c: V2, n: number): Unit[] => {
    const out: Unit[] = [];
    for (let i = 0; i < n; i++) out.push(world.spawnUnit(owner, 'medium_tank', { x: c.x, z: c.z + (i - (n - 1) / 2) * 20 }, world.factions[owner].fronts[0].id));
    world.spatial.rebuild(world.aliveUnits);
    return out;
  };
  const again = (world: World, f: Faction, s = SECTORS.contactEveryS + 1): readonly Sector[] => {
    world.tick += s * world.tickHz;
    thinkSectors(world, f);
    return sectorsOf(f);
  };

  it('follows our free troops forward in bounds, never nearer the known enemy than the stand-off', () => {
    const { world, f } = field();
    // (free troops ahead of a holding line: with the reserve taking the rest they would be called back behind it — hqOps.ts; this is the rule for troops that are free)
    HQ_OPS.restToReserve = false;
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const list = look(world, f);
    const s = list.reduce((best, x) => (Math.abs(x.mid.z - 800) < Math.abs(best.mid.z - 800) ? x : best));
    expect(list.every((x) => x.shiftM === 0)).toBe(true);
    // Two tanks of ours 300 m ahead of one sector, nobody of the enemy known: the line follows them, but a sector
    // does not stand more than bendM ahead of its neighbours (nobody of ours is ahead of those).
    const ahead = tanks(world, 0, { x: s.mid.x + 300, z: s.mid.z }, 2);
    again(world, f);
    expect(s.shiftM).toBeCloseTo(SECTORS.bendM, 0);
    expect(list.filter((x) => x !== s).every((x) => x.shiftM <= 0)).toBe(true);
    // Tanks ahead of every sector: the whole line follows, followM behind them.
    for (const x of list) if (x !== s) ahead.push(...tanks(world, 0, { x: x.mid.x + 300, z: x.mid.z }, 2));
    again(world, f, SECTORS.fwdEveryS + 1);
    for (const x of list) if (x !== s) expect(Math.abs(x.shiftM - (300 - SECTORS.followM))).toBeLessThan(15);
    // It does not creep: the first sector is now less than fwdStepM short of its place and stays.
    expect(s.shiftM).toBeCloseTo(SECTORS.bendM, 0);
    expect(Math.hypot(s.standMid.x - s.mid.x, s.standMid.z - s.mid.z)).toBeCloseTo(s.shiftM, 0);
    // The enemy known 100 m beyond the tanks: the line would stand standOffM short of him.
    for (const u of ahead) u.pos.x += 200;
    const foe = blob(world, 1, { x: s.mid.x + 600, z: s.mid.z }, 1);
    world.visibleTo[0]?.add(foe[0].id);
    again(world, f, SECTORS.fwdEveryS + 1);
    expect(s.shiftM).toBeLessThanOrEqual(600 - SECTORS.standOffM + 30);
    expect(s.shiftM).toBeGreaterThan(300);
    // Its squad's post went with the line.
    const u = squadsOn(world, f, s)[0];
    expect(s.posts[u.id].x).toBeGreaterThan(s.mid.x + 300);
  });

  it('an outmatched sector falls back one step in order, its neighbours bend, nobody leaves the line', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const list = look(world, f);
    const s = list.reduce((best, x) => (Math.abs(x.mid.z - 800) < Math.abs(best.mid.z - 800) ? x : best));
    const squad = squadsOn(world, f, s)[0];
    const before = { ...s.posts[squad.id] };
    squad.pos = { ...before };
    // Forty enemy squads known 150 m in front of its one squad.
    const foe = blob(world, 1, { x: s.mid.x + 150, z: s.mid.z }, 40);
    for (const e of foe) world.visibleTo[0]?.add(e.id);
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    expect(s.threat).toBe(2);
    expect(SECTORS.fallBackStepsM as readonly number[]).toContain(-s.shiftM);
    // It is still the same sector, with the same squad, whose post is on the new line.
    expect(squadsOn(world, f, s)).toContain(squad);
    expect(before.x - s.posts[squad.id].x).toBeGreaterThan(150);
    expect(s.state).not.toBe('unmanned');
    // No flank deeper than bendM between neighbours anywhere on the line.
    for (let i = 1; i < list.length; i++) expect(Math.abs(list[i].shiftM - list[i - 1].shiftM)).toBeLessThanOrEqual(SECTORS.bendM + 1e-6);
    expect(list.filter((x) => x !== s && x.shiftM < 0).length).toBeGreaterThanOrEqual(1);
    // Not again at once, and not forward again while it holds there.
    const m = s.shiftM;
    again(world, f);
    expect(s.shiftM).toBe(m);
  });
});

describe("a squad's defended frontage (squadFrontage.ts)", () => {
  it('on its post a rifle squad is deployed in fire teams over the frontage; a burst hits the teams that are in it', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 16);
    const s = look(world, f)[3];
    const u = squadsOn(world, f, s)[0];
    expect(u.frontageM).toBeUndefined();
    u.pos = { ...s.posts[u.id] };
    world.spatial.rebuild(world.aliveUnits);
    thinkSectors(world, f);
    expect([u.frontageM, u.frontDir]).toEqual([FRONTAGE.frontageM, s.facing]);
    const teams = teamPoints(u);
    expect(teams.length).toBe(FRONTAGE.teams);
    // Along the line (north-south here), the end teams a third of the frontage either side of the middle.
    expect(Math.abs(Math.abs(teams[0].z - teams[teams.length - 1].z) - (FRONTAGE.frontageM * (FRONTAGE.teams - 1)) / FRONTAGE.teams)).toBeLessThan(3);
    expect(Math.abs(teams[0].x - teams[teams.length - 1].x)).toBeLessThan(15);
    // The sector arithmetic derives from it.
    expect(SECTORS.lengthM).toBe(FRONTAGE.frontageM + 2 * FRONTAGE.coverGapM);
    expect(SECTORS.coverRadiusM).toBe(FRONTAGE.frontageM / 2 + FRONTAGE.coverGapM);
    // One burst of 25 m on the middle team: the deployed squad loses about a third of what a squad in a knot loses.
    const hit = (deployedOn: boolean): number => {
      u.hp = u.def.maxHp;
      if (!deployedOn) { u.frontageM = undefined; u.frontDir = undefined; }
      resolveBlast(world, { x: u.pos.x, y: u.y, z: u.pos.z }, 25, 300, 0, 1, 'mortar', 'he', null);
      return u.def.maxHp - u.hp;
    };
    const spread = hit(true);
    const knot = hit(false);
    expect(knot).toBeGreaterThan(0);
    expect(spread / knot).toBeGreaterThan(0.25);
    expect(spread / knot).toBeLessThan(0.45);
    // It closes up when it leaves the post.
    u.hp = u.def.maxHp;
    u.pos = { x: u.pos.x - 200, z: u.pos.z };
    world.spatial.rebuild(world.aliveUnits);
    thinkSectors(world, f);
    expect(u.frontageM).toBeUndefined();
  });
});

describe("the HQ's attacks are axis tasks (sectorAxis.ts)", () => {
  it('one axis from the attack force toward the nearest weakly held enemy place; screens and reserves stay; recalled on the defence', () => {
    DEFENCE_AB.on = false; // (the ladder's operational reserve has its own tests below)
    SECTOR_AB.pincer = false;
    HQ_OPS.concentrate = false; // (the old size, 1.5 x the enemy known on one sector; the concentration has its tests in pace60)
    const { world, f } = field();
    const mine = blob(world, 0, { x: 1550, z: 800 }, 24);
    const list = look(world, f);
    const free = attackForce(world, f).length;
    expect(free).toBe(mine.length - list.length);
    thinkAxes(world, f);
    const axes = f.command.tasks.list.filter((t) => t.kind === 'axis');
    expect(axes.length).toBe(1);
    const t = axes[0];
    expect([t.manual, t.state]).toEqual([false, 'forming']);
    expect(t.force!.length).toBe(Math.ceil(free * AXES.forceShare));
    // Its objective is one of the enemy's towns; its tail is behind our line.
    expect(places.some((p) => p.owner === 1 && dist(p.pos, t.pos!) < 60)).toBe(true);
    expect(t.axis![0].x).toBeLessThan(2000);
    const force = new Set(t.force);
    expect(mine.filter((u) => u.intent?.owner === 'sector').some((u) => force.has(u.id))).toBe(false);
    // P1: a mission's units carry an intent, not a manual order: they stay under the one reflex ladder.
    expect(mine.filter((u) => force.has(u.id)).every((u) => u.manual === null && u.intent?.owner === 'axis' && u.intent.missionId === t.id && u.intent.stance === 'march')).toBe(true);
    // The budget does not take them back, and no second axis is opened below secondAtUnits.
    world.tick += (AXES.everyS + 1) * world.tickHz;
    look(world, f);
    thinkAxes(world, f);
    expect(f.command.tasks.list.filter((x) => x.kind === 'axis').length).toBe(1);
    expect(mine.filter((u) => force.has(u.id)).every((u) => onScreen(u) && u.intent?.owner === 'axis')).toBe(true);
    // The HQ goes over to the defence: the axis is recalled, its units are their fronts' again.
    // (defend: under contract a side that is not clearly the weaker keeps ONE local counter-attack, HQ_OPS.contractCounter)
    f.directive = { ...f.directive, kind: 'defend' };
    thinkAxes(world, f);
    expect(f.command.tasks.list.some((x) => x.kind === 'axis')).toBe(false);
    expect(mine.every((u) => u.manual === null && u.intent?.owner !== 'axis')).toBe(true);
    // Switch off: none.
    f.directive = { ...f.directive, kind: 'advance' };
    SECTOR_AB.axes = false;
    world.tick += (AXES.everyS + 1) * world.tickHz;
    thinkAxes(world, f);
    expect(f.command.tasks.list.some((x) => x.kind === 'axis')).toBe(false);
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
