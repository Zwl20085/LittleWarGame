import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { groupInNeed, mates } from '../src/sim/groups/arrivals';
import { groupOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from '../src/sim/groups/contracts';
import { musterArrived, musterDuty, musterSlotOf, registerMuster } from '../src/sim/muster';
import { advanceProduction, pickFront } from '../src/sim/production';
import { createMatch } from '../src/sim/sim';
import type { ProductionOrder, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 new units and their battle group (src/sim/groups/arrivals.ts; the roll-out in production.ts and muster.ts). */
const data = loadGameData();
const make = (): World => {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
  w.spatial.rebuild(w.aliveUnits);
  return w;
};
beforeEach(() => { COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; });
const go = (w: World, u: Unit): void => { u.dest = null; u.pos.x = musterSlotOf(w, u)?.x ?? u.pos.x; u.pos.z = musterSlotOf(w, u)?.z ?? u.pos.z; };
const duty = (w: World, u: Unit): boolean => musterDuty(w, u, () => undefined, () => undefined);

describe('6.0 arrivals', () => {
  it('names the group the register then puts the unit into, also when the plan fills another first', () => {
    const w = make();
    const f = w.factions[0];
    thinkGroups(w, f);
    const at = { ...f.groups!.list.find((g) => g.kind === 'infantry')!.centre };
    const check = (): BattleGroup | undefined => {
      const asked = groupInNeed(w, f, 'mg', at);
      const u = w.spawnUnit(0, 'mg', at, f.mainFront);
      thinkGroups(w, f);
      expect(asked).not.toBeNull();
      expect(groupOf(w, u)).toBe(asked);
      return asked ?? undefined;
    };
    const first = check();
    for (const g of f.groups!.list) g.refill = g === first ? 0 : 3;
    if (f.groups!.list.some((g) => g !== first && g.kind === 'infantry' && dist(g.centre, at) < 1500)) expect(check()).not.toBe(first);
    expect(groupInNeed(w, f, 'supply_truck', at)).toBeNull();
    COMMAND6_AB.on = false;
    expect(groupInNeed(w, f, 'mg', at)).toBeNull();
  });

  it('the roll-out reads no front: it works for a side whose fronts are gone', () => {
    const w = make();
    const f = w.factions[0];
    thinkGroups(w, f);
    f.fronts = [];
    f.orders = [];
    expect(pickFront(w, f, 'medium_tank')).toBe(f.mainFront);
    const def = data.units.get('infantry')!;
    const place = w.places.find((p) => p.capitalOf === 0)!;
    const o: ProductionOrder = { id: w.newId(), unitId: 'infantry', facility: def.facility, slot: 0, manual: true, frontId: 77, remaining: 0, total: 1, costP: 0, costM: 0, blocked: false, spawn: { ...place.pos }, placeId: place.id };
    f.orders.push(o);
    const known = new Set(w.units.keys());
    advanceProduction(w, f, 1);
    const fresh = [...w.units.values()].filter((u) => !known.has(u.id));
    expect(fresh.length).toBe(1);
    expect(musterArrived(w, fresh[0])).toBe(false);
  });

  it('those who muster at one gate for one group leave together; who comes out later does not hold them', () => {
    const w = make();
    const f = w.factions[0];
    const fresh = (): Unit => { const u = w.spawnUnit(0, 'infantry', { ...w.cityOf(0).exit }, f.mainFront); u.ammo = 0; registerMuster(w, u, 0); return u; };
    const a = fresh();
    const b = fresh();
    expect(musterSlotOf(w, a)).not.toBeNull();
    thinkGroups(w, f);
    expect(groupOf(w, a)).toBe(groupOf(w, b));
    expect(mates(w, a, [a.id, b.id])).toEqual([b.id]);
    go(w, a);
    expect(duty(w, a)).toBe(true);
    a.ammo = 1;
    expect(duty(w, a)).toBe(true); // (b still draws)
    w.tick += w.tickHz;
    const late = fresh();
    thinkGroups(w, f);
    b.ammo = 1;
    go(w, b);
    expect(duty(w, a)).toBe(false);
    expect(late.ammo).toBe(0);
    COMMAND6_AB.on = false;
    const c = fresh();
    const d = fresh();
    c.ammo = 1;
    go(w, c);
    duty(w, c);
    expect(duty(w, c)).toBe(false); // (switch off: nobody waits for d)
    expect(musterArrived(w, d)).toBe(false);
  });
});
