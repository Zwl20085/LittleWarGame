import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { capitalSecond } from '../src/sim/capitalState';
import { advanceProduction } from '../src/sim/production';
import type { Faction, ProductionOrder, Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 6.0 a siege is a superiority around the capital, not an enemy in sight (capitalState.ts). Capital of side 0 at (1000, 1500). */
const data = loadGameData();
const v = data.rules.victory;
const places: LabPlace[] = [{ id: 'west', pos: { x: 2200, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 4500, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_siege', width: 6000, depth: 3000, capitals: [{ x: 1000, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
const INNER = v.siege_blocks_production_radius_m!;
const R = (INNER + v.siege_blocks_production_outer_radius_m!) / 2;
const inf = data.units.get('infantry')!;
const one = inf.costP + inf.costM;
const least = Math.ceil(v.siege_blocks_production_outer_value! / one);
let w: World;
let f: Faction;
let o: ProductionOrder;
const put = (owner: number, n: number, r: number, side = 0): Unit[] => {
  const hq = w.hqPos(0);
  const us = Array.from({ length: n }, (_, i) => w.spawnUnit(owner, 'infantry', { x: hq.x + r * Math.cos(side) + (i % 6) * 5, z: hq.z + r * Math.sin(side) + Math.floor(i / 6) * 5 }));
  w.spatial.rebuild(w.aliveUnits);
  return us;
};
const order = (): ProductionOrder => {
  return { id: w.newId(), unitId: 'infantry', facility: inf.facility, slot: 0, manual: true, remaining: 0, total: inf.buildSeconds, costP: inf.costP, costM: inf.costM, blocked: false, spawn: { ...w.hqPos(0) }, placeId: 'none' };
};
const kill = (us: Unit[]): void => { for (const u of us) u.hp = 0; w.removeDead(); w.spatial.rebuild(w.aliveUnits); };
const second = (): void => { capitalSecond(w, () => true); advanceProduction(w, f, 1); w.tick += w.tickHz; w.spatial.rebuild(w.aliveUnits); };

beforeEach(() => { w = emptyMatch(data, map, places, 1, 300, 1).world; f = w.factions[0]; o = order(); f.orders = [o]; });

describe('the outer siege rule', () => {
  it('a front within its radius is no siege while the defenders are the stronger', () => {
    put(1, least + 5, R);
    put(0, least + 6, R, Math.PI);
    second();
    expect([f.besieged, o.besieged, f.orders.length]).toEqual([false, false, 0]);
  });
  it('a superior army is one: the finished unit waits, its card says why, one notice for the siege', () => {
    put(1, least + 6, R);
    put(0, least, R, Math.PI);
    f.orders = [o, order(), order()];
    for (let i = 0; i < 5; i++) second();
    expect([f.besieged, o.besieged, o.blocked, f.orders.length]).toEqual([true, true, true, 3]);
    expect(w.log.filter((l) => l.key === 'log.capitalBesieged')).toHaveLength(1);
  });
  it('routed and fixed units and wounds count the same on both sides', () => {
    put(1, least + 6, R);
    const own = put(0, least + 8, R, Math.PI);
    second();
    expect(f.besieged).toBe(false);
    for (const u of own) u.hp = u.def.maxHp / 2;
    second();
    expect(f.besieged).toBe(true);
    for (const u of own) { u.hp = u.def.maxHp; }
    f.besieged = false;
    for (const u of own.slice(0, 4)) u.routing = true;
    second();
    expect(f.besieged).toBe(true);
  });
  it('level forces do not switch it: it ends at a clear superiority of the defenders or a beaten enemy, and roll-outs then cannot bring it back', () => {
    const foes = put(1, least + 11, R);
    put(0, least + 10, R, Math.PI);
    second();
    expect(f.besieged).toBe(true);
    const seen: boolean[] = [];
    for (let i = 0; i < 10; i++) { put(0, 1, R + 20, Math.PI); if (i === 5) kill(foes.splice(0, 1)); second(); seen.push(f.besieged!); }
    expect(seen.filter((b, i) => i > 0 && b !== seen[i - 1]).length).toBeLessThanOrEqual(1);
    kill(foes.splice(0, 5));
    second();
    expect(f.besieged).toBe(false);
    for (let i = 0; i < 20; i++) { f.orders.push(order()); second(); expect(f.besieged).toBe(false); }
  });
  // (was: "an enemy squad in the town is one whatever the defenders are". In a war of the owner a losing side had 49 finished units held in its capital: coordinator, 6.0.)
  it('an enemy squad in the town is one only where nobody stronger defends it: else the finished units come out', () => {
    put(1, 1, INNER - 60);
    second();
    expect([f.besieged, o.besieged, f.orders.length]).toEqual([true, true, 1]);
    put(0, 6, R);
    second();
    expect([f.besieged, f.orders.length]).toEqual([false, 0]);
  });
});
