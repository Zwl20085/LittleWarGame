import { Terrain } from '../src/sim/terrain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { applySetAutoCommand } from '../src/sim/commands/auto';
import { applySetDirective } from '../src/sim/commands/directive';
import { applyDrawn } from '../src/sim/commands/drawn';
import { applyGroupTask, playerTasksOf } from '../src/sim/commands/groups';
import { barrageForecast, type BarrageForecast } from '../src/sim/fireMission';
import { groupById, groupOf, groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { type BattleGroup } from '../src/sim/groups/contracts';
import { leading, nameDirective } from '../src/sim/groups/directiveName';
import { thinkDirective } from '../src/sim/groups/doctrineInput';
import { newPlanMemory, type ForcePlan } from '../src/sim/groups/forcePlan';
import { commanderBonus, COMMANDERS6 } from '../src/sim/groups/groupCommanders';
import { noteFacts } from '../src/sim/groups/groupFacts';
import { inArea } from '../src/sim/groups/groupExec';
import { firingArea } from '../src/sim/groups/groupFires';
import { dealEngineers, orderSite } from '../src/sim/groups/groupWorks';
import { thinkPlayerOrders } from '../src/sim/groups/playerOrders';
import { step, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { jobOf } from '../src/sim/structures';
import type { Faction, Fort, Unit } from '../src/sim/types';
import { UPG } from '../src/sim/upgradestats';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { setLang, t } from '../src/ui/i18n';
import { bodyOrder, localizeParams } from '../src/ui/labels';

/** 6.0 the player's orders to battle groups: they are carried out, outrank the HQ's, and the panels can show them (docs/CUTOVER_6.md). */
vi.stubGlobal('document', { documentElement: {} }); // (setLang writes the page's language)
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_groups60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
let match: Match;
let w: World;
let f: Faction;
const put = (o: number, id: string, p: V2): Unit => w.spawnUnit(o, id, p, {});
const body = (id: string, x: number, z: number, n: number): Unit[] => Array.from({ length: n }, (_, i) => put(0, id, { x: x + (i % 5) * 20, z: z + Math.floor(i / 5) * 20 }));
const run = (s: number, until?: () => boolean): void => { for (let i = 0; i < s * w.tickHz && !until?.(); i++) step(match); };
const kill = (us: readonly Unit[]): void => { for (const u of us) u.hp = 0; w.removeDead(); };
const look = (): void => { thinkGroups(w, f); thinkPlayerOrders(w, f); };
const logged = (key: string): boolean => w.log.some((l) => l.key === key);

beforeEach(() => {
  match = emptyMatch(data, map, places, 1, 300, 1);
  w = match.world;
  f = w.factions[0];
  (f as { isPlayer: boolean }).isPlayer = true;
});
afterEach(() => { setLang('zh'); });

describe('orders to an artillery group', () => {
  it('attack at a place out of range: a support task of his; the guns take post within range of it and report in place, set up', () => {
    const guns = body('howitzer', 1500, 1500, 4);
    look();
    const g = groupOf(w, guns[0])!;
    const p = { x: 2600, z: 1700 };
    expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'attack', pos: p })).toEqual({ ok: true });
    expect([g.task!.kind, g.task!.byPlayer, g.task!.at]).toEqual(['support', true, p]);
    const range = guns[0].primary!.range;
    run(400, () => g.state === 'ready' && guns.every((u) => u.setup === 'set'));
    expect([g.task!.kind, g.task!.byPlayer, g.state, g.reason]).toEqual(['support', true, 'ready', 'reason.group.inPlace']);
    for (const u of guns) { expect(u.setup).toBe('set'); expect(dist(u.pos, p)).toBeLessThanOrEqual(range); expect(dist(u.pos, p)).toBeGreaterThan(u.primary!.minRange); }
    // ... and a reserve order takes them from that post, for good
    const q = { x: 1400, z: 700 };
    expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'reserve', pos: q })).toEqual({ ok: true });
    run(500, () => g.state === 'ready');
    run(60);
    expect([g.state, g.reason, Math.round(dist(g.centre, q)) < 250]).toEqual(['ready', 'reason.group.inPlace', true]);
    expect(dist(g.centre, q)).toBeLessThan(250);
  }, 120_000);
  it('reserve at a place 170 m off is an order to go there, for guns and for a body: neither is in place where it stands', () => {
    const guns = body('howitzer', 1500, 1500, 4);
    const foot = body('infantry', 1500, 2100, 10);
    look();
    for (const u of [guns[0], foot[0]]) {
      const g = groupOf(w, u)!;
      const q = { x: g.centre.x, z: g.centre.z - 170 };
      expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'reserve', pos: q })).toEqual({ ok: true });
      run(300, () => g.state === 'ready' && dist(g.centre, q) < 100);
      expect(g.state).toBe('ready');
      expect(dist(g.centre, q)).toBeLessThan(100);
    }
  }, 120_000);
  it('his order comes before targets of opportunity: guns with an enemy in range all the time still go where he sends them', () => {
    const guns = body('howitzer', 1500, 1500, 4);
    look();
    const g = groupOf(w, guns[0])!;
    const foes = [0, 1, 2].map((i) => put(1, 'infantry', { x: 1880, z: 1480 + i * 30 }));
    const eyes = put(0, 'infantry', { x: 1790, z: 1510 });
    const full = new Map([...foes, eyes].map((u) => [u.id, u.hp]));
    const still = (): boolean => { for (const u of [...foes, eyes]) { u.hp = full.get(u.id)!; u.ammo = 0; (u as { fixed: boolean }).fixed = true; } return false; };
    const go = (task: 'attack' | 'reserve', p: V2): void => { expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task, pos: p })).toEqual({ ok: true }); };
    go('attack', { x: 1880, z: 1510 });
    run(200, () => { still(); return guns.every((u) => u.setup === 'set' && u.targetId !== null); });
    expect(guns.every((u) => u.targetId !== null)).toBe(true);
    const q = { x: 1500, z: 1250 };
    go('reserve', q);
    run(300, () => { still(); return g.state === 'ready'; });
    expect([g.state, dist(g.centre, q) < 210]).toEqual(['ready', true]);
    const p = { x: 1700, z: 2300 };
    go('attack', p);
    // (what is asked is that they stand where he sent them, set up. Not the state: the same enemy is just in range of that post too, about 505 m
    // off, so a battery there is 'engaged' or 'ready' by which of its guns arrives first)
    const there = (): boolean => guns.every((u) => u.setup === 'set' && inArea(u.pos, g.task!.area));
    run(400, () => { still(); return there(); });
    expect([there(), ['ready', 'engaged'].includes(g.state)]).toEqual([true, true]);
    for (const u of guns) expect(dist(u.pos, p)).toBeLessThanOrEqual(u.primary!.range);
  }, 120_000);
  it('a barrage out of range: the guns go where they can fire it, or it is refused at once, and the drawing tool says which before the order', () => {
    const guns = body('howitzer', 1500, 1500, 4);
    look();
    run(5);
    const range = guns[0].primary!.range;
    const at = (x: number) => ({ type: 'orderBarrage' as const, a: { x, z: 1500 }, b: { x: x + 30, z: 1500 }, halfW: 30 });
    const forecast = (x: number): BarrageForecast => barrageForecast(w, f, { a: { x, z: 1500 }, b: { x: x + 30, z: 1500 }, halfW: 30 });
    const far = 1500 + range * 1.3;
    expect([forecast(far).inRange, forecast(far).reach]).toEqual([0, true]);
    expect(applyDrawn(match, f, at(far))).toEqual({ ok: true });
    run(500, () => f.command.fire!.missions.some((m) => m.kind === 'player' && m.fired > 0));
    expect(f.command.fire!.missions.find((m) => m.kind === 'player')!.fired).toBeGreaterThan(0);
    // (his troops stand on all the ground it could be fired from)
    for (let x = 5050; x <= 5650; x += 150) for (let z = 900; z <= 2100; z += 150) put(1, 'infantry', { x, z });
    run(3);
    expect(forecast(5700).reach).toBe(false);
    expect(applyDrawn(match, f, at(5700))).toEqual({ ok: false, reason: 'OUT_OF_RANGE' });
    // (an accepted one that cannot be fired any more says so)
    run(200, () => f.command.fire!.missions.every((m) => m.state !== 'firing'));
    expect(applyDrawn(match, f, at(far + 250))).toEqual({ ok: true });
    kill(guns);
    run(400, () => logged('log.barrageDropped'));
    expect(logged('log.barrageDropped')).toBe(true);
  }, 120_000);
  it('a firing area is on the map: slid in from the border, its objective still in range', () => {
    const land = new Terrain(map);
    const task = { kind: 'hold' as const, area: { a: { x: 300, z: 1000 }, b: { x: 300, z: 2000 }, depthM: 100 }, facing: 0 };
    expect(firingArea(task, 560).a.x).toBeLessThan(40);
    const a = firingArea(task, 560, land);
    for (const p of [a.a, a.b]) { expect(p.x).toBeGreaterThanOrEqual(40 - 1e-6); expect(p.x).toBeLessThan(300); }
    expect(dist({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }, { x: 300, z: 1500 })).toBeLessThan(560);
    const corner = firingArea({ ...task, area: { a: { x: 90, z: 60 }, b: { x: 90, z: 60 }, depthM: 100 }, facing: 0.7 }, 560, land);
    for (const p of [corner.a, corner.b]) { expect(p.x).toBeGreaterThan(0); expect(p.z).toBeGreaterThan(0); }
  });
});

describe('orders that cannot be given', () => {
  it('a guard group is offered no task and refuses one; it says so', () => {
    const u = put(0, 'mg', { x: 1500, z: 1500 });
    (u as { fixed: boolean }).fixed = true;
    look();
    const g = groupOf(w, u)!;
    expect(g.kind).toBe('guard');
    expect(playerTasksOf('guard')).toEqual([]);
    expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'hold', pos: { x: 1600, z: 1500 } })).toEqual({ ok: false, reason: 'FIXED_GROUP' });
    expect(g.task).toBeNull();
    for (const l of ['zh', 'en'] as const) { setLang(l); expect(t('fail.FIXED_GROUP')).not.toBe('fail.FIXED_GROUP'); }
  });
  it('a refused order leaves the group on its arrow', () => {
    const a = body('infantry', 1500, 400, 9);
    look();
    expect(applyDrawn(match, f, { type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2800, z: 450 }] })).toEqual({ ok: true });
    const g = groupOf(w, a[0])!;
    expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'hold', pos: { x: -50, z: 0 } })).toEqual({ ok: false, reason: 'OUT_OF_BOUNDS' });
    expect(f.groups!.bound![g.id]?.kind).toBe('arrow');
    look();
    expect(f.command.tasks.list).toHaveLength(1);
  });
});

describe("merging: the player's task outranks the HQ's", () => {
  const hold = (g: BattleGroup, p: V2): void => { expect(applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'hold', pos: p })).toEqual({ ok: true }); };
  let a: Unit[];
  let b: Unit[];
  beforeEach(() => { a = body('infantry', 1500, 400, 9); b = body('infantry', 1500, 1650, 6); look(); expect(groupOf(w, a[0])).not.toBe(groupOf(w, b[0])); });

  it('a remnant on his order joins a larger group of the HQ: the body goes on with his order', () => {
    const hq = groupOf(w, b[0])!;
    setTask(w, hq, { kind: 'reserve', area: { a: { x: 1500, z: 1650 }, b: { x: 1500, z: 1650 }, depthM: 200 }, facing: 0, level: 1, byPlayer: false });
    hold(groupOf(w, a[0])!, { x: 1700, z: 400 });
    kill(a.slice(0, 7));
    look();
    const g = groupOf(w, a[8])!;
    expect(g).toBe(groupById(w, hq.id));
    expect(g.members).toHaveLength(8);
    expect([g.task!.kind, g.task!.byPlayer, g.task!.area.a]).toEqual(['hold', true, { x: 1700, z: 400 }]);
    expect(logged('log.groupOrderLost')).toBe(false);
  });
  it('... and with his arrow: the arrow keeps a force', () => {
    expect(applyDrawn(match, f, { type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2800, z: 450 }], unitIds: [a[8].id] })).toEqual({ ok: true });
    kill(a.slice(0, 7));
    look();
    const g = groupOf(w, a[8])!;
    expect(g.members).toHaveLength(8);
    expect([g.task!.kind, g.task!.byPlayer, f.groups!.bound![g.id]?.kind]).toEqual(['attack', true, 'arrow']);
    expect(f.command.tasks.list[0].force).toHaveLength(8);
    expect(Object.keys(f.groups!.bound!)).toEqual([String(g.id)]);
  });
  it('two groups he gave different tasks stay two; one that is wiped out is reported, in words', () => {
    hold(groupOf(w, a[0])!, { x: 1700, z: 400 });
    hold(groupOf(w, b[0])!, { x: 1700, z: 1600 });
    kill(a.slice(0, 7));
    look();
    expect(groupOf(w, a[8])).not.toBe(groupOf(w, b[0]));
    expect(groupOf(w, a[8])!.task!.area.a).toEqual({ x: 1700, z: 400 });
    kill(a.slice(7));
    look();
    const l = w.log.find((x) => x.key === 'log.groupOrderLost')!;
    for (const lang of ['zh', 'en'] as const) { setLang(lang); const s = t(l.key, localizeParams(w, l.params)); expect(s).not.toMatch(/infantry:|\{|log\./); expect(s).toContain('1'); }
  });
});

it('the staff upgrade raises what a commander gives his group, by a quarter', () => {
  const a = body('infantry', 1500, 1500, 9);
  const c = put(0, 'commander', { x: 1400, z: 1500 });
  look();
  const g = groupOf(w, a[0])!;
  g.commanderId = c.id;
  a[0].order6 = { groupId: g.id, role: 'line', purpose: 'hold', area: { a: { ...a[0].pos }, b: { ...a[0].pos }, depthM: 100 }, facing: 0, revision: 0 };
  expect(commanderBonus(w, a[0])).toBeCloseTo(COMMANDERS6.bonus);
  f.upgrades.owned |= UPG.staff;
  expect(commanderBonus(w, a[0])).toBeCloseTo(COMMANDERS6.bonus * 1.25);
  expect(commanderBonus(w, put(1, 'infantry', { x: 1450, z: 1500 }))).toBe(0);
});

it('auto HQ off: the last stance stands, not the name of what the plan did at that moment', () => {
  f.stance = { kind: 'offensive', axis: { x: 5000, z: 1500 }, line: null, issuedAt: 0, manual: false };
  f.autoCommand = true;
  f.directive = { kind: 'advance', axis: null, line: null, issuedAt: 0, manual: false };
  const m = newPlanMemory();
  m.entered = { 1: { area: { a: { x: 0, z: 0 }, b: { x: 0, z: 400 }, depthM: 200 }, facing: 0, at: 0 } };
  nameDirective(w, f, m, { tasks: new Map() } as unknown as ForcePlan);
  expect(f.directive.kind).toBe('defend');
  applySetAutoCommand(f, { type: 'setAutoCommand', on: false });
  thinkDirective(w, f);
  expect([leading(f).kind, leading(f).axis, f.directive.manual, f.stance]).toEqual(['offensive', { x: 5000, z: 1500 }, false, undefined]);
  // a directive of his own is never touched
  applySetDirective(match, f, { type: 'setDirective', kind: 'fortify' });
  thinkDirective(w, f);
  expect([f.directive.kind, f.directive.manual]).toEqual(['fortify', true]);
});

it('a forced directive says what the force does: only an attack with a direction is begun with too little', () => {
  const last = (): string => w.log[w.log.length - 1].key;
  applySetDirective(match, f, { type: 'setDirective', kind: 'defend', force: true });
  expect(last()).toBe('log.directiveBinding');
  applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', force: true });
  expect(last()).toBe('log.directiveForcedNowhere');
  applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', axis: { x: 5000, z: 1500 }, force: true });
  expect(last()).toBe('log.directiveForced');
  for (const l of ['zh', 'en'] as const) { setLang(l); for (const k of ['Binding', 'ForcedNowhere']) expect(t(`log.directive${k}`)).not.toContain('log.'); }
});

it('auto engineering off: the engineers go to the sites the player ordered and to no other', () => {
  const e = put(0, 'engineer', { x: 1500, z: 1500 });
  look();
  e.order6 = { groupId: groupOf(w, e)!.id, role: 'reserve', purpose: 'standBy', area: { a: { ...e.pos }, b: { ...e.pos }, depthM: 80 }, facing: 0, revision: 0 };
  const site = (x: number): Fort => {
    const fort = { id: w.newId(), owner: 0, kind: 'pillbox', pos: { x, z: 1520 }, facing: 0, hp: 500, maxHp: 500, progress: 0, occupant: null, occupants: [], capacity: 1 } as Fort;
    w.forts.push(fort);
    return fort;
  };
  const near = site(1520);
  f.autoEngineering = false;
  dealEngineers(w, f);
  expect(jobOf(e)).toBeNull();
  const his = site(1560);
  orderSite(f, his.id);
  dealEngineers(w, f);
  expect(jobOf(e)).toBe(his.id);
  his.progress = 1;
  dealEngineers(w, f);
  expect(f.groups!.ordered![his.id]).toBeUndefined();
  f.autoEngineering = true;
  e.order6 = { ...e.order6!, revision: 1 };
  const e2 = put(0, 'engineer', { x: 1510, z: 1500 });
  e2.order6 = { ...e.order6! };
  dealEngineers(w, f);
  expect(jobOf(e2)).toBe(near.id);
});

it('what the panels show reaches the mirror of the browser: members in place, the stretch, under whose order a unit stands', () => {
  const a = body('infantry', 1500, 1500, 9);
  look();
  const g = groupOf(w, a[0])!;
  setTask(w, g, { kind: 'hold', area: { a: { x: 1500, z: 1000 }, b: { x: 1500, z: 2000 }, depthM: 200 }, facing: 0, level: 2, byPlayer: false });
  a.forEach((u, i) => { u.order6 = { groupId: g.id, role: 'line', purpose: 'hold', area: { a: { ...u.pos }, b: { ...u.pos }, depthM: 50 }, facing: 0, revision: 0, frontageM: 60 }; if (i < 2) u.pos.x += 300; });
  noteFacts(w, groupsOf(w, 0));
  expect(g.facts).toEqual({ n: 9, at: 7, strip: 1000, fill: 540 });
  // (the orders carry the lanes the squads were given: nine lanes of 111 m are more than nine squads can hold ...)
  a.forEach((u) => { u.order6 = { ...u.order6!, frontageM: 111 }; });
  noteFacts(w, groupsOf(w, 0));
  expect(g.facts).toMatchObject({ strip: 1000, fill: 900 });
  // (... and nine of 85 m are not, though their whole metres add up to a little less than the stretch)
  const wide = g.task!.area;
  g.task!.area = { ...wide, b: { x: 1500, z: 1768.7 } };
  a.forEach((u) => { u.order6 = { ...u.order6!, frontageM: 85 }; });
  noteFacts(w, groupsOf(w, 0));
  expect(g.facts!.fill).toBe(g.facts!.strip);
  const mirror = emptyMatch(data, map, places, 1, 300, 1);
  const cur = newCursor();
  let s = makeSnapshot(match, cur, 0);
  while (!s.factions) s = makeSnapshot(match, cur, 0);
  applySnapshot(mirror, structuredClone(s), 0);
  const mu = mirror.world.unitAlive(a[0].id)!;
  expect(mu.order6).toBeUndefined();
  expect(groupOf(mirror.world, mu)!.facts).toEqual(g.facts);
  setLang('en');
  expect(bodyOrder(mirror.world, mu)).toEqual({ who: 'Supreme HQ', task: 'Hold', level: 2 });
  g.task!.byPlayer = true;
  expect(bodyOrder(w, a[0])!.who).toBe('your order to the group');
  applyGroupTask(match, f, { type: 'groupTask', groupId: g.id, task: 'none' });
  expect(bodyOrder(w, a[0])).toBeNull();
});
