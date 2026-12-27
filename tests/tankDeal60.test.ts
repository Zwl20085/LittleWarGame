import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { BattleGroup, UnitPurpose } from '../src/sim/groups/contracts';
import { worldView } from '../src/sim/groups/groupExec';
import { dealTanks, inHand, namedFor } from '../src/sim/groups/tankDeal';
import { chanceFrom } from '../src/sim/armourFacing';
import { gunStep } from '../src/sim/tankHunt';
import type { Unit } from '../src/sim/types';
import { at, clear, openField, run, squad } from './fixtures/firefight';

/** 6.0 a known tank is the business of the group: it names who deals with it, and the foot waits for the gun and goes on under its fire (groups/tankDeal.ts). */
const f = openField(loadGameData());
const w = f.world;
const asGroup = (us: Unit[], purpose: UnitPurpose): BattleGroup => {
  for (const u of us) Object.assign(u.order6!, { groupId: 77, purpose });
  return { id: 77, owner: 0, members: us.map((u) => u.id), task: { id: 1, kind: 'move', area: { a: at(f, 60), b: at(f, 60), depthM: 60 } } } as unknown as BattleGroup;
};
/** It stands and shoots at nobody. */
const tankAt = (x: number, z = 0): Unit => { const t = squad(f, 1, 'medium_tank', at(f, x, z)); t.manual = { type: 'hold', pos: { ...t.pos } }; return t; };
const deal = (g: BattleGroup): void => { w.spatial.rebuild(w.aliveUnits); w.factions[0].groups = { ...w.factions[0].groups, list: [g] } as never; dealTanks(w, 0, [g]); };

describe('a tank before a battle group', () => {
  it('nobody can deal with it: no names, the foot is not told to go on', () => {
    clear(f);
    const us = [0, 1, 2, 3, 4, 5].map((i) => squad(f, 0, 'infantry', at(f, -60, i * 15 - 40)));
    const tank = tankAt(40);
    const g = asGroup(us, 'move');
    deal(g);
    expect(g.tanks).toEqual([{ id: tank.id, by: [], bears: false, odds: true }]);
    expect(us.some((u) => inHand(g, u, tank.id))).toBe(false);
  });

  it('a gun that does not reach it yet is named and the foot waits; under its fire the foot goes on; against the odds it does not', () => {
    clear(f);
    const us = [0, 1, 2, 3, 4, 5].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 15 - 40)));
    const gun = squad(f, 0, 'at_gun', at(f, -110));
    const tank = tankAt(110);
    const g = asGroup([...us, gun], 'move');
    deal(g);
    expect(g.tanks).toEqual([{ id: tank.id, by: [gun.id], bears: false, odds: true }]);
    expect([namedFor(w, gun)?.id, inHand(g, us[0], tank.id)]).toEqual([tank.id, false]);
    // (an assault on its objective goes on with a gun named: guns and squads go in together)
    us[1].order6!.purpose = 'take';
    expect(inHand(g, us[1], tank.id)).toBe(true);
    gun.pos.x = at(f, -60).x; gun.pos.z = at(f, -60).z;
    gun.setup = 'set';
    deal(g);
    expect([g.tanks![0].bears, namedFor(w, gun), inHand(g, us[0], tank.id)]).toEqual([true, null, true]);
    for (let i = 0; i < 6; i++) tankAt(115, i * 12 - 30);
    deal(g);
    expect(g.tanks!.map((t) => t.odds)).toEqual(g.tanks!.map(() => false));
    expect(inHand(g, us[0], tank.id)).toBe(false);
  });

  it('the base of fire goes up without the gun that is on its way to the tank, and counts it again once it is set up', () => {
    clear(f);
    const gun = squad(f, 0, 'at_gun', at(f, -110));
    tankAt(110).ammo = 0;
    const g = asGroup([squad(f, 0, 'infantry', at(f, 0)), gun], 'hold');
    deal(g);
    w.factions[0].groups = { ...w.factions[0].groups, list: [g] } as never;
    run(f, 2);
    expect([gun.act6?.p.by, worldView(w).member(gun.id)?.away]).toEqual(['fight.tankGun', true]);
    gun.setup = 'set';
    expect(worldView(w).member(gun.id)?.away).toBe(false);
  });

  it('it keeps the tank in hand while the gun lives and the tank is in reach, and no longer', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, -20, i * 15 - 30)));
    const gun = squad(f, 0, 'at_gun', at(f, -60));
    gun.setup = 'set';
    const tank = tankAt(80);
    const g = asGroup([...us, gun], 'move');
    deal(g);
    expect(g.tanks![0].bears).toBe(true);
    gun.setup = 'packing'; // (it does not have it under fire at this moment)
    deal(g);
    expect(g.tanks![0].bears).toBe(true);
    gun.hp = 0;
    deal(g);
    expect([g.tanks![0].bears, g.tanks![0].by]).toEqual([false, []]);
    tank.pos.x = at(f, 118).x + 200;
    deal(g);
    expect(g.tanks).toBeUndefined();
  });

  it('a gun it waits for drives up behind its truck until an enemy can fire at it, and is there in time', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, -40, i * 15 - 30)));
    const gun = squad(f, 0, 'at_gun', at(f, -118));
    const tank = tankAt(115);
    tank.ammo = 0;
    gun.setup = 'packed';
    const g = asGroup([...us, gun], 'move');
    w.factions[0].groups = { ...w.factions[0].groups, list: [g] } as never;
    let rode = false;
    const t = run(f, 60, () => { deal(g); return g.tanks?.[0]?.bears === true; }, () => { rode ||= gun.mounted; });
    expect([g.tanks?.[0]?.bears, rode]).toEqual([true, true]);
    expect(t).toBeLessThan(40);
  });

  /** Several groups of the side, told together as in the order tick. */
  const all = (...gs: BattleGroup[]): void => { w.spatial.rebuild(w.aliveUnits); w.factions[0].groups = { ...w.factions[0].groups, list: gs } as never; dealTanks(w, 0, gs); };
  const other = (id: number, us: Unit[], purpose: UnitPurpose): BattleGroup => { const g = asGroup(us, purpose); g.id = id; for (const u of us) u.order6!.groupId = id; return g; };

  it('a tank that has gone to a place against a tank leaves it when the player tells it to march', () => {
    clear(f);
    const foot = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 30 - 45)));
    const mine = squad(f, 0, 'medium_tank', at(f, -130));
    tankAt(110).ammo = 0;
    const g = asGroup([mine], 'hold');
    const h = other(78, foot, 'hold');
    all(g, h);
    expect(namedFor(w, mine)).not.toBeNull();
    run(f, 20, () => mine.act6?.p.by === 'fight.tankGun', () => all(g, h));
    expect(mine.act6?.p.by).toBe('fight.tankGun');
    const from = { ...mine.pos };
    const far = at(f, -330);
    Object.assign(g.task!, { byPlayer: true, area: { a: far, b: far, depthM: 60 } });
    mine.order6 = { ...mine.order6!, purpose: 'move', area: { a: far, b: far, depthM: 60 }, revision: mine.order6!.revision + 1 };
    run(f, 20, () => false, () => all(g, h));
    expect(mine.act6?.p.by).not.toBe('fight.tankGun');
    expect(Math.hypot(mine.pos.x - from.x, mine.pos.z - from.z)).toBeGreaterThan(40);
  });

  it('a gun goes for one tank and stays with it; each tank gets a gun before one gets a second', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 30 - 45)));
    const guns = [-40, 40].map((z) => squad(f, 0, 'at_gun', at(f, -115, z)));
    const tanks = [-60, 60].map((z) => tankAt(110, z));
    const g = asGroup([...us, ...guns], 'move');
    const h = other(78, [squad(f, 0, 'infantry', at(f, 5))], 'move');
    all(g, h);
    expect(guns.map((x) => namedFor(w, x)?.id)).toEqual(tanks.map((t) => t.id));
    for (const x of [g, h]) expect(x.tanks!.map((d) => d.by)).toEqual(guns.map((x2) => [x2.id])); // (both groups count on the same guns)
    // (now each gun has the other tank nearer)
    [guns[0].pos.z, guns[1].pos.z] = [guns[1].pos.z, guns[0].pos.z];
    all(g, h);
    expect(guns.map((x) => namedFor(w, x)?.id)).toEqual(tanks.map((t) => t.id));
  });

  it('a group without a gun is helped by a free one of its neighbour, which goes there and fires; not by one that marches or is far away', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 15 - 30)));
    const gun = squad(f, 0, 'at_gun', at(f, -115, 30));
    const tank = tankAt(110);
    tank.ammo = 0;
    const g = asGroup(us, 'move');
    const h = other(78, [gun], 'move');
    all(g, h);
    expect(g.tanks![0].by).toEqual([]);
    gun.order6!.purpose = 'denyArmour';
    gun.manual = { type: 'hold', pos: { ...gun.pos } }; // (the player's own order goes first)
    all(g, h);
    expect(g.tanks![0].by).toEqual([]);
    gun.manual = null;
    all(g, h);
    expect(g.tanks![0].by).toEqual([gun.id]);
    run(f, 60, () => { all(g, h); return g.tanks?.[0]?.bears === true; });
    expect([g.tanks?.[0]?.bears, g.tanks?.[0]?.by]).toEqual([true, [gun.id]]);
  });

  it('a gun of its own that the player commands is not named: his order goes first', () => {
    clear(f);
    const gun = squad(f, 0, 'at_gun', at(f, -110));
    const tank = tankAt(110);
    const g = asGroup([squad(f, 0, 'infantry', at(f, 0)), gun], 'hold');
    gun.manual = { type: 'hold', pos: { ...gun.pos } };
    deal(g);
    expect([g.tanks![0].by, namedFor(w, gun)]).toEqual([[], null]);
    gun.manual = null;
    deal(g);
    expect([g.tanks![0].by, namedFor(w, gun)?.id]).toEqual([[gun.id], tank.id]);
  });

  it('raiders at home are not sent after a tank for the group beside them', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 15 - 30)));
    const light = [0, 1, 2].map((i) => squad(f, 0, 'light_tank', at(f, -118, i * 15 - 30)));
    const foe = squad(f, 1, 'light_tank', at(f, 110));
    foe.manual = { type: 'hold', pos: { ...foe.pos } };
    const g = asGroup(us, 'move');
    const h = other(78, light, 'standBy');
    all(g, h);
    expect(g.tanks![0].by.length).toBeGreaterThan(0);
    delete g.tanks;
    (h as { kind: string }).kind = 'raiders';
    all(g, h);
    expect(g.tanks![0].by).toEqual([]);
  });

  it('a tank of ours that has it in its sights counts as having it under fire (nothing to set up)', () => {
    clear(f);
    const us = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 15 - 20)));
    const mine = squad(f, 0, 'medium_tank', at(f, -60));
    const foe = squad(f, 1, 'light_tank', at(f, 90));
    const g = asGroup([...us, mine], 'move');
    all(g);
    expect(g.tanks).toEqual([{ id: foe.id, by: [mine.id], bears: true, odds: true }]);
    expect(inHand(g, us[0], foe.id)).toBe(true);
  });

  it('a gun does not run after a tank on the move: it keeps its place while the tank is in reach of it, and looks for another when the tank has halted out of sight', () => {
    clear(f);
    const gun = squad(f, 0, 'at_gun', at(f, -118));
    const foe = squad(f, 1, 'light_tank', at(f, 110));
    const foot = [-60, 0, 60].map((z) => squad(f, 0, 'infantry', at(f, -40, z)));
    w.spatial.rebuild(w.aliveUnits);
    const to = gunStep(w, gun, foe) as { x: number; z: number };
    expect(to).toHaveProperty('x');
    foe.moving = true;
    foe.pos.z += 40;
    expect(gunStep(w, gun, foe)).toEqual(to);
    foe.pos.x += 400; // (out of reach of that place)
    expect(gunStep(w, gun, foe)).not.toEqual(to);
    // (it goes only to places where its own foot stands before it)
    foe.pos = at(f, 110);
    for (const u of foot) u.hp = 0;
    const alone = squad(f, 0, 'at_gun', at(f, -118));
    w.spatial.rebuild(w.aliveUnits);
    expect(gunStep(w, alone, foe)).toBeNull();
  });

  it('a tank before a front its shell does not pierce is not "in place": it goes for the side, or is not named', () => {
    clear(f);
    const mine = squad(f, 0, 'light_tank', at(f, -60));
    const heavy = squad(f, 1, 'heavy_tank', at(f, 60));
    heavy.heading = Math.PI; // (its front to us)
    expect(chanceFrom(mine.primary!, mine.pos, heavy)).toBeLessThan(0.2);
    expect(gunStep(w, mine, heavy)).not.toBe('here');
  });

  it('a free tank of a neighbour is asked too', () => {
    clear(f);
    const us = [0, 1, 2, 3].map((i) => squad(f, 0, 'infantry', at(f, 0, i * 15 - 30)));
    const mine = squad(f, 0, 'medium_tank', at(f, -118, 30));
    const tank = squad(f, 1, 'light_tank', at(f, 110));
    tank.manual = { type: 'hold', pos: { ...tank.pos } };
    tank.ammo = 0;
    const g = asGroup(us, 'move');
    const h = other(78, [mine], 'standBy');
    all(g, h);
    expect(g.tanks![0].by).toEqual([mine.id]);
    run(f, 60, () => { all(g, h); return g.tanks?.[0]?.bears === true; });
    expect(g.tanks?.[0]?.bears).toBe(true);
  });
});
