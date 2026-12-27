import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { DISPERSION } from '../src/sim/config';
import { resolveBlast } from '../src/sim/damage';
import { Rng } from '../src/sim/rng';
import type { WeaponDef } from '../src/data/types';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 5.1 artillery round (roster & numbers): a battery breaks up a packed infantry concentration and
 * pins it, takes clearly less from the same squads spread out, and does not make tanks trivial.
 * Deterministic: own seeded fall of shot, the blast resolved straight through damage.resolveBlast.
 */
const data = loadGameData();
const RANGE_M = 400;
const SQUADS = 9;
const PACKED_M = 6;
const SPREAD_M = 30;

interface Barrage { hpLost: number; membersLost: number; pinned: number; tankHpShare: number }

/** Flat, open, building-free ground at least 300 m from every unit. */
function openSpot(w: World): V2 {
  const t = w.terrain;
  for (let x = 200; x < t.width - 200; x += 40) {
    for (let z = 200; z < t.depth - 200; z += 40) {
      if (w.aliveUnits.some((u) => Math.hypot(u.pos.x - x, u.pos.z - z) < 300)) continue;
      const h0 = t.heightAt(x, z);
      let ok = true;
      for (let dx = -60; dx <= 60 && ok; dx += 8) {
        for (let dz = -60; dz <= 60 && ok; dz += 8) {
          ok = t.buildingH(x + dx, z + dz) === 0 && Math.abs(t.heightAt(x + dx, z + dz) - h0) < 4;
        }
      }
      if (ok) return { x, z };
    }
  }
  throw new Error('no open spot');
}

function put(w: World, owner: number, id: string, p: V2): Unit {
  const u = w.spawnUnit(owner, id, p);
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.y = w.terrain.heightAt(p.x, p.z);
  u.cover = 0;
  return u;
}

/** `salvos` × `guns` shells aimed at the centre squad of a 3 × 3 block spaced `spacing` m. */
function barrage(w: World, spot: V2, wpn: WeaponDef, spacing: number, salvos: number, guns: number, seed: number): Barrage {
  const squads: Unit[] = [];
  for (let i = 0; i < SQUADS; i++) squads.push(put(w, 1, 'infantry', { x: spot.x + ((i % 3) - 1) * spacing, z: spot.z + (Math.floor(i / 3) - 1) * spacing }));
  const tank = put(w, 1, 'medium_tank', { x: spot.x + 150, z: spot.z });
  w.spatial.rebuild(w.aliveUnits);
  const disp = wpn.id === 'mortar_shell' ? DISPERSION.mortar_shell : DISPERSION.howitzer_shell;
  const sigma = disp.base + disp.perRange * RANGE_M;
  const rng = new Rng(seed);
  const shoot = (aim: V2): void => {
    const x = aim.x + rng.normal() * sigma;
    const z = aim.z + rng.normal() * sigma;
    resolveBlast(w, { x, y: w.terrain.heightAt(x, z), z }, wpn.blastRadius, wpn.damage, wpn.suppression, 0, wpn.id, 'shell', null);
  };
  for (let s = 0; s < salvos * guns; s++) {
    shoot(squads[4].pos);
    shoot(tank.pos);
  }
  const hp0 = squads[0].def.maxHp;
  const per = hp0 / squads[0].def.memberCount;
  const out: Barrage = {
    hpLost: squads.reduce((a, u) => a + (hp0 - u.hp), 0),
    membersLost: squads.reduce((a, u) => a + (u.def.memberCount - Math.ceil(Math.max(0, u.hp) / per - 1e-9)), 0),
    pinned: squads.filter((u) => u.hp <= 0 || u.suppression >= w.data.rules.morale.pinned_enter).length,
    tankHpShare: 1 - tank.hp / tank.def.maxHp,
  };
  for (const u of [...squads, tank]) u.hp = 0;
  w.removeDead?.();
  w.spatial.rebuild(w.aliveUnits);
  return out;
}

/** Mean over a few seeds so one lucky shell does not decide the pin. */
function meanBarrage(w: World, spot: V2, wpn: WeaponDef, spacing: number, salvos: number, guns: number): Barrage {
  const seeds = [11, 23, 37, 51, 73, 89];
  const sum: Barrage = { hpLost: 0, membersLost: 0, pinned: 0, tankHpShare: 0 };
  for (const s of seeds) {
    const b = barrage(w, spot, wpn, spacing, salvos, guns, s);
    sum.hpLost += b.hpLost / seeds.length;
    sum.membersLost += b.membersLost / seeds.length;
    sum.pinned += b.pinned / seeds.length;
    sum.tankHpShare += b.tankHpShare / seeds.length;
  }
  return sum;
}

describe('artillery punishes crowding (5.1)', () => {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
  const w = m.world;
  const spot = openSpot(w);
  const how = w.data.weapons.get('howitzer_shell')!;
  const mor = w.data.weapons.get('mortar_shell')!;

  it('a howitzer battery (3 guns × 3 salvos) breaks up a packed 9-squad block and pins it', () => {
    const packed = meanBarrage(w, spot, how, PACKED_M, 3, 3);
    const spread = meanBarrage(w, spot, how, SPREAD_M, 3, 3);
    process.stdout.write(`howitzer packed ${JSON.stringify(packed)}\nhowitzer spread ${JSON.stringify(spread)}\n`);
    expect(packed.membersLost).toBeGreaterThanOrEqual(14);
    expect(packed.pinned).toBeGreaterThanOrEqual(6);
    expect(spread.membersLost).toBeLessThan(packed.membersLost * 0.7); // (of the packed ones nobody is left)
    expect(packed.tankHpShare).toBeLessThan(0.5);
  });

  it('a mortar section (3 tubes × 4 salvos) does the same on a smaller scale', () => {
    const packed = meanBarrage(w, spot, mor, PACKED_M, 4, 3);
    const spread = meanBarrage(w, spot, mor, SPREAD_M, 4, 3);
    process.stdout.write(`mortar packed ${JSON.stringify(packed)}\nmortar spread ${JSON.stringify(spread)}\n`);
    expect(packed.membersLost).toBeGreaterThanOrEqual(8);
    expect(packed.pinned).toBeGreaterThanOrEqual(5);
    expect(spread.membersLost).toBeLessThan(packed.membersLost * 0.5);
    expect(packed.tankHpShare).toBeLessThan(0.35);
  });

  it('a battery magazine holds enough rounds for a real fire mission', () => {
    // ammo is a share of one load; the loader applies logistics.ammo_cost_multiplier.
    expect(Math.floor(1 / how.ammoCost + 1e-9)).toBeGreaterThanOrEqual(9);
    expect(Math.floor(1 / mor.ammoCost + 1e-9)).toBeGreaterThanOrEqual(12);
  });
});
