import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { canEngage } from '../src/sim/combat';
import { buildFrontInfoFor, contactDistance, enemyDistance } from '../src/sim/frontai';
import { rocketReady } from '../src/sim/rounds';
import { createMatch } from '../src/sim/sim';
import { HUNT, hunts, huntStep } from '../src/sim/tankHunt';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { at, clear, openField, run, squad, tick } from './fixtures/firefight';

/** 6.0 a lone tank in a defended town: the defenders know of it, get at it, and do not fire into the houses (contactDistance, fight.crew, combat.flightClear, tankHunt.ts). */
const data = loadGameData();
const f = openField(data);
const w = f.world;
const loaded = (u: Unit): Unit => { u.launcher = true; u.rockets = 2; expect(rocketReady(u)).toBe(true); return u; };
const inTown = (go: () => void, ground = Ground.Town): void => {
  const t = w.terrain as { groundAt: (x: number, z: number) => Ground };
  const was = t.groundAt;
  t.groundAt = () => ground;
  try { go(); } finally { t.groundAt = was; }
};
/** A tank that stays where it is. */
const tankAt = (x: number, z = 0): Unit => { const t = squad(f, 1, 'medium_tank', at(f, x, z)); t.manual = { type: 'hold', pos: { ...t.pos } }; return t; };

describe('a lone tank in a defended town', () => {
  it('an enemy who has broken in is contact, although the ground round him is still ours', () => {
    const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1, mapSize: 'medium' });
    const home = m.world.hqPos(0);
    const p = { x: home.x + 60, z: home.z };
    m.front.update(2);
    const before = buildFrontInfoFor(m.world, m.front, 0);
    m.world.frontInfo[0] = before;
    const far = enemyDistance(m.world, 0, p);
    expect(far).toBeGreaterThan(400);
    expect(contactDistance(m.world, 0, p)).toBeLessThanOrEqual(far);
    m.world.spawnUnit(1, 'medium_tank', p);
    m.world.frontInfo[0] = buildFrontInfoFor(m.world, m.front, 0);
    expect(enemyDistance(m.world, 0, p)).toBe(far);
    expect(contactDistance(m.world, 0, p)).toBe(0);
  });

  it('in fog only an enemy the side sees counts, never one that is merely there', () => {
    const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'fog', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1, mapSize: 'medium' });
    const home = m.world.hqPos(0);
    const p = { x: home.x + 60, z: home.z };
    m.front.update(2);
    const t = m.world.spawnUnit(1, 'medium_tank', p);
    m.world.visibleTo[0].delete(t.id);
    m.world.frontInfo[0] = buildFrontInfoFor(m.world, m.front, 0);
    expect(contactDistance(m.world, 0, p)).toBe(enemyDistance(m.world, 0, p));
    m.world.visibleTo[0].add(t.id);
    m.world.frontInfo[0] = buildFrontInfoFor(m.world, m.front, 0);
    expect(contactDistance(m.world, 0, p)).toBe(0);
  });

  it('an anti-tank gun on its way to another place stops for a tank in its sights, not for foot troops', () => {
    const go = (foe: string): { gun: Unit; foe: Unit } => {
      clear(f);
      const gun = squad(f, 0, 'at_gun', at(f, -60));
      Object.assign(gun.order6!, { purpose: 'move', area: { a: at(f, -60, 50), b: at(f, -60, 50), depthM: 10 } });
      const e = squad(f, 1, foe, at(f, 60));
      e.manual = { type: 'hold', pos: { ...e.pos } };
      e.ammo = 0; // (it shoots at nobody: a gun that is hit fights anyway)
      return { gun, foe: e };
    };
    const a = go('medium_tank');
    run(f, 30, () => a.foe.hp < a.foe.def.maxHp);
    expect([a.foe.hp < a.foe.def.maxHp, a.gun.setup]).toEqual([true, 'set']);
    const b = go('infantry');
    run(f, 8);
    expect(b.gun.act6?.p.by).toBe('march.leg');
  });

  it('no flat round is fired at a man behind the corner of a house that the sight line steps over', () => {
    clear(f);
    const gun = squad(f, 0, 'at_gun', at(f, -50));
    const tank = tankAt(50);
    gun.setup = 'set';
    tick(f);
    expect(canEngage(w, gun, gun.primary!, tank)).toBeNull();
    const t = w.terrain as { buildingH: (x: number, z: number) => number };
    const was = t.buildingH;
    // (a wall 2 m thick between two samples of terrain.los, 4 m apart)
    t.buildingH = (x) => (Math.abs(x - at(f, 0).x) < 1 ? 8 : 0);
    try {
      expect(w.terrain.los(gun.pos.x, gun.y + 1.3, gun.pos.z, tank.pos.x, tank.y + 1.5, tank.pos.z)).toBe(true);
      expect(canEngage(w, gun, gun.primary!, tank)).toBe('NO_LOS');
    } finally { t.buildingH = was; }
  });

  it('the nearest loaded squads go after it in a town; not in the open, not with more infantry by it than they are, not on an order to leave', () => {
    clear(f);
    const tank = tankAt(100);
    const us = Array.from({ length: HUNT.squads + 2 }, (_, i) => loaded(squad(f, 0, 'infantry', at(f, -60 - i * 6, (i % 3) * 20 - 20))));
    const none = squad(f, 0, 'infantry', at(f, -50));
    w.spatial.rebuild(w.aliveUnits);
    const field = loaded(squad(f, 0, 'infantry', at(f, 0)));
    w.spatial.rebuild(w.aliveUnits);
    expect([hunts(w, field, tank), huntStep(w, field, tank)]).toEqual([true, null]); // (no town or wood to fire from)
    field.hp = 0;
    inTown(() => {
      expect(us.map((u) => hunts(w, u, tank))).toEqual(us.map((_, i) => i < HUNT.squads));
      expect(hunts(w, none, tank)).toBe(false);
      us[1].order6!.purpose = 'withdraw';
      run(f, 2);
      expect(us.map((u) => u.act6?.p.by === 'fight.hunt')).toEqual(us.map((_, i) => i < HUNT.squads && i !== 1));
      const escort = squad(f, 1, 'infantry', at(f, 100, 30));
      w.spatial.rebuild(w.aliveUnits);
      expect(hunts(w, us[0], tank)).toBe(true); // (one squad beside it does not keep off a platoon)
      for (const u of [...us.slice(1), none]) u.hp = 0;
      w.spatial.rebuild(w.aliveUnits);
      expect(hunts(w, us[0], tank)).toBe(false); // (it keeps off one that is alone)
      escort.hp = 0;
    });
  });

  it('they kill it, or leave it a wreck, within a minute and a half', () => {
    clear(f);
    const tank = tankAt(60);
    for (let i = 0; i < 4; i++) loaded(squad(f, 0, 'infantry', at(f, -60, i * 20 - 30)));
    inTown(() => run(f, 90, () => tank.hp <= tank.def.maxHp * 0.3));
    expect(tank.hp).toBeLessThanOrEqual(tank.def.maxHp * 0.3);
  });
});
