import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ARMOUR_FACING_AB, dangersTo } from '../src/sim/armourFacing';
import { closeDefence, stepAssault, throwScale } from '../src/sim/closeAssault';
import { updateWeapons } from '../src/sim/combat';
import { CommandBus } from '../src/sim/commands';
import { convoySecond } from '../src/sim/convoy';
import { fetching, fetchRockets, inAmbush, issueLauncher, launcherSecond, ROCKET, rocketFire, rocketTarget } from '../src/sim/rocketTeam';
import { fillRounds, giveRounds, packRounds, ROUNDS, ROUNDS_AB, roundsMax, roundsNeed, spendRound, unpackRounds } from '../src/sim/rounds';
import { drawSecond, placeById } from '../src/sim/settlements';
import { createMatch, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { climb } from '../src/sim/squadLadder';
import { mindOf } from '../src/sim/squadMind';
import { ASSAULT } from '../src/sim/squadTable';
import { antiTankAt } from '../src/sim/tacticsSense';
import { takeGiven, tallyOf } from '../src/sim/supplyDumps';
import type { Unit } from '../src/sim/types';
import { kitFire } from '../src/sim/upgradekit';
import { transfer } from '../src/sim/unitIntent';
import { refit, UPG } from '../src/sim/upgradestats';
import { headingTo } from '../src/sim/vec';
import { at, clear, openField, setFront, squad, tick, work } from './fixtures/firefight';

/** 6.0 stage E steps 1 and 4 (docs/STAGE_E_SPEC.md 1-3): round counters, grenades, rocket launchers. */
const data = loadGameData();
const f = openField(data);
const w = f.world;
const AB = { ...ROUNDS_AB };
beforeEach(() => clear(f));
afterEach(() => { Object.assign(ROUNDS_AB, AB); });

const put = (id: string, x: number, z = 0, owner: 0 | 1 = 0): Unit => squad(f, owner, id, at(f, x, z));
const known = (): void => { w.spatial.rebuild(w.aliveUnits); };
const settle = (): void => { for (const g of w.deferred) g(); w.deferred.length = 0; };
/** A rifle squad with a loaded launcher. */
const carrier = (x: number, z = 0, owner: 0 | 1 = 0): Unit => {
  const u = put('infantry', x, z, owner);
  u.launcher = true;
  fillRounds(u);
  return u;
};
const pass = (s: number): void => { w.tick += Math.round(s * w.tickHz); };

describe('round counters', () => {
  it('squads carry grenades, crews and vehicles none; rockets only with a launcher; the magazine is not touched', () => {
    const u = put('infantry', 0);
    expect([u.nades, u.rockets, roundsMax(u, 'rockets')]).toEqual([6, 0, 0]);
    expect(put('engineer', 10).nades).toBe(4);
    for (const id of ['mg', 'at_gun', 'medium_tank', 'commander', 'supply_truck']) expect(put(id, 20).nades).toBe(0);
    const c = carrier(30);
    expect(c.rockets).toBe(2);
    expect(spendRound(c, 'rockets') && spendRound(c, 'rockets')).toBe(true);
    expect(spendRound(c, 'rockets')).toBe(false);
    expect(c.ammo).toBe(1);
  });
  it('a truck hands out grenades only, a town both; each pays its supply, and two trucks do not make it faster', () => {
    const u = carrier(0);
    fillRounds(u, false);
    expect(roundsNeed(u, 'truck', 'rockets')).toBe(0);
    let sp = 0;
    for (let s = 0; s < 20; s++) { sp += giveRounds(w, u, 'truck', 10); expect(giveRounds(w, u, 'truck', 10)).toBe(0); pass(1); }
    expect([u.nades, u.rockets]).toEqual([6, 0]);
    expect(sp).toBeCloseTo(6 * ROUNDS.grenades.sp, 9);
    sp = 0;
    let n = 0;
    while (u.rockets < 2 && n < 60) { sp += giveRounds(w, u, 'town', 10); pass(1); n++; }
    expect(n).toBeGreaterThanOrEqual(19);
    expect(n).toBeLessThanOrEqual(21);
    expect(sp).toBeCloseTo(2 * ROUNDS.rockets.sp, 9);
    u.rockets = 0;
    for (let s = 0; s < 30; s++) { expect(giveRounds(w, u, 'town', 0)).toBe(0); pass(1); }
    expect(u.rockets).toBe(0);
    n = 0;
    while (u.rockets < 1 && n < 60) { expect(giveRounds(w, u, 'town', 0.075)).toBeCloseTo(0.075, 9); pass(1); n++; } // (half its rate: twice as long)
    expect(n).toBe(20);
  });
  it('a truck fills magazines first and grenades from what is left; both are cargo handed over, only ammunition is told to the mission', () => {
    const rich = put('infantry', 10);
    const poor = put('infantry', -10);
    rich.nades = 0;
    poor.nades = 0;
    poor.ammo = 0.2;
    const t = put('supply_truck', 0);
    const hand = (cargo: number): number => { t.truckState = 'unload'; t.cargo = cargo; w.spatial.rebuild(w.aliveUnits); convoySecond(w, w.factions[0]); pass(1); return cargo - t.cargo; };
    const scant = 0.01;
    expect(hand(scant)).toBeCloseTo(scant, 9);
    expect([rich.nades, poor.nades]).toEqual([0, 0]);
    expect(poor.ammo).toBeGreaterThan(0.2);
    takeGiven(rich);
    const before = tallyOf(w, 0).delivered;
    let sum = 0;
    for (let i = 0; i < 20; i++) sum += hand(20);
    expect([rich.nades, poor.nades]).toEqual([6, 6]);
    expect(takeGiven(rich)).toBe(0);
    expect(tallyOf(w, 0).delivered - before).toBeCloseTo(sum, 6);
    expect(rich.ammo).toBe(1);
  });
  it('the counters fit the packed record and come back whole', () => {
    const u = carrier(0);
    for (const [n, r, l, h] of [[0, 0, false, false], [6, 2, true, true], [15, 15, true, false], [3, 0, false, true]] as const) {
      Object.assign(u, { nades: n, rockets: r, launcher: l, holdRockets: h });
      const v = packRounds(u);
      Object.assign(u, { nades: 9, rockets: 9, launcher: !l, holdRockets: !h });
      unpackRounds(u, v);
      expect([u.nades, u.rockets, u.launcher, u.holdRockets]).toEqual([n, r, l, h]);
    }
  });
});

describe('worker and main thread', () => {
  it('the mirror world has the same rounds, and every other field of the wider record in its place', () => {
    const cfg = { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 } as const;
    const a = createMatch(data, cfg);
    const b = createMatch(data, cfg);
    const squads = a.world.aliveUnits.filter((x) => x.def.id === 'infantry');
    squads.forEach((u, i) => { u.nades = i % 7; u.launcher = i % 3 === 0; u.rockets = u.launcher ? i % 2 + 1 : 0; u.holdRockets = i % 6 === 0; u.frontageM = 40 + i; u.frontDir = 0.1 * i; });
    const c = newCursor();
    applySnapshot(b, makeSnapshot(a, c, 0), 0);
    for (const u of a.world.aliveUnits) {
      const m = b.world.units.get(u.id)!;
      expect([m.owner, m.def.id, m.pos.x, m.pos.z, m.hp, m.ammo, m.nades, m.rockets, m.launcher, m.holdRockets, m.frontageM, m.targetId])
        .toEqual([u.owner, u.def.id, u.pos.x, u.pos.z, u.hp, u.ammo, u.nades, u.rockets, u.launcher, u.holdRockets, u.frontageM, u.targetId]);
    }
    expect(squads.length).toBeGreaterThan(2);
  });
  it('the player holds and frees the launcher; only his own squads', () => {
    const m: Match = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
    const mine = m.world.aliveUnits.find((x) => x.owner === 0 && x.def.id === 'infantry')!;
    const his = m.world.aliveUnits.find((x) => x.owner === 1 && x.def.id === 'infantry')!;
    mine.launcher = his.launcher = true;
    const got: boolean[] = [];
    const bus = new CommandBus();
    bus.onResult = (_, out) => { got.push(out.ok); };
    bus.issue(m, 0, { type: 'holdRockets', unitIds: [mine.id, his.id], on: true });
    bus.issue(m, 0, { type: 'holdRockets', unitIds: [his.id], on: true });
    bus.flush(m);
    expect(got).toEqual([true, false]);
    expect([mine.holdRockets, his.holdRockets, mine.manual]).toEqual([true, false, null]);
    bus.issue(m, 0, { type: 'holdRockets', unitIds: [mine.id], on: false });
    bus.flush(m);
    expect(mine.holdRockets).toBe(false);
  });
});

describe('grenades', () => {
  const pinned = (x: number): Unit => {
    const t = put('infantry', x, 0, 1);
    t.moraleState = 'pinned';
    t.suppression = 90;
    return t;
  };
  it('a throw of the assault uses one grenade and no ammunition, from 28 m; weaker far out', () => {
    const u = put('infantry', 0);
    const t = pinned(26);
    known();
    expect(stepAssault(w, u, t)).toBe('throw');
    settle();
    expect([u.nades, u.ammo]).toEqual([5, 1]);
    expect(t.hp).toBeLessThan(t.def.maxHp);
    expect([throwScale(ASSAULT.fullM), throwScale(ASSAULT.throwM)]).toEqual([1, ASSAULT.farShare]);
  });
  it('with none left it closes in and fights with its rifles; own men beside the target hold the throw', () => {
    const u = put('infantry', 0);
    const t = pinned(26);
    const mate = put('infantry', 20);
    known();
    expect(stepAssault(w, u, t)).toBe('throw');
    settle();
    expect(u.nades).toBe(6);
    mate.hp = 0;
    u.nades = 0;
    expect(stepAssault(w, u, t)).toBe('run');
    settle();
    expect(t.hp).toBe(t.def.maxHp);
  });
  it('a squad in position throws at men coming at it, not at far or steady ones, and keeps its last two for the very near', () => {
    const d = put('infantry', 0);
    const a = put('infantry', 25, 0, 1);
    const look = (): number => { mindOf(d).lastContact = w.time; const n = d.nades; closeDefence(w, d); settle(); pass(6); return n - d.nades; };
    known();
    expect(look()).toBe(0);
    a.combat = 'assault';
    expect(look()).toBe(1);
    d.nades = ASSAULT.defenceKeep;
    expect(look()).toBe(0);
    a.pos.x = d.pos.x + 12;
    known();
    expect(look()).toBe(1);
    ROUNDS_AB.closeDefence = false;
    expect(look()).toBe(0);
  });
  it('anti-tank grenades stay a researched item, and each throw is one of the squad\'s grenades', () => {
    const u = put('infantry', 0);
    put('light_tank', 20, 0, 1);
    known();
    kitFire(w, u);
    expect(u.nades).toBe(6);
    refit(w, u, UPG.ap_grenades);
    kitFire(w, u);
    expect([u.nades, u.ammo]).toEqual([5, 1]);
    u.nades = 0;
    u.upgNadeAt = 0;
    kitFire(w, u);
    expect(w.deferred.length).toBe(1);
    settle();
  });
});

describe('rocket launchers', () => {
  const facing = (id: string, x: number, deg: number): Unit => {
    const t = put(id, x, 0, 1);
    t.heading = headingTo(t.pos, at(f, 0)) + (deg * Math.PI) / 180;
    return t;
  };
  it('fires at a side or rear it can defeat, at a front only from near, never at a heavy front, and only at vehicles', () => {
    const u = carrier(0);
    const shot = (id: string, x: number, deg: number): boolean => {
      const t = facing(id, x, deg);
      known();
      const r = rocketTarget(w, u) === t;
      t.hp = 0;
      w.removeDead();
      return r;
    };
    expect(shot('medium_tank', 60, 90)).toBe(true);
    expect(shot('medium_tank', 60, 180)).toBe(true);
    expect(shot('medium_tank', 60, 0)).toBe(false);
    expect(shot('medium_tank', 30, 0)).toBe(true);
    expect(shot('heavy_tank', 25, 0)).toBe(false);
    expect(shot('heavy_tank', 40, 180)).toBe(true);
    expect(shot('medium_tank', 90, 90)).toBe(false);
    expect(shot('infantry', 30, 0)).toBe(false);
  });
  it('a shot is a projectile with its own weapon id, costs a round and no ammunition, and shows the squad; held or moving it keeps it', () => {
    const u = carrier(0);
    const t = facing('medium_tank', 50, 90);
    known();
    u.holdRockets = true;
    rocketFire(w, u);
    u.holdRockets = false;
    u.moving = true;
    rocketFire(w, u);
    expect([u.rockets, w.projectiles.length]).toEqual([2, 0]);
    u.moving = false;
    updateWeapons(w, u);
    expect([u.rockets, u.ammo, u.lastFiredAt]).toEqual([1, 1, w.time]);
    expect([w.projectiles.length, w.projectiles[0].weapon?.id, w.projectiles[0].targetId]).toEqual([1, 'rocket_launcher', t.id]);
    // one man fires: the squad's losses do not weaken the rocket
    u.hp = u.def.maxHp * 0.5;
    pass(9);
    rocketFire(w, u);
    expect(w.projectiles[1].damage).toBe(w.projectiles[0].damage);
    pass(9);
    rocketFire(w, u);
    expect(w.projectiles.length).toBe(2);
  });
  it('no more than two fire at one tank at once; not through a friendly hull', () => {
    const us = [-20, 0, 20].map((z) => carrier(0, z));
    facing('medium_tank', 45, 90);
    known();
    for (const u of us) rocketFire(w, u);
    expect(w.projectiles.length).toBe(2);
    clear(f);
    const u = carrier(0);
    facing('medium_tank', 60, 90);
    put('light_tank', 30);
    known();
    rocketFire(w, u);
    expect(w.projectiles.length).toBe(0);
  });
  it('the tank turns to it, and it counts as anti-tank as far as it reaches; without a rocket it does not; the enemy knows of the launcher once seen, not of its rockets or the hold', () => {
    const u = carrier(0);
    const t = facing('medium_tank', 60, 90);
    known();
    expect(ARMOUR_FACING_AB.face).toBe(true);
    w.visibleTo[1].clear();
    expect(dangersTo(w, t).length).toBe(0);
    w.visibleTo[1].add(u.id);
    expect(dangersTo(w, t).length).toBe(1);
    w.visibleTo[1].clear();
    u.holdRockets = true;
    expect(dangersTo(w, t).length).toBe(1);
    u.holdRockets = false;
    expect(dangersTo(w, t).map((d) => d.w.id)).toEqual(['rocket_launcher']);
    expect([antiTankAt(w, u, 60), antiTankAt(w, u, 120)]).toEqual([true, false]);
    u.rockets = 0;
    expect(dangersTo(w, t).length).toBe(1);
    u.launcher = false;
    expect(dangersTo(w, t).length).toBe(0);
    u.launcher = true;
    expect(antiTankAt(w, u, 60)).toBe(false);
  });
  it('a squad with a rocket stays and lies in ambush in its trench; one without falls back on its old rule', () => {
    const s = setFront(f, 0, { targetPos: at(f, 0), slots: {} });
    work(f, 0, 'trench', at(f, 0), 0, 14);
    const u = carrier(0);
    const tank = facing('heavy_tank', 100, 0);
    tank.thinkAt = Infinity;
    tank.primary = null; tank.secondary = null; // (it only stands there: nobody is shot at)
    const run = { primary: data.weapons.get('heavy_cannon')! };
    for (let i = 0; i < 40; i++) tick(f);
    expect(u.pos.x).toBeCloseTo(at(f, 0).x, 0);
    tank.primary = run.primary;
    w.spatial.rebuild(w.aliveUnits);
    expect(inAmbush(w, u, tank, false)).toBe(true);
    expect(climb(w, u, s)).not.toBe('beatenOff');
    expect(u.moving).toBe(false);
    expect(inAmbush(w, u, tank, true)).toBe(false);
    pass(ROCKET.ambushMaxS + 1);
    expect(inAmbush(w, u, tank, false)).toBe(false);
  });
  it('one rifle squad in three gets one, from 240 s on, at an own stock; half of them against armour; lost with the squad', () => {
    const us = Array.from({ length: 9 }, (_, i) => put('infantry', -50 + i * 8));
    const give = (): number => { launcherSecond(w); for (const u of us) issueLauncher(w, u); return us.filter((u) => u.launcher).length; };
    known();
    expect(give()).toBe(3);
    expect(give()).toBe(3);
    for (let i = 0; i < 3; i++) put('medium_tank', 100, i * 10, 1);
    known();
    expect(give()).toBe(4);
    const c = us.find((u) => u.launcher)!;
    c.hp = c.def.maxHp * 0.2;
    launcherSecond(w);
    expect(c.launcher).toBe(false);
    const early = w.tick;
    w.tick = Math.round((ROCKET.unlockS - 10) * w.tickHz);
    for (const u of us) u.launcher = false;
    expect(give()).toBe(0);
    w.tick = early;
  });
  it('a town fills the launcher it issues; a squad in reserve with none left walks back for rockets, one in a mission or fight does not', () => {
    const cap = placeById(w, 'cap:0')!;
    cap.stock = 200;
    const u = w.spawnUnit(0, 'infantry', { ...cap.pos }, w.factions[0].fronts[0].id);
    for (let i = 0; i < 2; i++) w.spawnUnit(0, 'infantry', { ...cap.pos }, u.frontId);
    known();
    const before = cap.stock;
    for (let s = 0; s < 25; s++) { drawSecond(w); pass(1); }
    const c = w.aliveUnits.find((x) => x.launcher)!;
    expect(c.rockets).toBe(2);
    expect(before - cap.stock).toBeGreaterThanOrEqual(2 * ROUNDS.rockets.sp);
    c.rockets = 0;
    c.pos.x = cap.pos.x + 300 * (cap.pos.x < w.terrain.width / 2 ? 1 : -1);
    let went = 0;
    const go = (): void => { went++; };
    c.intent = { owner: 'sector' } as Unit['intent'];
    expect(fetchRockets(w, c, go, go)).toBe(false);
    c.intent = undefined;
    pass(ROCKET.fetchRetryS + 1);
    expect(fetchRockets(w, c, go, go)).toBe(true);
    expect([went, c.status]).toEqual([1, 'status.fetchRockets']);
    c.rockets = 2;
    expect(fetchRockets(w, c, go, go)).toBe(false);
  });
  it('on a focus order it goes near enough for the rocket; without one it stops at rifle range', () => {
    for (const rockets of [1, 0]) {
      clear(f);
      const u = carrier(0);
      u.rockets = rockets;
      const t = facing('medium_tank', 110, 0);
      t.primary = null; t.secondary = null; t.thinkAt = Infinity;
      u.manual = { type: 'focus', targetId: t.id, startedAt: w.time };
      const reach = 0.9 * (rockets ? data.weapons.get('rocket_launcher')!.range : u.primary!.range);
      u.holdRockets = false;
      let near = Infinity;
      for (let i = 0; i < 20 * 25 && t.hp > 0 && (!rockets || u.rockets > 0); i++) { tick(f); near = Math.min(near, Math.hypot(t.pos.x - u.pos.x, t.pos.z - u.pos.z)); }
      expect(near).toBeLessThanOrEqual(reach + 1);
      if (!rockets) expect(near).toBeGreaterThan(reach - 12);
    }
  });
  it('lying in ambush for a tank it does not throw at men 25 m off, only at those upon it', () => {
    work(f, 0, 'trench', at(f, 0), 0, 14);
    const u = carrier(0);
    u.nades = 6;
    const tank = facing('heavy_tank', 100, 0);
    const foe = put('infantry', 25, 0, 1);
    foe.combat = 'assault';
    known();
    mindOf(u).lastContact = w.time;
    u.fortId = null;
    for (let i = 0; i < 40; i++) { tick(f); foe.pos.x = at(f, 25).x; tank.primary = null; }
    const lay = inAmbush(w, u, tank, false);
    expect(lay).toBe(true);
    mindOf(u).lastContact = w.time;
    const n = u.nades;
    pass(1);
    inAmbush(w, u, tank, false);
    mindOf(u).lastContact = w.time;
    foe.combat = 'assault'; foe.hp = foe.def.maxHp;
    known();
    closeDefence(w, u);
    expect(u.nades).toBe(n);
    pass(3);
    mindOf(u).lastContact = w.time;
    closeDefence(w, u);
    expect(u.nades).toBeLessThan(n);
  });
  it('a sector squad above the screen fetches rockets and is released through the door; one of the screen stays', () => {
    const cap = placeById(w, 'cap:0')!;
    cap.stock = 200;
    const p = { x: cap.pos.x + 300 * (cap.pos.x < w.terrain.width / 2 ? 1 : -1), z: cap.pos.z };
    const mk = (): Unit => {
      const u = w.spawnUnit(0, 'infantry', { ...p }, w.factions[0].fronts[0].id);
      u.opRole = 'line'; u.ammo = 1;
      transfer(u, { owner: 'sector', missionId: 77, goal: p, stance: 'hold' }, 'sector');
      return u;
    };
    const [c, mate] = [mk(), mk()];
    c.launcher = true;
    const old = w.factions[0].command.sectors;
    const sector = { taskId: 77, required: 2 };
    w.factions[0].command.sectors = { list: [sector] } as unknown as typeof old;
    known();
    let went = 0;
    const go = (): void => { went++; };
    expect(fetchRockets(w, c, go, go)).toBe(false);
    expect(c.intent?.owner).toBe('sector');
    sector.required = 1;
    pass(ROCKET.fetchRetryS + 1);
    expect(fetchRockets(w, c, go, go)).toBe(true);
    expect([went, c.intent, fetching(w, c), mate.intent?.owner]).toEqual([1, undefined, true, 'sector']);
    expect(fetchRockets(w, c, go, go)).toBe(true); // goes on without an intent
    w.factions[0].command.sectors = old;
  });
});
