import { capitalDefenceSecond, initCapitalDefence } from '../src/sim/capitalDefence';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { perimeterPosts } from '../src/sim/capitalDefence';
import { createMatch } from '../src/sim/sim';
import { coverAgainst } from '../src/sim/damage';
import { populationOf } from '../src/sim/production';
import { Ground } from '../src/sim/terrain';
import { absorbHit, damageStructure, garrisonBlind, garrisonOf, garrisonRaise, placeStructure, STRUCT, structureDef, structureSiteOk, updateStructureGarrison, weaponOf } from '../src/sim/structures';
import type { Fort, Unit } from '../src/sim/types';
import { dist, headingTo, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** The capitals' pillboxes and strongpoints (structures.ts): site, garrison, cover. */
const data = loadGameData();

function smallWorld(): World {
  return createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
}

/** A buildable site 100–200 m from faction 0's capital, facing away from it. */
function siteNearHome(w: World): { p: V2; facing: number } {
  const hq = w.hqPos(0);
  for (let r = 100; r <= 200; r += 20) {
    for (let a = 0; a < Math.PI * 2; a += 0.2) {
      const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
      if (structureSiteOk(w, p)) return { p, facing: a };
    }
  }
  throw new Error('no site');
}

/** Run the garrison check on its staggered tick for this unit. */
function garrisonCheck(w: World, u: Unit): void {
  w.tick += (STRUCT.garrisonCheckPhase - ((w.tick + u.id) % STRUCT.garrisonCheckTicks) + STRUCT.garrisonCheckTicks) % STRUCT.garrisonCheckTicks;
  updateStructureGarrison(w, u);
}

function place(w: World, u: Unit, p: V2): void {
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.y = w.terrain.heightAt(p.x, p.z);
  u.moving = false;
}

function finishedPillbox(w: World): Fort {
  const { p, facing } = siteNearHome(w);
  return placeStructure(w, 0, 'pillbox', p, facing)!;
}

describe('defensive buildings (structures.ts)', () => {
  it('a damaged pillbox mends itself, and one that is down stays down', () => {
    const w = smallWorld();
    initCapitalDefence(w);
    const [hurt, down] = w.forts.filter((x) => x.kind === 'pillbox' && x.owner === 0);
    hurt.hp = hurt.maxHp / 2;
    down.hp = 0;
    capitalDefenceSecond(w);
    expect(hurt.hp).toBeGreaterThan(hurt.maxHp / 2);
    expect(down.hp).toBe(0);
  });

  it('refuses sites on water, and on buildings', () => {
    const w = smallWorld();
    const t = w.terrain;
    const bad = new Map<string, V2>();
    for (let x = 20; x < t.width - 20; x += 7) for (let z = 20; z < t.depth - 20; z += 7) {
      const k = t.buildingH(x, z) > 0 ? 'house' : t.groundAt(x, z) === Ground.Water ? 'water' : null;
      if (k && !bad.has(k)) bad.set(k, { x, z });
    }
    expect([...bad.keys()].sort()).toEqual(['house', 'water']);
    for (const [k, p] of bad) expect(structureSiteOk(w, p), k).toBe(false);
  });

  it('a squad enters a finished pillbox, gets cover / the MG / height, keeps its population, and is thrown out when it collapses', () => {
    const w = smallWorld();
    const fort = finishedPillbox(w);
    const f = w.factions[0];
    const u = w.spawnUnit(0, 'infantry', fort.pos);
    place(w, u, { x: fort.pos.x + 2, z: fort.pos.z });
    const popBefore = populationOf(w, f).present;
    garrisonCheck(w, u);
    expect(u.fortId).toBe(fort.id);
    expect(fort.occupants).toEqual([u.id]);
    expect(garrisonOf(u)).not.toBeNull();
    // Buildings cost no population; the garrisoned squad keeps its own (lead decision).
    expect(populationOf(w, f).present).toBe(popBefore);
    // Built-in MG instead of rifles, raised muzzle, all-round cover 3, blind rear arc.
    expect(weaponOf(u)?.id).toBe('pillbox_mg');
    expect(garrisonRaise(u)).toBeGreaterThan(0);
    const front = { x: fort.pos.x + Math.cos(fort.facing) * 100, z: fort.pos.z + Math.sin(fort.facing) * 100 };
    const rear = { x: fort.pos.x - Math.cos(fort.facing) * 100, z: fort.pos.z - Math.sin(fort.facing) * 100 };
    expect(coverAgainst(w, u, front)).toBe(3);
    expect(coverAgainst(w, u, rear)).toBe(3);
    expect(coverAgainst(w, u, null)).toBe(3);
    expect(garrisonBlind(u, front)).toBe(false);
    expect(garrisonBlind(u, rear)).toBe(true);
    // Capacity 1: a second squad stays outside.
    const v = w.spawnUnit(0, 'infantry', fort.pos);
    place(w, v, { x: fort.pos.x - 2, z: fort.pos.z });
    garrisonCheck(w, v);
    expect(v.fortId).toBeNull();
    // Direct hits: small arms are stopped by the concrete, guns damage it.
    const hp0 = fort.hp;
    expect(absorbHit(w, u, 100, 8, 1)).toBeCloseTo(100 * (1 - data.rules.construction.defensive.garrison.absorb_share));
    expect(fort.hp).toBe(hp0);
    absorbHit(w, u, 400, 140, 1);
    // 2.0 attack-side round: the concrete takes the tempo multiplier like units do.
    expect(fort.hp).toBeCloseTo(hp0 - 400 * data.rules.construction.defensive.garrison.absorb_share * (data.rules.proposed_defaults.tempo_damage_multiplier ?? 1), 5);
    // Collapse: thrown out, suppressed and hurt.
    const hp = u.hp;
    damageStructure(w, fort, fort.hp + 1, 1);
    expect(fort.hp).toBe(0);
    expect(u.fortId).toBeNull();
    expect(fort.occupants).toEqual([]);
    expect(u.suppression).toBeGreaterThan(0);
    expect(u.hp).toBeLessThan(hp);
    expect(weaponOf(u)?.id).toBe('rifle');
  });

  it('an occupant that walks away leaves; vehicles never enter', () => {
    const w = smallWorld();
    const fort = finishedPillbox(w);
    const u = w.spawnUnit(0, 'infantry', fort.pos);
    place(w, u, fort.pos);
    garrisonCheck(w, u);
    expect(u.fortId).toBe(fort.id);
    place(w, u, { x: fort.pos.x + 30, z: fort.pos.z });
    garrisonCheck(w, u);
    expect(u.fortId).toBeNull();
    expect(fort.occupants).toEqual([]);
    const tank = w.spawnUnit(0, 'medium_tank', fort.pos);
    place(w, tank, fort.pos);
    garrisonCheck(w, tank);
    expect(tank.fortId).toBeNull();
  });

  for (const seed of [7, 11]) {
    it(`every faction has its pillboxes, facing out of the capital, and no other works (seed ${seed})`, () => {
      const m = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true });
      const w = m.world;
      for (const f of w.factions) {
        if (!f.alive) continue;
        const hq = w.hqPos(f.id);
        const near = w.forts.filter((x) => x.owner === f.id && x.hp > 0 && dist(x.pos, hq) < 250);
        expect(near.some((x) => x.kind === 'pillbox'), `faction ${f.id} pillbox`).toBe(true);
        // On the exit side of the capital (the line faces away from it).
        for (const x of near.filter((y) => y.kind === 'pillbox')) {
          const out = headingTo(hq, x.pos);
          expect(Math.cos(out - x.facing)).toBeGreaterThan(0.5);
        }
      }
    });
  }
});


describe('what a capital starts with', () => {
  it('capitals start with finished pillboxes at their strongpoints and the starting engineers in the field', () => {
    const w = smallWorld();
    for (const f of w.factions) {
      const city = w.cityOf(f.id);
      const hq = w.hqPos(f.id);
      const pills = w.forts.filter((x) => x.owner === f.id && x.kind === 'pillbox' && x.progress >= 1 && dist(x.pos, hq) < 250);
      // 3.0: the perimeter's fixed crews (capitalDefence.ts) are not strongpoint MGs.
      const crews = new Set(perimeterPosts(w).map((p) => p.crewId));
      const fixed = [...w.units.values()].filter((u) => u.owner === f.id && u.fixed && !crews.has(u.id));
      // Every strongpoint is a pillbox (or, with no buildable ground near it, the old fixed MG).
      expect(pills.length + fixed.length).toBe(city.strongpoints.length);
      expect(pills.length).toBeGreaterThan(0);
      const eng = [...w.units.values()].filter((u) => u.owner === f.id && u.def.id === 'engineer');
      // Scaled by army_scale at match creation, at least 1 (sim.createMatch).
      expect(eng.length).toBe(Math.max(1, Math.round(w.data.rules.economy.initial_units.engineer)));
    }
  });

  it('the pillbox has a machine gun of its own; from a strongpoint the crew fires its own weapon', () => {
    const w = smallWorld();
    const pill = structureDef(w, 'pillbox');
    const mg = w.data.weapons.get('pillbox_mg')!;
    expect(pill.weapon).toBe('pillbox_mg');
    expect([mg.range, mg.damage, mg.interval, mg.suppression]).toEqual([200, 90, 1, 24]);
    expect(pill.max_hp).toBe(2750);
    expect(structureDef(w, 'strongpoint').weapon).toBeNull();
  });
});
