import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE, DEFENCE_AB, pressLevel, threatsOf } from '../src/sim/defenceTable';
import { openAxisTask } from '../src/sim/drawnAxis';
import { HQ_OPS, holdingUnits, massFor, opsAllowed } from '../src/sim/hqOps';
import { POCKET_CMD, breakoutDue } from '../src/sim/pocketCommand';
import { AXES, thinkAxes } from '../src/sim/sectorAxis';
import { onScreen, reserveLent, SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
import { attackForce, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { heldFor, setHold, setTask, unblock } from '../src/sim/tasks';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { OWN_COUNT } from '../src/sim/unitIntent';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 P1, third file: the HQ's operations budget (hqOps.ts: more than one operation, superiority by massing, holding
 * attacks, probes, the reserve that takes the rest, support weapons), the reasons a party holds (tasks.setHold, the
 * stage D review's B1), and the rule of the relief. The map of ops60.test.ts.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_ops_c', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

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
const axes = (f: Faction) => f.command.tasks.list.filter((t) => t.kind === 'axis' && t.state !== 'failed' && t.state !== 'done');
const see = (world: World, us: readonly Unit[]): void => { for (const u of us) world.visibleTo[0]?.add(u.id); };

afterEach(() => {
  SECTOR_AB.ops = true; SECTOR_AB.pincer = true; SECTOR_AB.on = true; DEFENCE_AB.on = true; HQ_OPS.restToReserve = true; HQ_OPS.keepFacing = true; HQ_OPS.contractCounter = false;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('the operations budget (hqOps.ts)', () => {
  it('the table: operations by force, superiority by massing, the size of a holding attack', () => {
    expect([0, 13, 14, 26, 44, 200].map(opsAllowed)).toEqual([1, 1, 2, 3, 4, 4]);
    // Enemy worth 1000, units worth 100: 15 for massRatio 1.5; capped at 12 it is still above massMinRatio; capped at 8 there is no main effort.
    expect(massFor(1000, 100, 30, 6)).toEqual({ units: 15, ratio: 1.5 });
    expect(massFor(1000, 100, 12, 6)!.units).toBe(12);
    expect(massFor(1000, 100, 8, 6)).toBeNull();
    // Nothing known opposite: the least it may be.
    expect(massFor(0, 100, 30, 6)!.units).toBe(6);
    expect([10, 40, 100].map(holdingUnits)).toEqual([HQ_OPS.holdingMin, 5, HQ_OPS.holdingMax]);
  });

  it('a main effort, then a holding attack beside it: a standing party that fixes (holds: fixing) and ends on time; every unit through the door', () => {
    const { world, f } = field();
    SECTOR_AB.pincer = false;
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1550, z: 800 }, 50);
    look(world, f);
    // Known enemy opposite every sector, weak enough to mass against.
    for (const z of ZS) see(world, blob(world, 1, { x: 2250, z }, 2));
    again(world, f);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    const main = axes(f).filter((t) => !t.holding);
    expect(main.length).toBe(1);
    expect(main[0].sectorId).toBeDefined();
    expect(f.command.sectors!.mainSector).toBe(main[0].sectorId);
    // The next looks open what the budget still allows: a second main effort if there is force for it, then the holding attack, away from the tails.
    for (let i = 0; i < 3 && !axes(f).some((t) => t.holding); i++) { f.command.sectors!.axisNextAt = 0; thinkAxes(world, f); }
    const hold = axes(f).filter((t) => t.holding === 'hold');
    expect(hold.length).toBe(1);
    expect(hold[0]).toMatchObject({ defensive: true, pin: true, manual: false });
    expect(heldFor(hold[0], 'fixing')).toBe(true);
    expect(hold[0].assigned).toBeGreaterThanOrEqual(HQ_OPS.holdingMin);
    expect(hold[0].assigned).toBeLessThanOrEqual(HQ_OPS.holdingMax);
    for (const m of axes(f).filter((t) => !t.holding)) {
      expect(dist(hold[0].axis![0], m.axis![0])).toBeGreaterThanOrEqual(HQ_OPS.holdingApartM - 80);
      expect(m.force!.some((id) => hold[0].force!.includes(id))).toBe(false);
    }
    expect(OWN_COUNT.takenWithoutTransfer).toBe(0);
    // Its time is up: it ends, its units are their front's again.
    world.tick += (HQ_OPS.holdingS + 5) * world.tickHz;
    thinkAxes(world, f);
    expect(axes(f).some((t) => t.id === hold[0].id)).toBe(false);
    expect(SECTOR_COUNT.holdingEnded).toBe(1);
  });

  it('what faces a mass stays: no new operation while a mass outweighs what stands round its sectors, and a main effort assembling elsewhere is called off; one assembling there stays', () => {
    const { world, f } = field();
    SECTOR_AB.pincer = false;
    blob(world, 0, { x: 1550, z: 800 }, 50);
    const list = look(world, f);
    for (const z of ZS) see(world, blob(world, 1, { x: 2250, z }, 2));
    again(world, f);
    const threat = (sectors: number[], strength: number, own: number): void => {
      f.command.defence = { ...(f.command.defence ?? {}), reserves: f.command.defence?.reserves ?? [], noBlow: f.command.defence?.noBlow ?? [], threats: [{
        id: 9, sectors, centre: sectors[0], place: null, pos: { x: 2300, z: 800 }, strength, units: HQ_OPS.headOnUnits + 2, own, ownAll: strength * 3, dir: 0, closing: 0, confidence: 1, since: 0,
        confirmedAt: 1, seenAt: 0, level: 1, levelAt: 0, contact: false, pocket: [], shoulders: [-1, -1], depthM: 0, inPocket: 0, lead: 0, leadAt: 0, leadPos: null, feedM: 1e9,
      }] } as unknown as Faction['command']['defence'];
    };
    // a mass that what we have there does not hold: nothing is opened
    threat([list[0].id], 3000, 1000);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(axes(f).length).toBe(0);
    expect(SECTOR_COUNT['axisIdle:massed']).toBeGreaterThanOrEqual(1);
    // one that we outweigh there is no reason
    threat([list[0].id], 1000, 1000);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    const main = axes(f).filter((t) => !t.holding);
    expect(main.length).toBe(1);
    expect(main[0].state).toBe('forming');
    // the mass grows on ANOTHER sector: the main effort still assembling is called off
    const other = list.find((x) => x.id !== main[0].sectorId)!.id;
    threat([other], 3000, 1000);
    thinkAxes(world, f);
    expect(axes(f).filter((t) => !t.holding).length).toBe(0);
    expect(SECTOR_COUNT['mainRecalled:massed']).toBe(1);
    // switched off: the HQ attacks whatever stands elsewhere (the ladder's own levels still apply)
    HQ_OPS.keepFacing = false;
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(axes(f).filter((t) => !t.holding).length).toBe(1);
  });

  it('the trailer of a duel (directive contract) that is not clearly the weaker keeps ONE local counter-attack; the clearly weaker one, or the switch off, none', () => {
    const run = (ours: number, theirs: number, on: boolean): { n: number; holding: number; reach: number } => {
      const { world, f } = field();
      SECTOR_AB.pincer = false;
      DEFENCE_AB.on = false;
      HQ_OPS.contractCounter = on;
      blob(world, 0, { x: 1550, z: 800 }, 50);
      look(world, f);
      for (const z of ZS) see(world, blob(world, 1, { x: 2250, z }, 2));
      again(world, f);
      f.directive = { ...f.directive, kind: 'contract' };
      f.popPresent = ours;
      world.factions[1].popPresent = theirs;
      for (let i = 0; i < 4; i++) { f.command.sectors!.axisNextAt = 0; thinkAxes(world, f); }
      const live = axes(f);
      const main = live.find((t) => !t.holding);
      return { n: live.filter((t) => !t.holding).length, holding: live.filter((t) => t.holding).length, reach: main ? dist(main.axis![0], main.pos!) : 0 };
    };
    const a = run(100, 110, true);
    expect(a.n).toBe(1);
    expect(a.holding).toBe(0);
    expect(a.reach).toBeLessThanOrEqual(HQ_OPS.contractReachM + AXES.tailBackM + 50);
    expect(SECTOR_COUNT['localCounterOpened']).toBe(1);
    expect(run(100, 130, true).n).toBe(0);
    expect(run(100, 110, false).n).toBe(0);
  });

  it('no sector offers superiority: no main effort; a probe goes at the sector with the least known enemy, and what it sees is that sector\'s strength', () => {
    const { world, f } = field();
    SECTOR_AB.pincer = false;
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1550, z: 800 }, 24);
    look(world, f);
    // A mass at every enemy town, the one in the south the smallest.
    ZS.forEach((z, i) => see(world, blob(world, 1, { x: 2300, z }, i === 3 ? 26 : 34)));
    again(world, f);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(SECTOR_COUNT['axisRefused:noSuperiority']).toBeGreaterThan(0);
    const probes = axes(f).filter((t) => t.holding === 'probe');
    expect(axes(f).filter((t) => !t.holding).length).toBe(0);
    if (probes.length > 0) {
      expect(probes[0].assigned).toBeLessThanOrEqual(HQ_OPS.probeUnits);
      const least = [...sectorsOf(f)].filter((s) => s.state !== 'unmanned' && s.frontId !== null).sort((p, q) => p.enemy - q.enemy || p.id - q.id)[0];
      expect(probes[0].sectorId).toBe(least.id);
      probes[0].state = 'active';
      f.command.sectors!.axisNextAt = 0;
      thinkAxes(world, f);
      expect(f.command.sectors!.probes![least.id].enemy).toBe(least.enemy);
    } else expect(SECTOR_COUNT['probeRefused:noForce'] ?? SECTOR_COUNT['probeRefused:noWay'] ?? 0).toBeGreaterThan(0);
    // Switch off: the old rule opens its one axis from what stands near (no superiority asked).
    for (const t of axes(f)) t.state = 'failed';
    SECTOR_AB.ops = false;
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(axes(f).filter((t) => !t.holding).length).toBeLessThanOrEqual(1);
  });

  it('the reserve takes the rest while the HQ runs an operation; the rest is lent (attack force), carries no board task, and a support weapon is its sector\'s', () => {
    const { world, f } = field();
    SECTOR_AB.pincer = false;
    blob(world, 0, { x: 1550, z: 800 }, 40);
    const mgs = blob(world, 0, { x: 1500, z: 700 }, 4, 'mg');
    look(world, f);
    for (const z of ZS) see(world, blob(world, 1, { x: 2250, z }, 2));
    again(world, f);
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(axes(f).length).toBeGreaterThan(0);
    again(world, f);
    again(world, f);
    const mine = world.unitsOf(0).filter((u) => u.hp > 0 && u.def.id === 'infantry');
    // Nobody armed is without a mission: sector, reserve or operation.
    expect(mine.filter((u) => !u.intent).length).toBe(0);
    const res = mine.filter((u) => u.intent?.owner === 'reserve');
    expect(res.length).toBeGreaterThan(DEFENCE.opMin);
    const force = new Set(attackForce(world, f).map((u) => u.id));
    const lent = res.filter((u) => reserveLent.has(u));
    expect(lent.length).toBeGreaterThan(0);
    expect(lent.every((u) => force.has(u.id))).toBe(true);
    // (the rest beyond the core is on no task of the board)
    expect(res.filter((u) => u.taskId === undefined).length).toBeGreaterThan(0);
    // Support: each MG has its sector's intent near that sector's stand line, is not a screen, and stays in the attack force.
    const sup = f.command.sectors!.support ?? {};
    for (const u of mgs) {
      expect(u.intent?.owner).toBe('sector');
      const s = sectorsOf(f).find((x) => x.id === sup[u.id])!;
      expect(u.intent!.missionId).toBe(s.taskId);
      expect(dist(u.intent!.goal, s.standMid)).toBeLessThan(SECTORS.supportGapM * 2 + SECTORS.supportBackM + 60);
      expect(onScreen(u)).toBe(false);
      expect(u.taskId).toBeUndefined();
    }
    expect(OWN_COUNT.takenWithoutTransfer).toBe(0);
    // Switch off: the reserve is its old share and the MGs are free again.
    SECTOR_AB.ops = false;
    again(world, f);
    again(world, f);
    expect(mgs.every((u) => !u.intent)).toBe(true);
    expect(mine.filter((u) => u.intent?.owner === 'reserve').length).toBeLessThanOrEqual(DEFENCE.opMax + DEFENCE.opSlack);
  });
});

describe('why a party holds (tasks.setHold): one writer, several reasons', () => {
  it('defensive is true while any reason stands; the player\'s arrow under culmination holds and is not unblocked by its march', () => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1550, z: 800 }, 8);
    const r = openAxisTask(world, f, { points: [{ x: 1600, z: 800 }, { x: 2100, z: 800 }], unitIds: us.map((u) => u.id), manual: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.task;
    expect(t.defensive ?? false).toBe(false);
    expect(setHold(t, 'supply', true)).toBe(true);
    expect(setHold(t, 'supply', true)).toBe(false);
    setTask(t, 'blocked', 'culminated');
    setHold(t, 'ring', true);
    setHold(t, 'ring', false);
    expect([t.defensive, t.holds]).toEqual([true, ['supply']]);
    expect(unblock(t, 'march')).toBe(false);
    expect(t.state).toBe('blocked');
    setHold(t, 'supply', false);
    expect(t.defensive).toBe(false);
    expect(unblock(t, 'supply')).toBe(true);
  });

  it('a one-sector dent does not call the HQ\'s operations off; a pocket two sectors wide or pressPocketDepthM deep does', () => {
    const f = { command: { defence: { threats: [{ confirmedAt: 1, level: 2, pocket: [1], depthM: 150, strength: 100, ownAll: 1000, inPocket: 100 }] } } } as unknown as Parameters<typeof pressLevel>[0];
    expect(pressLevel(f)).toBe(0);
    threatsOf(f)[0].depthM = DEFENCE.pressPocketDepthM;
    expect(pressLevel(f)).toBe(2);
    Object.assign(threatsOf(f)[0], { depthM: 100, pocket: [1, 2] });
    expect(pressLevel(f)).toBe(2);
    // (the whole-war round: not when next to nothing stands in it)
    threatsOf(f)[0].inPocket = 1000 * DEFENCE.pressInShare - 1;
    expect(pressLevel(f)).toBe(0);
  });
});

describe('the relief of a pocket', () => {
  it('the pocket breaks out at once when the relief has reached its wall (joined), whatever it waited', () => {
    const p = { reliefFrom: { x: 0, z: 0 }, stockSp: 100 };
    expect(breakoutDue(10, { ringSince: 5 }, p, true)).toBe(false);
    expect(breakoutDue(10, { ringSince: 5 }, p, true, true)).toBe(true);
    expect(breakoutDue(10, { ringSince: 5 }, { ...p, reliefFrom: null }, true, true)).toBe(false);
    expect(POCKET_CMD.sealedAfterS).toBeGreaterThanOrEqual(10);
    expect(AXES.minUnits).toBeGreaterThan(HQ_OPS.holdingMin);
  });
});
