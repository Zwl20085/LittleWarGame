import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { applyDrawn } from '../src/sim/commands/drawn';
import { selectTarget, updateProjectiles, updateWeapons } from '../src/sim/combat';
import { DISPERSION } from '../src/sim/config';
import { counterSize, fixHalfM, layCounter, stepFixes } from '../src/sim/fireCounter';
import { bridgeOnOwnRoute, cancelMission, fireBoard, groupSize, onOwnRoute, openMission, placeOf, placeSigma, safeM, shellsOf, stepFire, worthNear } from '../src/sim/fireMission';
import { across, prepHolds, thinkFire } from '../src/sim/firePlan';
import { aimPoints, createFireBoard, FIRE, FIRE_AB, resetFireCount, type Battery, type FireMission } from '../src/sim/fireTable';
import { knowledgeOf, OBSERVE, OBSERVE_AB } from '../src/sim/observation';
import { OPS } from '../src/sim/operations';
import type { Sector } from '../src/sim/sectors';
import type { Match } from '../src/sim/sim';
import { SUPPLY_ECON } from '../src/sim/supplyTable';
import { TACTICS } from '../src/sim/tacticsTable';
import { openTask, setTask, type Task } from '../src/sim/tasks';
import type { Unit } from '../src/sim/types';
import { OWNER_PRIORITY, playerTakes } from '../src/sim/unitIntent';
import { dist, type V2 } from '../src/sim/vec';
import { barrageShape } from '../src/ui/drawTools';
import { DRAWN_EN, DRAWN_ZH } from '../src/ui/i18n-drawn';
import { at, clear, openField, squad } from './fixtures/firefight';

/** 6.0 stage E steps 5 to 7 (docs/STAGE_E_SPEC.md 5 and 6): the artillery group, fire missions, H-hour, what guns may know. */
const data = loadGameData();
const f = openField(data);
const w = f.world;
const me = w.factions[0];
const AB = { ...FIRE_AB };
const EYES = { ...OBSERVE_AB };
beforeEach(() => { FIRE_AB.hq = true; clear(f); me.command.fire = createFireBoard(); me.command.tasks.list.length = 0; resetFireCount(); });
afterEach(() => { Object.assign(FIRE_AB, AB); Object.assign(OBSERVE_AB, EYES); });

const put = (id: string, x: number, z = 0, owner: 0 | 1 = 0): Unit => squad(f, owner, id, at(f, x, z));
/** A squad of ours that sees the ground at x 110 from outside the safe distance. */
const eye = (): Unit => put('infantry', 13);
/** `n` howitzers set up, 40 m apart, in the group. */
function battery(n: number, x = -110): Unit[] {
  const out = Array.from({ length: n }, (_, i) => put('howitzer', x, (i - (n - 1) / 2) * 25));
  w.spatial.rebuild(w.aliveUnits);
  for (const u of out) { u.setup = 'set'; u.ammo = 1; u.intent = undefined as never; }
  stepFire(w, me);
  return out;
}
/** The board and the guns' weapons for `s` seconds (nobody walks: the guns are set). */
function run(s: number, each: () => void = () => undefined): void {
  for (let i = 0; i < s * w.tickHz; i++) {
    w.tick++;
    if (w.tick % w.tickHz === 0) { stepFire(w, me); each(); }
    for (const u of w.aliveUnits) if (u.def.id === 'howitzer') { u.moving = false; u.setup = 'set'; updateWeapons(w, u); }
    updateProjectiles(w);
  }
}
const order = (a: V2, b = a, halfW = 40, rounds = 2): FireMission => {
  const r = openMission(w, me, { kind: 'player', shape: { a, b, halfW }, rounds });
  if (!r.ok) throw new Error(r.reason);
  return r.mission;
};

describe('table', () => {
  it('the planning price of a shell is what it costs from the load', () => {
    for (const [gun, row] of [['howitzer', 'howitzerRound'], ['mortar', 'mortarRound']] as const) {
      const u = put(gun, 0);
      expect(SUPPLY_ECON.heavySp[row]).toBeCloseTo(data.units.get(gun)!.supplyDemand * u.primary!.ammoCost, 6);
    }
  });
  it('the fire owner stands between the works and an axis', () => {
    expect(OWNER_PRIORITY.fire).toBeGreaterThan(OWNER_PRIORITY.works);
    expect(OWNER_PRIORITY.fire).toBeLessThan(OWNER_PRIORITY.axis);
  });
  it('group size: a share of the howitzers, none below three, at most eight', () => {
    expect([2, 4, 5, 10, 21].map((n) => groupSize(n, false))).toEqual([0, 0, 3, 6, 8]);
    expect([0, 1, 2, 4].map((n) => groupSize(n, true))).toEqual([0, 1, 2, 4]);
  });
  it('aim points cover the shape, each once a round', () => {
    const p = aimPoints({ a: { x: 0, z: 0 }, b: { x: 120, z: 0 }, halfW: 20 });
    expect(new Set(p.map((q) => `${q.x.toFixed(1)},${q.z.toFixed(1)}`)).size).toBe(p.length);
    expect(p.length).toBeGreaterThanOrEqual(4);
    for (const q of p) { expect(q.x).toBeGreaterThanOrEqual(0); expect(q.x).toBeLessThanOrEqual(120); expect(Math.abs(q.z)).toBeLessThanOrEqual(20); }
    for (const q of aimPoints({ a: { x: 5, z: 5 }, b: { x: 5, z: 5 }, halfW: 40 })) expect(Math.hypot(q.x - 5, q.z - 5)).toBeLessThanOrEqual(40);
  });
  it('map fire scatters more than seen fire, repeated seen fire less', () => {
    expect(placeSigma(400, false, false, 0)).toBeCloseTo(placeSigma(400, true, false, 0) * FIRE.mapSigma);
    expect(placeSigma(400, true, false, 2)).toBeLessThan(placeSigma(400, true, false, 1));
  });
});

describe('a player barrage', () => {
  it('two howitzers are called, fire their rounds at the place with nobody there, and the mission ends', () => {
    const guns = battery(2);
    expect(guns.some((u) => u.intent?.owner === 'fire')).toBe(false); // no automatic group of two
    const m = order(at(f, 110));
    const before = guns.reduce((n, u) => n + shellsOf(u), 0);
    run(60);
    expect(m.state).toBe('done');
    expect(m.fired).toBe(4);
    expect(before - guns.reduce((n, u) => n + shellsOf(u), 0)).toBe(4);
  });
  it('its shells hurt an enemy on the place, and land near it', () => {
    battery(4);
    const t = Array.from({ length: 4 }, (_, i) => put('infantry', 110 + (i % 2) * 20, (i >> 1) * 20, 1));
    const hp = t.reduce((n, u) => n + u.hp, 0);
    w.spatial.rebuild(w.aliveUnits);
    order(at(f, 120, 10), at(f, 120, 10), 30, 6);
    run(90);
    expect(t.reduce((n, u) => n + Math.max(0, u.hp), 0)).toBeLessThan(hp);
  });
  it('cancel stops the guns', () => {
    battery(4);
    const m = order(at(f, 110), at(f, 110), 40, 6);
    run(12);
    const n = m.fired;
    expect(n).toBeGreaterThan(0);
    expect(cancelMission(w, me, m.id)).toBe(true);
    run(20);
    expect(m.fired).toBe(n);
    expect(m.state).toBe('cancelled');
  });
  it('is refused with a reason: no guns, no shells, own troops, a bad shape', () => {
    const p = at(f, 110);
    const go = (halfW = 40) => openMission(w, me, { kind: 'player', shape: { a: p, b: p, halfW } });
    expect(go()).toEqual({ ok: false, reason: 'NO_GUNS' });
    const g = battery(3);
    expect(go(NaN)).toEqual({ ok: false, reason: 'BAD_VALUE' });
    for (const u of g) u.ammo = 0;
    expect(go()).toEqual({ ok: false, reason: 'NO_AMMO' });
    for (const u of g) u.ammo = 1;
    for (let i = 0; i < 9; i++) put('infantry', 80 + (i % 3) * 30, Math.floor(i / 3) * 30 - 30);
    w.spatial.rebuild(w.aliveUnits);
    expect(go()).toEqual({ ok: false, reason: 'TOO_CLOSE' });
    FIRE_AB.on = false;
    expect(go()).toEqual({ ok: false, reason: 'FIRE_OFF' });
  });
  it('is moved off own troops by at most the shift, and no round is laid inside the safe distance', () => {
    battery(4);
    const own = put('infantry', 20);
    w.spatial.rebuild(w.aliveUnits);
    const p = at(f, 110);
    const m = order(p, p, 20, 4);
    expect(dist(m.shape.a, p)).toBeLessThanOrEqual(FIRE.shiftM + 1);
    run(40, () => { for (const u of w.aliveUnits) if (u.fireOrder) expect(dist(u.fireOrder.at, own.pos)).toBeGreaterThanOrEqual(safeM(u.fireOrder.sigma)); });
    expect(TACTICS.howitzerSafeM).toBeGreaterThan(0);
  });
  it('goes through the command handlers, malformed input is refused', () => {
    battery(4);
    const match = { world: w } as unknown as Match;
    const a = at(f, 110);
    expect(applyDrawn(match, me, { type: 'orderBarrage', a, b: a, halfW: 40 })).toEqual({ ok: true });
    const id = fireBoard(me).missions[0].id;
    expect(applyDrawn(match, me, { type: 'cancelBarrage', missionId: id })).toEqual({ ok: true });
    expect(applyDrawn(match, me, { type: 'cancelBarrage', missionId: id })).toEqual({ ok: false, reason: 'NO_ORDER' });
    for (const bad of [{ a: undefined, b: a, halfW: 40 }, { a, b: { x: 'q', z: 1 }, halfW: 40 }, { a, b: a, halfW: -1 }, { a, b: a, halfW: 40, rounds: 1.5 }]) {
      expect(applyDrawn(match, me, { type: 'orderBarrage', ...bad } as never).ok).toBe(false);
    }
    expect(applyDrawn(match, me, { type: 'setAutoArtillery', on: 1 } as never).ok).toBe(false);
    expect(applyDrawn(match, me, { type: 'setAutoArtillery', on: false })).toEqual({ ok: true });
    expect(fireBoard(me).auto).toBe(false);
  });
});

describe('group and missions', () => {
  it('a gun the player takes leaves the battery', () => {
    const g = battery(5);
    const n = g.filter((u) => u.intent?.owner === 'fire');
    expect(n.length).toBe(3);
    playerTakes(n[0]);
    expect(fireBoard(me).batteries.flatMap((t) => t.guns)).not.toContain(n[0].id);
    expect(n[0].fireOrder).toBeUndefined();
  });
  it('a gun on its truck, hitching or not set up gets no aim point and never fires', () => {
    const g = battery(3);
    const p = at(f, 110);
    const m = order(p, p, 30, 6);
    stepFire(w, me);
    for (const u of g) { u.fireOrder = undefined; }
    g[0].mounted = true; g[1].mountUntil = w.time + 100; g[2].setup = 'setting';
    stepFire(w, me);
    expect(g.map((u) => u.fireOrder)).toEqual([undefined, undefined, undefined]);
    for (const u of g) updateWeapons(w, u);
    expect(m.fired).toBe(0);
    g[0].mounted = false; g[0].mountUntil = 0;
    stepFire(w, me);
    expect(g[0].fireOrder).toBeDefined();
  });
  it('an enemy never seen has no place to lay on; one remembered has the place where it was seen', () => {
    const e = put('infantry', 100, 0, 1);
    w.visibleTo[0].clear();
    w.lastSeen[0].delete(e.id);
    expect(placeOf(w, 0, e)).toBeNull();
    w.lastSeen[0].set(e.id, { tick: w.tick, pos: at(f, 80) });
    expect(placeOf(w, 0, e)).toEqual(at(f, 80));
  });
  it('the HQ shells no broken squad and no lone one: what the guns\' own aim holds for (artilleryAim.steadyWorth)', () => {
    battery(5);
    const p = at(f, 110);
    const men = [put('infantry', 105, 0, 1), put('infantry', 115, 8, 1)];
    eye();
    w.spatial.rebuild(w.aliveUnits);
    for (const u of men) w.visibleTo[me.id].add(u.id);
    const worth = (): number => worthNear(w, me.id, p, FIRE.pointM);
    expect(worth()).toBe(2);
    men[0].moving = true;
    expect(worth()).toBe(1.5);
    men[0].moving = false;
    for (const u of men) u.routing = true;
    expect(worth()).toBe(0);
    const r = openMission(w, me, { kind: 'defensive', shape: { a: p, b: p, halfW: 20 } });
    if (!r.ok) throw new Error(r.reason);
    run(20);
    expect(r.mission.fired).toBe(0);
    expect(r.mission.state).toBe('cancelled');
    w.visibleTo[me.id].clear();
  });
  it('a player mission takes the battery from an HQ mission', () => {
    eye();
    battery(5);
    const p = at(f, 110);
    const low = openMission(w, me, { kind: 'counterBattery', shape: { a: p, b: p, halfW: 60 } });
    if (!low.ok) throw new Error(low.reason);
    run(2);
    expect(low.mission.state).toBe('firing');
    const m = order(p);
    run(2);
    expect(low.mission.state).toBe('cancelled');
    expect(m.state).toBe('firing');
  });
  it('ships with the HQ\'s own missions off: no standing group, and the player\'s barrage still calls one', () => {
    expect(AB.hq).toBe(false);
    FIRE_AB.hq = false;
    battery(5);
    w.batteryReveals.push({ pos: at(f, 110), until: w.time + 200, by: 1 });
    for (let i = 0; i < 5; i++) { w.tick += w.tickHz; thinkFire(w, me); }
    expect([fireBoard(me).batteries.length, fireBoard(me).missions.length]).toEqual([0, 0]);
    w.batteryReveals.length = 0;
    const m = order(at(f, 110));
    run(40);
    expect(m.fired).toBeGreaterThan(0);
    w.tick += (FIRE.playerS + 200) * w.tickHz;
    for (let i = 0; i < 10; i++) { w.tick += w.tickHz; stepFire(w, me); }
    expect(fireBoard(me).batteries.length).toBe(0);
    expect(w.unitsOf(me.id).some((u) => u.intent?.owner === 'fire')).toBe(false);
  });
  it('with the automatic off the HQ opens nothing', () => {
    battery(5);
    eye();
    w.spatial.rebuild(w.aliveUnits);
    const heard = (): void => { w.batteryReveals.length = 0; w.batteryReveals.push({ pos: at(f, 110), until: w.time + OPS.batteryRevealSeconds, by: 1 }); };
    fireBoard(me).auto = false;
    for (let i = 0; i < 5; i++) { w.tick += w.tickHz; thinkFire(w, me); }
    expect(fireBoard(me).missions.length).toBe(0);
    fireBoard(me).auto = true;
    for (let i = 0; i < 5; i++) { w.tick += w.tickHz; heard(); thinkFire(w, me); }
    expect(fireBoard(me).missions.map((m) => m.kind)).toContain('counterBattery');
    w.batteryReveals.length = 0;
  });
});

describe('counter-battery (fireCounter.ts)', () => {
  const C = FIRE.counter;
  const hear = (x: number, z: number): void => {
    w.tick += w.tickHz;
    w.batteryReveals.length = 0;
    w.batteryReveals.push({ pos: at(f, x, z), until: w.time + OPS.batteryRevealSeconds, by: 1 });
    stepFixes(w, me, fireBoard(me));
  };
  afterEach(() => { w.batteryReveals.length = 0; });
  it('shots of one battery make one fix, the better the more there are; a battery that shifts makes a new one', () => {
    for (const [x, z] of [[100, 0], [140, 30], [60, -30], [140, -30], [60, 30]] as const) hear(x, z);
    const b = fireBoard(me);
    expect(b.fixes.length).toBe(1);
    expect(b.fixes[0].n).toBe(5);
    expect(dist(b.fixes[0].p, at(f, 100))).toBeLessThan(10);
    expect(fixHalfM(5)).toBeLessThan(fixHalfM(2));
    stepFixes(w, me, b); // the same shot is taken in once
    expect(b.fixes[0].n).toBe(5);
    hear(100, 200);
    expect(b.fixes.length).toBe(2);
    w.tick += (C.keepS + 1) * w.tickHz;
    stepFixes(w, me, b);
    expect(b.fixes.length).toBe(0);
  });
  it('size: none for a small side, then four to six', () => { expect([7, 8, 16, 40].map(counterSize)).toEqual([0, 4, 5, 6]); });
  it('goes forward behind a held sector for a battery it can reach and somebody sees; back when the sector gives', () => {
    const sector = { id: 1, state: 'manned', threat: 0, fellAt: -1e9, shiftM: 0, facing: Math.atan2(at(f, 1).z - at(f, 0).z, at(f, 1).x - at(f, 0).x), standMid: at(f, 0), lengthM: 250 } as unknown as Sector;
    const old = me.command.sectors;
    const far = w.frontInfo[0].enemyDist[0]; // (the fixture says enemy ground is 100 m away everywhere)
    w.frontInfo[0].enemyDist[0] = 400;
    me.command.sectors = { list: [sector], ops: [], mainSector: 1 } as unknown as typeof old;
    const us = [put('howitzer', -260), put('howitzer', -260, 30)];
    w.spatial.rebuild(w.aliveUnits);
    const b = fireBoard(me);
    const t: Battery = { id: 9, guns: us.map((u) => u.id), post: null, facing: 0, movedAt: -1e9, mission: null, quietAt: 0, counter: true };
    for (const u of us) u.intent = { owner: 'fire', missionId: 1, goal: { ...u.pos }, successM: 40, stance: 'hold', mayHalt: 'free' } as unknown as typeof u.intent;
    b.fixes = [{ p: at(f, 110), n: 3, at: w.time, shelledAt: -1e9 }];
    layCounter(w, me, b, t, us);
    expect(t.post).toBeNull(); // nobody sees it
    eye();
    w.spatial.rebuild(w.aliveUnits);
    layCounter(w, me, b, t, us);
    expect(t.sector).toBe(1);
    const back = dist(t.post!, sector.standMid);
    expect(back).toBeGreaterThan(C.backM[0] - 45);
    expect(back).toBeLessThan(260);
    sector.threat = 2;
    layCounter(w, me, b, t, us);
    expect(t.sector).toBeUndefined();
    expect(dist(t.post!, sector.standMid)).toBeGreaterThan(back + 60);
    expect(us[0].intent!.stance).toBe('withdraw');
    me.command.sectors = old;
    w.frontInfo[0].enemyDist[0] = far;
  });
});

describe('H-hour', () => {
  const axis = (manual: boolean): Task => {
    const t = openTask(me.command.tasks, { kind: 'axis', target: 'axis:t', pos: at(f, 100), value: 1, need: 1, owner: 'hq' }, w.time);
    t.axis = [at(f, -60), at(f, 100)];
    t.manual = manual;
    setTask(t, 'forming');
    return t;
  };
  it('waits while the preparation falls, never more than prepMaxS after the body is ready', () => {
    eye();
    battery(5);
    const t = axis(false);
    const p = at(f, 110);
    expect(prepHolds(w, me, t)).toBe(false);
    const r = openMission(w, me, { kind: 'preparation', shape: { a: p, b: p, halfW: 20 }, spots: [p], ref: t.id });
    if (!r.ok) throw new Error(r.reason);
    r.mission.until = w.time + 1000;
    (r.mission as { perGun: number }).perGun = 100;
    t.prepUntil = w.time + 1000;
    stepFire(w, me);
    const t0 = w.time;
    expect(prepHolds(w, me, t)).toBe(true);
    while (prepHolds(w, me, t) && w.time < t0 + 200) w.tick += w.tickHz;
    expect(w.time - t0).toBeLessThanOrEqual(FIRE.prepMaxS + 1);
  });
  it('never waits for a preparation that has no gun, nor holds the player\'s arrow', () => {
    const t = axis(false);
    t.prepUntil = w.time + 45;
    expect(prepHolds(w, me, t)).toBe(false);
    battery(5);
    const a = axis(true);
    a.prepUntil = w.time + 45;
    expect(prepHolds(w, me, a)).toBe(false);
  });
  it('a bridge on a planned way of our own is not shelled', () => {
    const t = axis(false);
    t.route = [at(f, 0, -50), at(f, 0, 50)];
    expect(onOwnRoute(me, at(f, 10, 20))).toBe(true);
    setTask(t, 'done');
    expect(onOwnRoute(me, at(f, 10, 20))).toBe(false);
  });
  it('no HQ round falls by a bridge on a way of our own, and the player may order it', () => {
    const b = w.terrain.bridges.find((x) => !x.gone)!;
    const t = axis(false);
    t.route = [{ x: b.x - 200, z: b.z }, { x: b.x + 200, z: b.z }];
    expect(bridgeOnOwnRoute(w, me, { x: b.x + 5, z: b.z })).toBe(true);
    setTask(t, 'done');
    expect(bridgeOnOwnRoute(w, me, { x: b.x + 5, z: b.z })).toBe(false);
  });
  it('a line across a heading stands across it', () => {
    const s = across({ x: 0, z: 0 }, 0, 120, 20);
    expect(s.a.x).toBeCloseTo(0);
    expect(Math.abs(s.a.z - s.b.z)).toBeCloseTo(120);
  });
});

describe('guns fire only at what is seen (the owner, 2026-12-24)', () => {
  /** A gun of its own aim with an enemy squad in range; one step of its weapon after picking a target. */
  const gun = (id: string, x: number): Unit => { const u = put(id, x); u.setup = 'set'; u.ammo = 1; u.moving = false; return u; };
  const mass = (): Unit[] => { const es = [put('infantry', 100, -10, 1), put('infantry', 100, 0, 1), put('infantry', 100, 10, 1)]; w.spatial.rebuild(w.aliveUnits); return es; };
  const shoot = (u: Unit, s: number): number => { const a = u.ammo; for (let i = 0; i < s * w.tickHz; i++) { w.tick++; updateWeapons(w, u); } return a - u.ammo; };
  it('ships strict: sight now, the memory variant off', () => { expect(EYES).toEqual({ guns: true, memory: false }); });
  for (const [id, x] of [['howitzer', -110], ['mortar', -60]] as const) it(`${id}: no target it does not see, in open mode too, however lately it was seen; one it sees; none again when sight is lost`, () => {
    expect(w.config.infoMode).toBe('open');
    const u = gun(id, x);
    const es = mass();
    w.visibleTo[0].clear();
    for (const e of es) w.lastSeen[0].set(e.id, { tick: w.tick, pos: { ...e.pos } });
    selectTarget(w, u, null);
    expect(u.targetId).toBeNull();
    for (const e of es) w.visibleTo[0].add(e.id);
    selectTarget(w, u, null);
    expect(u.targetId).not.toBeNull();
    expect(shoot(u, 30)).toBeGreaterThan(0);
    // The round in the air flies on; the next one is not fired, though the target is still the gun's.
    const air = w.projectiles.length;
    expect(air).toBeGreaterThan(0);
    w.visibleTo[0].clear();
    expect(shoot(u, 60)).toBe(0);
    expect(w.projectiles.length).toBe(air);
    w.projectiles.length = 0;
  });
  it('the memory variant fires at what was seen a moment ago', () => {
    const u = gun('howitzer', -110);
    const es = mass();
    w.visibleTo[0].clear();
    for (const e of es) w.lastSeen[0].set(e.id, { tick: w.tick, pos: { ...e.pos } });
    OBSERVE_AB.memory = true;
    selectTarget(w, u, null);
    expect(u.targetId).not.toBeNull();
  });
  it('an HQ mission needs eyes on the place, and stops when they are gone; the player\'s barrage does not', () => {
    battery(5);
    const p = at(f, 110);
    const spec = { kind: 'counterBattery', shape: { a: p, b: p, halfW: 10 } } as const;
    expect(openMission(w, me, spec)).toEqual({ ok: false, reason: 'UNSEEN' });
    const o = eye();
    w.spatial.rebuild(w.aliveUnits);
    const r = openMission(w, me, spec);
    if (!r.ok) throw new Error(r.reason);
    for (let i = 0; i < 40 && r.mission.fired === 0; i++) run(1);
    expect(r.mission.fired).toBeGreaterThan(0);
    o.hp = 0;
    run(1);
    const n = r.mission.fired;
    run(20);
    expect(r.mission.fired).toBe(n);
    expect(r.mission.state).not.toBe('firing');
    const m = order(p);
    run(40);
    expect(m.observed).toBe(false);
    expect(m.fired).toBeGreaterThan(0);
  });
});

describe('what is remembered (for planning)', () => {
  it('seen, remembered by posture, then nothing', () => {
    const e = put('infantry', 100, 0, 1);
    e.moving = true;
    w.visibleTo[0].clear();
    w.lastSeen[0].set(e.id, { tick: w.tick, pos: { ...e.pos } });
    expect(knowledgeOf(w, 0, e).quality).toBe('remembered');
    w.tick += (OBSERVE.memoryS + 1) * w.tickHz;
    expect(knowledgeOf(w, 0, e).quality).toBe('none');
    e.moving = false;
    e.setup = 'set';
    expect(knowledgeOf(w, 0, e).quality).toBe('remembered');
    w.visibleTo[0].add(e.id);
    expect(knowledgeOf(w, 0, e).quality).toBe('seen');
  });
});

describe('the tool', () => {
  it('click, drag and Shift+drag', () => {
    const a = { x: 100, z: 100 };
    expect(barrageShape(a, { x: 110, z: 100 }, false)).toEqual({ a, b: a, halfW: FIRE.clickR });
    expect(barrageShape(a, { x: 300, z: 100 }, false).halfW).toBe(FIRE.lineHalfM);
    const box = barrageShape(a, { x: 200, z: 180 }, true);
    expect(box.halfW).toBe(40);
    expect(box.a.z).toBe(140);
    const long = barrageShape(a, { x: 3000, z: 100 }, false);
    expect(dist(long.a, long.b)).toBeLessThanOrEqual(FIRE.maxLineM);
  });
  it('every string is there in both languages', () => {
    const keys = (d: Record<string, string>): string[] => Object.keys(d).sort();
    expect(keys(DRAWN_ZH)).toEqual(keys(DRAWN_EN));
    for (const k of Object.keys(FIRE.kinds)) expect(DRAWN_ZH[`draw.fire.${k}`]).toBeTruthy();
    expect(DISPERSION.howitzer_shell.base).toBeGreaterThan(0);
  });
});
