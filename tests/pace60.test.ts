import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE, DEFENCE_AB, frontsHoldLevel, pressLevel, threatsOf, type ThreatRecord } from '../src/sim/defenceTable';
import { openAxisTask, stepAxisTasks } from '../src/sim/drawnAxis';
import { hqParty, PARTY_FORM, partyBlock } from '../src/sim/frontslots';
import { bold, BOLD, HQ_OPS } from '../src/sim/hqOps';
import { thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
import { sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { gunFree, gunHadHolder, gunTaken, SUPPORT } from '../src/sim/supportPosts';
import { taskOver } from '../src/sim/tasks';
import type { Match } from '../src/sim/sim';
import type { Faction, Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0, the pace round: the committed reserve's stay rule (hqOps.reserveKeepsPosts), the AT guns that follow a main
 * effort (sectorAxis.axisGuns), and what boldness does to an arm's block and to its start (hqOps.BOLD cols, formShare).
 */
const data = loadGameData();
/** (the table is read-only to the compiler; the lab's --set writes it the same way) */
const TUNE = DEFENCE as { frontsHoldByPress: boolean; pressPocketMaxShare: number; pressInShare: number; pressArmyShare: number };
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_pace', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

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
const count = (k: string): number => SECTOR_COUNT[k] ?? 0;

afterEach(() => {
  SECTOR_AB.on = true; SECTOR_AB.axes = true; SECTOR_AB.ops = true; DEFENCE_AB.on = true; HQ_OPS.reserveKeepsPosts = true; SUPPORT.on = true; SUPPORT.axisGuns = 2; SUPPORT.oneHolder = true; TUNE.frontsHoldByPress = true; TUNE.pressPocketMaxShare = 0.4; TUNE.pressInShare = 0.08; TUNE.pressArmyShare = 0.1; BOLD.on = true; PARTY_FORM.block = true;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('the committed reserve stays (hqOps.reserveKeepsPosts)', () => {
  /** A reserve committed behind the northern lane. */
  function committed(): { world: World; f: Faction; r: NonNullable<Faction['command']['defence']>['reserves'][number]; units: Unit[] } {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 26);
    blob(world, 0, { x: 1450, z: 800 }, 6, 'medium_tank');
    const list = look(world, f);
    const r = f.command.defence!.reserves.filter((x) => x.units.length > 0)[0];
    const s = nearest(list, 300);
    show(world, blob(world, 1, { x: s.mid.x + 300, z: s.mid.z }, 45));
    again(world, f);
    again(world, f, DEFENCE.sustainS + 2);
    again(world, f);
    expect(threatsOf(f)[0].level).toBeGreaterThanOrEqual(DEFENCE.commitLevel);
    expect(r.state).toBe('committed');
    // (where the threat's place is now: sent far off, it comes back to it at once)
    r.anchor = { x: r.anchor!.x, z: r.anchor!.z + 1000 };
    again(world, f);
    return { world, f, r, units: r.units.map((id) => world.units.get(id)!) };
  }

  it('a place within reserveStayM does not move it; one beyond does after reserveMoveS, one twice as far at once', () => {
    const { world, f, r } = committed();
    const home = { ...r.anchor! };
    const posts = JSON.stringify(r.posts);
    // as if it stood 150 m from where the threat's place now is: it stays there
    const off = (m: number): V2 => ({ x: home.x, z: home.z + m });
    r.anchor = off(150);
    again(world, f);
    expect(dist(r.anchor!, off(150))).toBeLessThan(1);
    expect(JSON.stringify(r.posts)).toBe(posts);
    // 300 m off, moved a moment ago: it waits out reserveMoveS, then goes
    r.anchor = off(300);
    r.movedAt = world.time;
    again(world, f);
    expect(dist(r.anchor!, off(300))).toBeLessThan(1);
    again(world, f, HQ_OPS.reserveMoveS + 1);
    expect(dist(r.anchor!, home)).toBeLessThan(HQ_OPS.reserveStayM);
    expect(count('opReserveMoved:committed')).toBeGreaterThanOrEqual(1);
    // more than twice reserveStayM off: at once, whatever the clock
    r.anchor = off(HQ_OPS.reserveStayM * 2 + 60);
    r.movedAt = world.time;
    again(world, f);
    expect(dist(r.anchor!, home)).toBeLessThan(HQ_OPS.reserveStayM);
  });

  it('a unit that leaves the roll does not send the others to new posts; with the switch off the old rule moves it for 150 m', () => {
    const { world, f, r, units } = committed();
    const before = { ...r.posts };
    const gone = units[units.length - 1];
    gone.hp = 0;
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    const stayed = units.filter((u) => u !== gone && r.units.includes(u.id));
    expect(stayed.length).toBeGreaterThan(0);
    for (const u of stayed) expect(dist(r.posts[u.id], before[u.id])).toBeLessThan(1);
    // off: the place is kept only within DEFENCE.opKeepM
    HQ_OPS.reserveKeepsPosts = false;
    const home = { ...r.anchor! };
    r.anchor = { x: home.x, z: home.z + 150 };
    again(world, f);
    expect(dist(r.anchor!, home)).toBeLessThan(DEFENCE.opKeepM);
  });
});

describe('AT guns follow a main effort (sectorAxis.axisGuns)', () => {
  it('free guns near the tail join, follow behind the head as it moves, are set when the party holds, and are given back when the arm ends', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false; // (no reserve: the guns are free)
    SECTOR_AB.ops = false; // (the HQ opens nothing of its own)
    const us = blob(world, 0, { x: 1500, z: 800 }, 10);
    const guns = blob(world, 0, { x: 1420, z: 800 }, 3, 'at_gun');
    thinkSectors(world, f);
    f.autoCommand = true;
    f.directive = { ...f.directive, kind: 'advance' };
    const r = openAxisTask(world, f, { points: [{ x: 1500, z: 800 }, { x: 2900, z: 800 }], unitIds: us.map((u) => u.id), manual: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.task;
    for (const g of guns) if (g.intent) g.intent = undefined;
    thinkAxes(world, f);
    expect(count('axisGunJoined')).toBe(0); // (not while it forms)
    t.state = 'active';
    stepAxisTasks(world, f);
    expect(taskOver(t)).toBe(false);
    thinkAxes(world, f);
    const mine = guns.filter((g) => g.intent?.owner === 'axis' && g.intent.missionId === t.id);
    expect(mine.length).toBe(SUPPORT.axisGuns);
    expect(count('axisGunJoined')).toBe(SUPPORT.axisGuns);
    // (they are not of the party's force)
    expect(mine.some((g) => t.force!.includes(g.id))).toBe(false);
    // the body moves 700 m on: their goal follows, axisBehindM behind its head
    for (const u of us) u.pos = { x: u.pos.x + 700, z: u.pos.z };
    world.spatial.rebuild(world.aliveUnits);
    t.party!.front = { x: 2260, z: 800 };
    t.party!.mode = 'advance';
    thinkAxes(world, f);
    expect(taskOver(t)).toBe(false);
    for (const g of mine) {
      expect(g.intent!.stance).toBe('march');
      expect(g.intent!.goal.x).toBeGreaterThan(1800);
      expect(g.intent!.goal.x).toBeLessThan(2260 - SUPPORT.axisBehindM + 80);
    }
    // the party holds: the guns are set
    t.party!.mode = 'hold';
    thinkAxes(world, f);
    expect(taskOver(t)).toBe(false);
    expect(count('axisGunSet')).toBeGreaterThanOrEqual(1);
    for (const g of mine) expect(g.intent!.stance).toBe('hold');
    // the arm ends: the guns are the axis's no longer, and (SUPPORT.oneHolder) no other axis takes them far off
    t.state = 'failed';
    thinkAxes(world, f);
    for (const g of mine) expect(g.intent?.owner === 'axis' && g.intent.missionId === t.id).toBe(false);
  });

  it('one holder at a time: with holderTenure a gun a sector took is not an axis\'s for tenureS; a gun that had a holder is known as such', () => {
    const { world, f } = field();
    const [g] = blob(world, 0, { x: 1420, z: 800 }, 1, 'at_gun');
    expect(gunFree(world, g, 'axis')).toBe(true);
    expect(gunHadHolder(g)).toBe(false);
    gunTaken(world, g, 'sector');
    expect(gunFree(world, g, 'axis')).toBe(true); // (the tenure half is off: the command priority mechanism's)
    SUPPORT.holderTenure = true;
    expect(gunFree(world, g, 'axis')).toBe(false);
    expect(gunFree(world, g, 'sector')).toBe(true);
    expect(gunHadHolder(g)).toBe(true);
    world.tick += (SUPPORT.tenureS + 1) * world.tickHz;
    expect(gunFree(world, g, 'axis')).toBe(true);
    gunTaken(world, g, 'axis');
    SUPPORT.oneHolder = false;
    expect(gunFree(world, g, 'sector')).toBe(true);
    void f;
  });
});

describe('concentration (hqOps.concentrate)', () => {
  const plan = (on: boolean, foes: number): { mains: number; ops: number; n: number } => {
    HQ_OPS.concentrate = on;
    const { world, f } = field();
    f.popPresent = 100;
    world.factions[1].popPresent = 100; // (parity in total: boldness 0)
    for (const z of [240, 520, 800, 1080, 1360]) blob(world, 0, { x: 1550, z }, 20);
    look(world, f);
    show(world, blob(world, 1, { x: 2250, z: 800 }, foes));
    again(world, f);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    const mains = f.command.tasks.list.filter((t) => t.kind === 'axis' && !t.holding && !taskOver(t));
    return { mains: mains.length, ops: f.command.sectors!.ops.filter((o) => o.kind !== 'single' && o.state !== 'failed' && o.state !== 'done').length, n: Math.max(0, ...mains.map((t) => t.assigned)) };
  };

  it('at parity in total the HQ makes ONE main effort sized to concRatio x what the defender can bring to the stretch, and no pincer', () => {
    const c = plan(true, 8);
    expect(c.ops).toBe(0);
    expect(c.mains).toBe(1);
    // 8 squads known within concRadiusM of the entry: about 2.2 x 8 squads
    // (the entry is the stretch where he can bring least: fewer than the 8 squads stand within concRadiusM of it)
    expect(c.n).toBeGreaterThanOrEqual(5);
    expect(c.n).toBeLessThanOrEqual(22);
    expect(count('concentrated:2.2')).toBe(1);
    expect(Object.keys(SECTOR_COUNT).some((k) => k.startsWith('concentrated:'))).toBe(true);
  });
  it('with the switch off nothing is concentrated', () => {
    plan(false, 8);
    expect(Object.keys(SECTOR_COUNT).some((k) => k.startsWith('conc'))).toBe(false);
  });
});

describe('what stops the HQ\'s own attacks (defenceTable.pressLevel)', () => {
  const threat = (o: Partial<ThreatRecord>): ThreatRecord => ({ id: 1, sectors: [], centre: 0, place: null, pos: { x: 0, z: 0 }, strength: 3000, units: 30, own: 3000, ownAll: 3000, dir: 0, closing: 0, confidence: 1,
    since: 0, confirmedAt: 1, seenAt: 1, level: 2, levelAt: 0, contact: true, pocket: [], shoulders: [-1, -1], depthM: 0, inPocket: 0, lead: 0, leadAt: 0, leadPos: null, feedM: Infinity, ...o } as ThreatRecord);
  const side = (t: ThreatRecord, sectors = 20, army = 20000): Parameters<typeof pressLevel>[0] => ({ command: { defence: { threats: [t], army } as never, sectors: { list: Array.from({ length: sectors }, (_, id) => ({ id, standMid: { x: 0, z: 0 } })) } } });

  it('a line that stands opposite does not press; a dent with a real force in it does; one that outweighs us does', () => {
    expect(pressLevel(side(threat({})))).toBe(0);
    expect(pressLevel(side(threat({ pocket: [3, 4, 5], depthM: 250, inPocket: 600 })))).toBe(2);
    expect(pressLevel(side(threat({ strength: 4000 })))).toBe(2);
  });
  it('a "pocket" that is most of the line is no dent, nor is one with next to nothing in it, nor a threat that is a sliver of the army', () => {
    const wide = threat({ pocket: Array.from({ length: 12 }, (_, i) => i), depthM: 300, inPocket: 2000 });
    expect(pressLevel(side(wide))).toBe(0);
    const empty = threat({ pocket: [3, 4], depthM: 250, inPocket: 100 });
    expect(pressLevel(side(empty))).toBe(0);
    const sliver = threat({ strength: 850, own: 240, ownAll: 240, pocket: [3, 4], depthM: 250, inPocket: 850 });
    expect(pressLevel(side(sliver))).toBe(0);
    // (the fronts' planner reads the same level; with the switch off the highest level of any threat, as before)
    expect(frontsHoldLevel(side(wide))).toBe(0);
    TUNE.frontsHoldByPress = false;
    expect(frontsHoldLevel(side(wide))).toBe(2);
    TUNE.pressPocketMaxShare = 0;
    TUNE.pressInShare = 0;
    TUNE.pressArmyShare = 0;
    expect(pressLevel(side(wide))).toBe(2);
    expect(pressLevel(side(empty))).toBe(2);
    expect(pressLevel(side(sliver))).toBe(2);
  });
});

describe('boldness and the arm (hqOps.BOLD cols, formShare)', () => {
  const fakeFront = (): Front => ({ id: 1 } as unknown as Front);
  it('the block of a bold arm is wider: 12 columns at parity, more with boldness, never wider than the arm needs', () => {
    const { world } = field();
    const us = blob(world, 0, { x: 1500, z: 800 }, 100);
    const width = (s: Front): number => {
      const slots = Object.values(partyBlock(s, us, { x: 1800, z: 800 }, 0));
      return Math.max(...slots.map((p) => p.z)) - Math.min(...slots.map((p) => p.z));
    };
    const plain = fakeFront();
    hqParty(plain, true, 0, 0);
    expect(Math.round(width(plain) / PARTY_FORM.colM) + 1).toBe(PARTY_FORM.cols);
    const boldOne = fakeFront();
    hqParty(boldOne, true, 0, Math.round(bold('cols', 1)));
    expect(Math.round(width(boldOne) / PARTY_FORM.colM) + 1).toBe(Math.min(BOLD.cols[1], Math.ceil(Math.sqrt(100 * 4))));
    // a small arm is not spread thin by it
    const few = fakeFront();
    hqParty(few, true, 0, 24);
    const small = Object.values(partyBlock(few, us.slice(0, 16), { x: 1800, z: 800 }, 0));
    expect(Math.round((Math.max(...small.map((p) => p.z)) - Math.min(...small.map((p) => p.z))) / PARTY_FORM.colM) + 1).toBe(8);
  });

  it('a bold arm starts when a smaller share of it is gathered: the rest follows', () => {
    const run = (b: number): string => {
      const { world, f } = field();
      const near = blob(world, 0, { x: 1500, z: 800 }, 8);
      const far = blob(world, 0, { x: 700, z: 800 }, 12);
      const r = openAxisTask(world, f, { points: [{ x: 1500, z: 800 }, { x: 2900, z: 800 }], unitIds: [...near, ...far].map((u) => u.id), manual: false });
      if (!r.ok) return 'refused';
      if (b > 0) r.task.bold = b;
      stepAxisTasks(world, f);
      return r.task.state;
    };
    // 8 of 20 at the tail: 40 %, short of the 60 % of the table, enough at full boldness (30 %)
    expect(run(0)).toBe('forming');
    expect(run(1)).toBe('active');
  });
});
