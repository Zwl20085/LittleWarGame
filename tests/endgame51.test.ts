import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { GameData } from '../src/data/types';
import { capitalGates } from '../src/sim/capitalGates';
import { musterRules } from '../src/sim/muster';
import { capitalSecond } from '../src/sim/capitalState';
import { advanceProduction } from '../src/sim/production';
import { createMatch } from '../src/sim/sim';
import type { ProductionOrder, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 endgame rules (.probe/5.1/endgame): wars between equal or broken sides must end. */

const data = loadGameData();

function makeWorld(factions: number, d: GameData = data, seed = 24): World {
  const m = createMatch(d, { mapId: 'generated', factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

/** A completed infantry order at faction 0's capital (pushed directly: no slot / money rules), the only order. */
function completedOrder(w: World): ProductionOrder {
  const f = w.factions[0];
  const def = w.data.units.get('infantry')!;
  const cap = w.places.find((p) => p.capitalOf === 0)!;
  const o: ProductionOrder = {
    id: w.newId(), unitId: 'infantry', facility: def.facility, slot: 0, manual: true,
    remaining: 0, total: def.buildSeconds, costP: def.costP, costM: def.costM, blocked: false, spawn: { ...cap.pos }, placeId: cap.id,
  };
  f.orders = [o];
  return o;
}

/** A point `d` m from faction 0's HQ that is > gate_enemy_clear_m from every capital gate (so only the siege rule can block). */
function clearOfGates(w: World, d: number): { x: number; z: number } {
  const m = musterRules(w)!;
  const gates = capitalGates(w, 0, m);
  const hq = w.hqPos(0);
  for (let k = 0; k < 72; k++) {
    const a = (k / 72) * 2 * Math.PI;
    const p = w.terrain.freeNear({ x: hq.x + Math.cos(a) * d, z: hq.z + Math.sin(a) * d }, 20);
    if (Math.abs(dist(p, hq) - d) < 25 && gates.every((g) => dist(g.pos, p) > m.gate_enemy_clear_m + 30)) return p;
  }
  throw new Error('no point clear of the gates');
}

function spawnArmy(w: World, owner: number, id: string, n: number, at: { x: number; z: number }): Unit[] {
  return Array.from({ length: n }, (_, i) => w.spawnUnit(owner, id, w.terrain.freeNear({ x: at.x + (i % 4) * 8, z: at.z + Math.floor(i / 4) * 8 }, 30)));
}

function rolledOut(w: World): number {
  const before = new Set(w.units.keys());
  capitalSecond(w, () => true);
  advanceProduction(w, w.factions[0], 1);
  return [...w.units.keys()].filter((id) => !before.has(id)).length;
}

describe('5.1 endgame: an army at the gates blocks the capital roll-out (production.ts)', () => {
  const v = data.rules.victory;

  it('a hostile army worth >= outer_value inside outer_radius_m (outside the 220 m rule) blocks; a small party does not', () => {
    expect(v.siege_blocks_production_outer_radius_m).toBeGreaterThan(v.siege_blocks_production_radius_m!);
    const r = (v.siege_blocks_production_radius_m! + v.siege_blocks_production_outer_radius_m!) / 2;
    const tank = data.units.get('medium_tank')!;
    const need = Math.ceil(v.siege_blocks_production_outer_value! / (tank.costP + tank.costM));

    // (6.0: the army must also be worth more than the defenders there, tests/siege60: here the capital stands empty of its opening garrison)
    const empty = (w: World): void => { for (const u of w.aliveUnits) if (u.owner === 0) u.hp = 0; w.removeDead(); };
    const big = makeWorld(2);
    empty(big);
    const o = completedOrder(big);
    spawnArmy(big, 1, 'medium_tank', need, clearOfGates(big, r));
    big.spatial.rebuild(big.aliveUnits);
    expect(rolledOut(big)).toBe(0);
    expect(o.blocked).toBe(true);

    const small = makeWorld(2);
    empty(small);
    completedOrder(small);
    spawnArmy(small, 1, 'medium_tank', need - 1, clearOfGates(small, r));
    small.spatial.rebuild(small.aliveUnits);
    expect(rolledOut(small)).toBe(1);
  });

  it('outside the outer radius, or with the rule off (radius 0), the same army does not block', () => {
    const tank = data.units.get('medium_tank')!;
    const n = Math.ceil(v.siege_blocks_production_outer_value! / (tank.costP + tank.costM)) + 2;
    const far = makeWorld(2);
    completedOrder(far);
    spawnArmy(far, 1, 'medium_tank', n, clearOfGates(far, v.siege_blocks_production_outer_radius_m! + 120));
    far.spatial.rebuild(far.aliveUnits);
    expect(rolledOut(far)).toBe(1);

    const off: GameData = { ...data, rules: { ...data.rules, victory: { ...v, siege_blocks_production_outer_radius_m: 0 } } };
    const w = makeWorld(2, off);
    completedOrder(w);
    spawnArmy(w, 1, 'medium_tank', n, clearOfGates(w, (v.siege_blocks_production_radius_m! + v.siege_blocks_production_outer_radius_m!) / 2));
    w.spatial.rebuild(w.aliveUnits);
    expect(rolledOut(w)).toBe(1);
  });
});
