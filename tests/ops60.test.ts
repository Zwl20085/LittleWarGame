import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { applyUnitOrder } from '../src/sim/commands/units';
import { DEFENCE_AB } from '../src/sim/defenceTable';
import { counterNeck } from '../src/sim/defence';
import { isParty, partyOf, unitFront } from '../src/sim/frontref';
import { NECK, depthAffordable, neckOf, shouldersWanted } from '../src/sim/neck';
import { frontMayAttack, openSingle, routeContract, thinkAxes, AXES } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
const countsOf = (): Record<string, number> => SECTOR_COUNT;
import { attackForce, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import { capacityOf, feedLossAt } from '../src/sim/supplyLines';
import { step, type Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { OWN_COUNT, OWNER_PRIORITY, auditOwned, byBounds, claim, hurries, playerTakes, standsFast, takeable, transfer, withdrawing } from '../src/sim/unitIntent';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 P1 (docs/AI_DESIGN.md): ownership through one door with a priority table, the readers of every intent field,
 * the party (one attack machine), the one chooser of objectives, the plan-time contract, the neck. The map of
 * defence60.test.ts: one straight north-south line between two columns of towns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_ops', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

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
const run = (match: Match, s: number): void => { for (let i = 0; i < s * match.world.tickHz; i++) step(match); };
const intent = (goal: V2, over: Partial<NonNullable<Unit['intent']>> = {}): Parameters<typeof transfer>[1] => ({ owner: 'sector', missionId: 1, goal, stance: 'hold', ...over });

afterEach(() => { SECTOR_AB.on = true; SECTOR_AB.axes = true; SECTOR_AB.pincer = true; SECTOR_AB.oneChooser = true; SECTOR_AB.shoulders = true; DEFENCE_AB.on = true; });

describe('ownership: one door, one priority table (unitIntent.ts)', () => {
  it('takeable / claim follow the table: a detachment takes a free unit, not a mission\'s; the home guard takes a sector\'s and the sector is told', () => {
    const { world, f } = field();
    const [a, b] = blob(world, 0, { x: 1500, z: 800 }, 2);
    expect(OWNER_PRIORITY.detach).toBeLessThan(OWNER_PRIORITY.sector);
    expect(OWNER_PRIORITY.home).toBeGreaterThan(OWNER_PRIORITY.counter);
    expect(takeable(a, 'detach')).toBe(true);
    transfer(a, intent({ x: 1600, z: 800 }), 'test');
    expect(takeable(a, 'detach')).toBe(false);
    const refused = OWN_COUNT.claimRefused;
    expect(claim(a, 'detach')).toBe(false);
    expect(OWN_COUNT.claimRefused).toBe(refused + 1);
    expect(a.intent?.owner).toBe('sector');
    expect(claim(a, 'home')).toBe(true);
    expect(a.intent).toBeUndefined();
    expect(claim(b, 'detach')).toBe(true);
    void f;
  });

  it('the player\'s direct order takes a mission\'s unit through the door: the sector is told at once (leaveSector), nothing is "taken without transfer"', () => {
    const { match, world, f } = field();
    (f as { isPlayer: boolean }).isPlayer = true;
    f.autoCommand = true;
    blob(world, 0, { x: 1550, z: 800 }, 12);
    look(world, f);
    const s = sectorsOf(f).find((x) => x.assigned > 0)!;
    const u = world.unitsOf(0).find((x) => x.taskId === s.taskId && x.intent?.owner === 'sector')!;
    const before = { taken: OWN_COUNT.takenWithoutTransfer, n: s.assigned };
    const r = applyUnitOrder(match, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: { x: 1300, z: 800 } }, 0);
    expect(r.ok).toBe(true);
    expect(u.manual).not.toBeNull();
    expect(u.intent).toBeUndefined();
    expect(u.taskId).toBeUndefined();
    expect(s.posts[u.id]).toBeUndefined();
    expect(OWN_COUNT.takenWithoutTransfer).toBe(before.taken);
    expect(Object.keys(countsOf()).some((k) => k.startsWith('taken:'))).toBe(true);
  });

  it('a write past the door is caught: auditOwned counts it and tells the mission', () => {
    const { world } = field();
    const [a] = blob(world, 0, { x: 1500, z: 800 }, 1);
    transfer(a, intent({ x: 1600, z: 800 }), 'test');
    const n = OWN_COUNT.takenWithoutTransfer;
    auditOwned(a);
    expect(OWN_COUNT.takenWithoutTransfer).toBe(n);
    a.opRole = 'raid'; // somebody wrote the role without asking
    auditOwned(a);
    expect(OWN_COUNT.takenWithoutTransfer).toBe(n + 1);
    expect(a.intent).toBeUndefined();
    a.opRole = 'line';
    expect(playerTakes(a)).toBeFalsy();
  });

  it('over three minutes of the real planner on both sides (sectors, reserves, axes, counter-strokes, fronts) no unit is taken without a transfer', () => {
    const { match, world } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    blob(world, 0, { x: 1500, z: 500 }, 4, 'medium_tank');
    blob(world, 1, { x: 2450, z: 800 }, 30);
    blob(world, 1, { x: 2500, z: 500 }, 4, 'medium_tank');
    const before = { ...OWN_COUNT };
    run(match, 180);
    expect(OWN_COUNT.transfers).toBeGreaterThan(before.transfers + 20);
    expect(OWN_COUNT.takenWithoutTransfer - before.takenWithoutTransfer).toBe(0);
    // Every unit with an intent is on exactly one mission's roll and has no direct order.
    for (const u of world.aliveUnits) if (u.intent) expect(u.manual).toBeNull();
  }, 60000);
});

describe('every intent field has a reader (unitIntent.ts)', () => {
  it('mayHalt never / bounds, a rearguard\'s holdUntil, tempo', () => {
    const { world } = field();
    const [a] = blob(world, 0, { x: 1500, z: 800 }, 1);
    const far = { x: 1900, z: 800 };
    transfer(a, intent(far, { stance: 'march', mayHalt: 'never' }), 'test');
    expect(withdrawing(a)).toBe(true); // it does not stop to fight on its way
    transfer(a, intent(far, { owner: 'axis', stance: 'advance', mayHalt: 'bounds' }), 'test');
    expect([withdrawing(a), byBounds(a)]).toEqual([false, true]);
    transfer(a, intent(far, { owner: 'axis', stance: 'advance', mayHalt: 'free' }), 'test');
    expect(byBounds(a)).toBe(false);
    transfer(a, intent({ ...a.pos }, { owner: 'axis', stance: 'advance', mayHalt: 'bounds' }), 'test');
    expect(byBounds(a)).toBe(false); // at its goal it halts
    transfer(a, null, 'test');
    transfer(a, intent({ ...a.pos }, { stance: 'delay', holdUntil: 50 }), 'test');
    expect([standsFast(a, 49), standsFast(a, 50)]).toEqual([true, false]);
    expect(hurries(a)).toBe(false);
    transfer(a, intent(far, { owner: 'reserve', stance: 'advance', tempo: 'fast' }), 'test'); // (a reserve takes a sector's unit: 50 > 40)
    expect(hurries(a)).toBe(true);
  });

  it('a stretch that falls back together goes by alternate squads: every second sector leaves its squad as rearguard for rearguardS, then it follows', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1900, z: 800 }, 14);
    const list = look(world, f);
    const idx = list.map((_s, i) => i).filter((i) => list[i].assigned > 0 && list[i + 1]?.assigned > 0);
    const i = idx.find((k) => k % 2 === 0)!;
    const pair = [list[i], list[i + 1]];
    const squad = (s: Sector): Unit => world.unitsOf(0).find((u) => u.taskId === s.taskId && s.posts[u.id] && u.def.kind === 'infantry')!;
    const us = pair.map(squad);
    // Both squads stand 150 m forward of their posts (their sectors have just fallen back together).
    us.forEach((u, k) => { u.pos.x = pair[k].posts[u.id].x + 150; u.pos.z = pair[k].posts[u.id].z; });
    world.tick += 5 * world.tickHz;
    for (const s of pair) s.fellAt = world.time;
    world.spatial.rebuild(world.aliveUnits);
    thinkSectors(world, f);
    expect(pair[0].rear?.id).toBe(us[0].id);
    expect(pair[1].rear?.id).toBe(-1);
    expect(us.map((u) => u.intent?.stance)).toEqual(['delay', 'withdraw']);
    const rg = us[0];
    expect(dist(rg.intent!.goal, rg.pos)).toBeLessThan(1);
    expect([standsFast(rg, world.time), withdrawing(rg), withdrawing(us[1])]).toEqual([true, false, true]);
    expect(rg.intent!.holdUntil).toBeCloseTo(world.time + SECTORS.rearguardS, 3);
    expect(countsOf().rearguard).toBeGreaterThan(0);
    // Its time is up: the sector sends it after the others.
    world.tick += (SECTORS.rearguardS + 1) * world.tickHz;
    const at = { ...rg.pos };
    thinkSectors(world, f);
    rg.pos.x = at.x; rg.pos.z = at.z;
    if (pair[0].posts[rg.id] && dist(rg.pos, pair[0].posts[rg.id]) > SECTORS.standM * 2) expect(rg.intent?.stance).toBe('withdraw');
    expect(standsFast(rg, world.time)).toBe(false);
  });
});

describe('the party: one attack machine (drawnAxis.ts, fronts.planParty)', () => {
  it('an arm\'s force is a party off the roll, planned by the front planner; its intents mirror the party\'s plan; its units keep their front', () => {
    const { match, world, f } = field();
    DEFENCE_AB.on = false;
    const mine = blob(world, 0, { x: 1550, z: 800 }, 30);
    blob(world, 1, { x: 2300, z: 600 }, 4);
    look(world, f);
    const force = attackForce(world, f).slice(0, 12);
    const tail = { x: 1800, z: 600 };
    const head = { x: 2300, z: 600 };
    const op = openSingle(world, f, tail, head, force)!;
    const t = f.command.tasks.list.find((x) => x.id === op.arms[0])!;
    const s = t.party!;
    expect(s).toBeTruthy();
    expect([isParty(s), f.fronts.includes(s), s.id]).toEqual([true, false, -t.id]);
    expect(t.press).toBe(true);
    const homes = force.map((u) => u.frontId);
    expect(force.every((u) => partyOf(u) === s && unitFront(f, u) === s && u.intent?.owner === 'axis' && u.intent.stance === 'march' && u.manual === null)).toBe(true);
    run(match, 75);
    expect(t.state === 'active' || t.state === 'blocked' || t.state === 'done').toBe(true);
    const live = force.filter((u) => u.hp > 0 && u.intent?.owner === 'axis');
    expect(live.length).toBeGreaterThan(6);
    // The party's plan is the front planner's: an attack order on the objective, a posture the operation set, a mode it chose.
    expect(s.order.kind).toBe('attack');
    expect(dist(s.targetPos, head)).toBeLessThan(1);
    expect(s.posture).toBe('assault');
    expect(['push', 'hold']).toContain(s.mode);
    for (const u of live) {
      expect(u.frontId).toBe(homes[force.indexOf(u)]);
      const slot = s.slots[u.id];
      if (slot) expect(dist(u.intent!.goal, slot)).toBeLessThan(1);
      expect(u.intent!.stance).toBe(s.mode === 'hold' ? 'hold' : 'assault');
    }
    // It went forward as a body.
    const mean = live.reduce((n, u) => n + u.pos.x, 0) / live.length;
    expect(mean).toBeGreaterThan(tail.x + 40);
    expect(mine.length).toBe(30);
  }, 60000);

  it('one chooser: while the HQ runs an operation its fronts may not attack; with the switch off, or holdAfterS after the last one, they may', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1550, z: 800 }, 30);
    look(world, f);
    const s = f.fronts[0];
    expect(frontMayAttack(world, f, s)).toBe(true);
    const op = openSingle(world, f, { x: 1800, z: 600 }, { x: 2300, z: 600 }, attackForce(world, f).slice(0, 10))!;
    expect(frontMayAttack(world, f, s)).toBe(false);
    SECTOR_AB.oneChooser = false;
    expect(frontMayAttack(world, f, s)).toBe(true);
    SECTOR_AB.oneChooser = true;
    // A front bound for the finish capital goes on (the siege stays with the front machinery).
    f.command.finishTarget = 1;
    f.command.finisher = true;
    expect(frontMayAttack(world, f, s)).toBe(true);
    f.command.finishTarget = -1;
    f.command.finisher = false;
    // The operation ends: the fronts hold for holdAfterS more, then they are free.
    for (const t of f.command.tasks.list) if (op.arms.includes(t.id)) t.state = 'failed';
    expect(frontMayAttack(world, f, s)).toBe(false);
    world.tick += (AXES.holdAfterS + 1) * world.tickHz;
    expect(frontMayAttack(world, f, s)).toBe(true);
  });
});

describe('the plan-time contract (sectorAxis.routeContract)', () => {
  it('on open ground the whole force passes, with the march time of its slowest class', () => {
    const { world } = field();
    const us = [...blob(world, 0, { x: 1550, z: 800 }, 8), ...blob(world, 0, { x: 1550, z: 700 }, 2, 'medium_tank')];
    const c = routeContract(world, { x: 1600, z: 800 }, { x: 2300, z: 800 }, us);
    expect([c.ok, c.units.length, c.crossS]).toEqual([true, 10, 0]);
    expect(c.routeM).toBeGreaterThanOrEqual(700);
    const slow = Math.min(...us.map((u) => u.def.speed));
    expect(c.marchS).toBeGreaterThanOrEqual(700 / slow - 1);
  });

  it('a way that takes longer than arriveMaxS is refused; a crossing passes only what the crossing table lets over in time', () => {
    const { world } = field();
    const us = blob(world, 0, { x: 300, z: 800 }, 6);
    const far = routeContract(world, { x: 300, z: 800 }, { x: 3900, z: 800 }, us);
    const slow = Math.min(...us.map((u) => u.def.speed));
    expect(far.ok).toBe(3600 / slow <= AXES.arriveMaxS);
    if (!far.ok) expect(far.reason).toBe('tooFar');
    // The one crossing table: 40 squads over one deck take 40 x releaseS.
    const cap = capacityOf([{ kind: 'bridge' }]);
    expect(cap.secondsFor(40)).toBeCloseTo(40 * 5, 5);
    expect(capacityOf([]).secondsFor(40)).toBe(0);
    expect(capacityOf([{ kind: 'ford' }]).trucksPerMin).toBe(0);
  });

  it('feedLossAt: a place is worth the weight of what is fed through it, nothing for what is fed another way', () => {
    const { world } = field();
    const fed = [{ pos: { x: 2100, z: 800 }, weight: 5 }, { pos: { x: 2100, z: 780 }, weight: 0 }];
    // (the enemy capital is at x 3940, z 800: the way to (2100, 800) runs along z 800)
    expect(feedLossAt(world, world.hqPos(1), { x: 2700, z: 800 }, fed)).toBe(5);
    expect(feedLossAt(world, world.hqPos(1), { x: 2700, z: 150 }, fed)).toBe(0);
  });
});

describe('the neck: one corridor model for both sides (neck.ts)', () => {
  const base = { x: 0, z: 0 };
  const head = { x: 600, z: 0 };

  it('an unpressed corridor is open; the neck is the narrowest station, nearest the base among equals', () => {
    const open = neckOf(base, head, []);
    expect(open.widthM).toBe(NECK.openM * 2);
    expect(shouldersWanted(open)).toEqual([]);
    // Enemy 80 m left of the axis at 180 m and at 420 m, and 150 m right at 300 m.
    const c = neckOf(base, head, [{ x: 180, z: 80 }, { x: 420, z: 80 }, { x: 300, z: -150 }]);
    expect(c.neck).not.toBeNull();
    expect(c.neck!.alongM).toBeCloseTo(180, 0);
    expect(c.neck!.leftM).toBeCloseTo(80, 5);
    expect(c.widthM).toBeCloseTo(80 + NECK.openM, 5);
    // Left is +z here (the left normal of +x is (0, 1)).
    expect(c.left).toEqual({ x: -0, z: 1 });
    // A corridor too short has no neck.
    expect(neckOf(base, { x: 100, z: 0 }, [{ x: 50, z: 10 }]).neck).toBeNull();
  });

  it('a wall nearer than half the table width wants a shoulder on that side, at the pressed station nearest the base, facing outward', () => {
    const c = neckOf(base, head, [{ x: 180, z: 80 }, { x: 420, z: 60 }, { x: 300, z: -300 }]);
    const w = shouldersWanted(c);
    expect(w.map((x) => x.side)).toEqual(['left']);
    expect(w[0].at.x).toBeCloseTo(180, 0);
    expect(w[0].at.z).toBeCloseTo(NECK.shoulderOutM, 5);
    expect(w[0].facing).toBeCloseTo(Math.PI / 2, 5);
    const both = shouldersWanted(neckOf(base, head, [{ x: 180, z: 80 }, { x: 240, z: -90 }]));
    expect(both.map((x) => x.side)).toEqual(['left', 'right']);
  });

  it('depth by what the shoulders cost: with the posts it wants it goes all the way; without, it holds short of the first pressed station', () => {
    const c = neckOf(base, head, [{ x: 300, z: 80 }]);
    expect(depthAffordable(c, NECK.shoulderUnits)).toBe(c.depthM);
    const d = depthAffordable(c, 0);
    expect(d).toBeLessThan(300);
    expect(d).toBeGreaterThanOrEqual(300 - NECK.bandM - NECK.stepM - 1);
  });

  it('the defender reads the same function: the counter-stroke aims at the neck when it is narrower than the pocket\'s base', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    blob(world, 0, { x: 1900, z: 800 }, 12);
    const list = look(world, f);
    const pk = [...list].sort((p, q) => Math.abs(p.mid.z - 800) - Math.abs(q.mid.z - 800)).slice(0, 2).sort((p, q) => p.ord - q.ord);
    const mid = { x: (pk[0].a.x + pk[1].b.x) / 2, z: (pk[0].a.z + pk[1].b.z) / 2 };
    const lead = { x: mid.x - 500, z: mid.z };
    const t = { leadPos: lead } as never;
    // Nothing of ours beside the corridor: across the base, as before.
    for (const u of world.unitsOf(0)) { u.pos.x = 300; u.pos.z = 100; }
    expect(counterNeck(world, t, pk, 0)).toBeNull();
    // Two of our squads 60 m either side of it, 240 m in: that is the neck.
    const [a, b] = world.unitsOf(0);
    a.pos.x = mid.x - 240; a.pos.z = mid.z + 60;
    b.pos.x = mid.x - 240; b.pos.z = mid.z - 60;
    const at = counterNeck(world, t, pk, 0);
    expect(at).not.toBeNull();
    expect(dist(at!, { x: mid.x - 240, z: mid.z })).toBeLessThan(NECK.stepM);
    expect(countsOf().counterAtNeck).toBeGreaterThan(0);
  });
});

describe('shoulders of an arm (sectorAxis.shoulders)', () => {
  it('a pressed wall of an arm\'s corridor gets a standing shoulder party from the free force; with none to spare the arm halts and says so', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    f.directive = { ...f.directive, kind: 'defend' }; // (the HQ opens nothing of its own; the ordered arm stays)
    blob(world, 0, { x: 1550, z: 800 }, 34);
    look(world, f);
    const force = attackForce(world, f).slice(0, 10);
    const tail = { x: 1800, z: 600 };
    const op = openSingle(world, f, tail, { x: 2500, z: 600 }, force)!;
    const t = f.command.tasks.list.find((x) => x.id === op.arms[0])!;
    // The arm is 400 m in; a known enemy group sits 70 m off its left wall half way.
    t.state = 'active';
    t.party!.front = { x: 2200, z: 600 };
    const foe = blob(world, 1, { x: 2000, z: 670 }, 3);
    for (const e of foe) { e.pos.x = 2000; e.pos.z = 670; world.visibleTo[0]?.add(e.id); }
    world.spatial.rebuild(world.aliveUnits);
    const free = attackForce(world, f).length;
    thinkAxes(world, f);
    const sh = f.command.tasks.list.filter((x) => x.shoulderOf === t.id);
    if (free >= NECK.shoulderUnits) {
      expect(sh.length).toBe(1);
      expect(sh[0].defensive).toBe(true);
      expect(sh[0].assigned).toBe(NECK.shoulderUnits);
      expect(dist(sh[0].pos!, { x: 2000, z: 600 + NECK.shoulderOutM })).toBeLessThan(NECK.stepM + 1);
      expect(t.neckHeld).toBeFalsy();
      expect(countsOf().shoulderOpened).toBeGreaterThan(0);
    } else {
      expect(sh.length).toBe(0);
      expect(t.neckHeld).toBe(true);
    }
    // No force to spare at all: the arm halts (depth by shoulder cost) and goes on when the wall is gone.
    for (const x of sh) x.state = 'failed';
    for (const u of attackForce(world, f)) u.routing = true;
    world.tick += 2 * world.tickHz;
    thinkAxes(world, f);
    expect([t.defensive, t.neckHeld]).toEqual([true, true]);
    expect(countsOf()['armHalted:neck']).toBeGreaterThan(0);
    for (const e of foe) e.hp = 0;
    world.spatial.rebuild(world.aliveUnits);
    thinkAxes(world, f);
    expect([t.defensive, t.neckHeld]).toEqual([false, false]);
  });
});
