import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { BattleGroup, UnitPurpose } from '../src/sim/groups/contracts';
import { worldView } from '../src/sim/groups/groupExec';
import { dealTanks, inHand, namedFor } from '../src/sim/groups/tankDeal';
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
const deal = (g: BattleGroup): void => { w.spatial.rebuild(w.aliveUnits); dealTanks(w, 0, [g]); };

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
    expect([namedFor(w, g, gun)?.id, inHand(g, us[0], tank.id)]).toEqual([tank.id, false]);
    // (an assault on its objective goes on with a gun named: guns and squads go in together)
    us[1].order6!.purpose = 'take';
    expect(inHand(g, us[1], tank.id)).toBe(true);
    gun.pos.x = at(f, -60).x; gun.pos.z = at(f, -60).z;
    gun.setup = 'set';
    deal(g);
    expect([g.tanks![0].bears, namedFor(w, g, gun), inHand(g, us[0], tank.id)]).toEqual([true, null, true]);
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
});
