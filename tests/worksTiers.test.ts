import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { GameData } from '../src/data/types';
import { BELT_AB } from '../src/sim/beltTable';
import { createMatch, updateVisibility } from '../src/sim/sim';
import { capitalDefenceSecond, observationRadius, perimeterOf, perimeterPosts, ringSupported } from '../src/sim/capitalDefence';
import { inMinefield, minefieldSecond, mineSpeedMul, startMinefield } from '../src/sim/minefields';
import { garrisonOf, startStructure, structureDef, structureSiteOk } from '../src/sim/structures';
import { needsWork, startUpgrade, tierStep } from '../src/sim/worksTiers';
import { startLine } from '../src/sim/works';
import { Ground } from '../src/sim/terrain';
import type { Fort, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 3.0 defensive works tiers, minefields, the capital perimeter and observation ring (V30 §8). */
const data = loadGameData();

function world(d: GameData = data, infoMode: 'open' | 'fog' = 'open'): World {
  return createMatch(d, { mapId: 'generated', factions: 2, infoMode, seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
}

function rich(w: World): void {
  w.factions[0].p = 9000;
  w.factions[0].m = 9000;
}

function siteNearHome(w: World): { p: V2; facing: number } {
  const hq = w.hqPos(0);
  for (let r = 100; r <= 200; r += 20) for (let a = 0; a < Math.PI * 2; a += 0.2) {
    const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
    if (structureSiteOk(w, p)) return { p, facing: a };
  }
  throw new Error('no site');
}

/** An engineer standing at the work steps it until it needs no more work. */
function work(w: World, fort: Fort): Unit {
  const u = w.spawnUnit(fort.owner, 'engineer', { ...fort.pos }, w.factions[fort.owner].fronts[0].id);
  for (let i = 0; i < 4000 && needsWork(fort); i++) {
    u.pos = { x: fort.pos.x - Math.cos(fort.facing) * 7.5, z: fort.pos.z - Math.sin(fort.facing) * 7.5 };
    tierStep(w, u, fort);
  }
  return u;
}

describe('works tiers', () => {
  it('a pillbox is upgraded in place to a bunker and then a fortress; its occupant keeps its seat', () => {
    const w = world();
    rich(w);
    const { p, facing } = siteNearHome(w);
    const fort = startStructure(w, w.factions[0], 'pillbox', p, facing, 0)!;
    fort.progress = 1;
    const sq = w.spawnUnit(0, 'infantry', { ...p }, w.factions[0].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    fort.occupants = [sq.id];
    sq.fortId = fort.id;
    expect(startUpgrade(w, w.factions[0], fort)).toBeNull();
    expect(needsWork(fort)).toBe(true);
    work(w, fort);
    expect(fort.kind).toBe('bunker');
    expect(fort.maxHp).toBe(structureDef(w, 'bunker').max_hp);
    expect(startUpgrade(w, w.factions[0], fort)).toBeNull();
    work(w, fort);
    expect(fort.kind).toBe('fortress');
    expect(fort.capacity).toBe(structureDef(w, 'fortress').capacity);
    expect(startUpgrade(w, w.factions[0], fort)).toBe('NO_UPGRADE');
    expect(garrisonOf(sq)?.def.id ?? 'fortress').toBe('fortress');
  });

  it('a trench becomes a fortified trench once (tier 1, more HP) with the 5.2 trench levels off', ({ onTestFinished }) => {
    BELT_AB.on = false; // levels 1-4: tests/belts52.test.ts
    onTestFinished(() => { BELT_AB.on = true; });
    const w = world();
    rich(w);
    const { p, facing } = siteNearHome(w);
    const tr = startLine(w, w.factions[0], 'trench', p, facing)!;
    tr.progress = 1;
    const hp0 = tr.maxHp;
    expect(startUpgrade(w, w.factions[0], tr)).toBeNull();
    work(w, tr);
    expect(tr.tier).toBe(1);
    expect(tr.maxHp).toBeGreaterThan(hp0);
    expect(startUpgrade(w, w.factions[0], tr)).toBe('NO_UPGRADE');
  });
});

describe('minefields', () => {
  /** A minefield of faction 0 laid in the open, and a faction-1 tank parked in it. */
  function field(): { w: World; mf: Fort; tank: Unit } {
    const w = world();
    rich(w);
    const { p, facing } = siteNearHome(w);
    const mf = startMinefield(w, w.factions[0], p, facing)!;
    mf.progress = 1;
    const tank = w.spawnUnit(1, 'medium_tank', { ...p }, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    return { w, mf, tank };
  }

  it('slows hostile vehicles inside and blows them up by chance — the same way every run', () => {
    const runs = [field(), field()].map(({ w, mf, tank }) => {
      expect(inMinefield(w, mf, tank.pos)).toBe(true);
      const hp: number[] = [];
      for (let s = 0; s < 20; s++) {
        minefieldSecond(w);
        if (s === 0) expect(mineSpeedMul(w, tank)).toBe(w.data.rules.construction.defensive.tiers!.minefield.vehicle_speed_mul);
        hp.push(tank.hp, mf.hp);
        w.tick += w.tickHz;
      }
      return { hp, tank: tank.hp, mines: mf.hp, max: tank.def.maxHp, field: mf.maxHp };
    });
    expect(runs[0].hp).toEqual(runs[1].hp);
    expect(runs[0].tank).toBeLessThan(runs[0].max);
    expect(runs[0].mines).toBeLessThan(runs[0].field);
  });

  it('hostile engineers clear it; friendly vehicles pass untouched', () => {
    const { w, mf, tank } = field();
    tank.hp = 0;
    w.removeDead();
    const own = w.spawnUnit(0, 'medium_tank', { ...mf.pos }, w.factions[0].fronts[0].id);
    w.spawnUnit(1, 'engineer', { ...mf.pos }, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    const hp0 = mf.hp;
    for (let s = 0; s < 10; s++) minefieldSecond(w);
    expect(mf.hp).toBeLessThan(hp0);
    expect(own.hp).toBe(own.def.maxHp);
    expect(mineSpeedMul(w, own)).toBe(1);
  });
});

describe('absolute defence perimeter and observation ring', () => {
  it('every capital gets permanent strongpoints with fixed crews and an artillery position', () => {
    const w = world();
    const r = w.data.rules.capital_defence!;
    for (const f of w.factions) {
      const ring = perimeterOf(w, f.id);
      expect(ring.length).toBeGreaterThan(0);
      expect(ring.length).toBeLessThanOrEqual(r.strongpoints);
      for (const sp of ring) expect(sp.permanent).toBe(true);
    }
    const posts = perimeterPosts(w);
    expect(posts.some((p) => p.unitId === r.artillery_unit)).toBe(true);
    for (const p of posts) expect(w.unitAlive(p.crewId)?.fixed).toBe(true);
  });

  it('engineers repair a broken strongpoint and its crew comes back', () => {
    const w = world();
    const sp = perimeterOf(w, 0)[0];
    const post = perimeterPosts(w).find((p) => p.fortId === sp.id)!;
    const crew = w.unitAlive(post.crewId)!;
    crew.hp = 0;
    w.removeDead();
    sp.hp = 0;
    expect(needsWork(sp)).toBe(true);
    work(w, sp);
    expect(sp.hp).toBe(sp.maxHp);
    w.tick += (w.data.rules.capital_defence!.crew_respawn_seconds + 2) * w.tickHz;
    capitalDefenceSecond(w);
    w.tick += (w.data.rules.capital_defence!.crew_respawn_seconds + 2) * w.tickHz;
    w.spatial.rebuild(w.aliveUnits);
    capitalDefenceSecond(w);
    const back = w.unitAlive(post.crewId);
    expect(back).toBeTruthy();
    expect(back!.fortId).toBe(sp.id);
  });

  it('a side that is only slower to take towns keeps its ring; one that lost its ground does not', () => {
    const w = world();
    const towns = w.objectives.filter((o) => o.kind !== 'point' && o.owner !== 0 && o.owner !== 1);
    const own = w.objectives.filter((o) => o.kind !== 'point' && o.owner === 0);
    const crewsOf = (f: number): string[] => perimeterPosts(w).filter((p) => p.owner === f).map((p) => w.unitAlive(p.crewId)!.behavior);
    capitalDefenceSecond(w);
    for (const o of towns) o.owner = 1; // the other side takes every empty town
    capitalDefenceSecond(w);
    expect(ringSupported(w, 0)).toBe(true);
    expect(crewsOf(0)).not.toContain('evacuate');
    // It takes them itself, then loses them all: beaten.
    for (const o of towns) o.owner = 0;
    capitalDefenceSecond(w);
    for (const o of towns) o.owner = 1;
    capitalDefenceSecond(w);
    expect(own.length).toBeLessThan(towns.length);
    expect(ringSupported(w, 0)).toBe(false);
    expect(new Set(crewsOf(0))).toEqual(new Set(['evacuate']));
  });

  it('switched off by its flag', () => {
    const off = { ...data, rules: { ...data.rules, capital_defence: { ...data.rules.capital_defence!, enabled: false } } };
    const w = world(off);
    expect(perimeterOf(w, 0)).toHaveLength(0);
    expect(perimeterPosts(w)).toHaveLength(0);
  });

  // 5.1 (VISION, one mechanism): the capital watch radius comes from the vision table
  // (rules vision.settlement.capital_m); this 3.0 ring, when enabled, may only extend it. The watch
  // itself no longer depends on the ring flag; observationRadius reports the effective radius in fog.
  it('in fog the capital watches the vision-table radius; the perimeter ring only extends it (open mode: no ring shown)', () => {
    expect(observationRadius(world())).toBe(0);
    const w = world(data, 'fog');
    const R = observationRadius(w);
    const table = (data.rules as unknown as { vision: { settlement: { capital_m: number } } }).vision.settlement.capital_m;
    expect(R).toBe(Math.max(table, data.rules.capital_defence!.observation.radius_m));
    const hq = w.hqPos(0);
    // Roughly across the map axis (on the map, beyond the capital's own troops and starting villages'
    // sight), on a bearing whose probe points are not in forest (dense forest interior stays hidden).
    const a0 = Math.atan2(w.hqPos(1).z - hq.z, w.hqPos(1).x - hq.x) + Math.PI / 2;
    const ray = (a: number, d: number): V2 => ({ x: hq.x + Math.cos(a) * d, z: hq.z + Math.sin(a) * d });
    const clear = (a: number): boolean => [R * 0.9, 1100].every((d) => { const q = ray(a, d); return w.terrain.inBounds(q.x, q.z) && w.terrain.groundAt(q.x, q.z) !== Ground.Forest; });
    let a = a0;
    for (let k = 0; k < 40 && !clear(a); k++) a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.05;
    expect(clear(a)).toBe(true);
    const at = (d: number): V2 => ray(a, d);
    const near = w.spawnUnit(1, 'recon', at(R * 0.9), w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    updateVisibility(w);
    expect(w.visibleTo[0].has(near.id)).toBe(true);
    // Ring flag off: the table watch stays.
    const off = { ...data, rules: { ...data.rules, capital_defence: { ...data.rules.capital_defence!, observation: { enabled: false, radius_m: 1200 } } } };
    const w2 = world(off, 'fog');
    expect(observationRadius(w2)).toBe(table);
    const near2 = w2.spawnUnit(1, 'recon', at(table * 0.9), w2.factions[1].fronts[0].id);
    const far2 = w2.spawnUnit(1, 'recon', at(1100), w2.factions[1].fronts[0].id);
    w2.spatial.rebuild(w2.aliveUnits);
    updateVisibility(w2);
    expect(w2.visibleTo[0].has(near2.id)).toBe(true);
    expect(w2.visibleTo[0].has(far2.id)).toBe(false);
    // Ring on at 1200 m: it extends the watch.
    const ext = { ...data, rules: { ...data.rules, capital_defence: { ...data.rules.capital_defence!, observation: { enabled: true, radius_m: 1200 } } } };
    const w3 = world(ext, 'fog');
    expect(observationRadius(w3)).toBe(1200);
    const far3 = w3.spawnUnit(1, 'recon', at(1100), w3.factions[1].fronts[0].id);
    w3.spatial.rebuild(w3.aliveUnits);
    updateVisibility(w3);
    expect(w3.visibleTo[0].has(far3.id)).toBe(true);
  });
});
