import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGameData } from '../src/data/loader';
import { aimAhead, alongRoute, ARTY_AIM, ARTY_AIM_AB, crewBlastMul, gunStay, massAim, standScore, steadyWorth } from '../src/sim/artilleryAim';
import { DISPERSION } from '../src/sim/config';
import { autoCap, CAP_RAMP, CAP_RAMP_AB } from '../src/sim/production';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 5.1 artillery aim at faster targets (artilleryAim.ts). */
const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const worldAt = (k: number): World => createMatch(
  buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify({ ...JSON.parse(rd('rules.json')), move_speed_scale: k })),
  { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true },
).world;

/** A squad walking 100 m east and then south. */
const walker = (w: World): Unit => {
  const u = w.spawnUnit(1, 'infantry', { x: 1000, z: 1000 }, 0);
  return Object.assign(u, { path: [{ x: 1100, z: 1000 }, { x: 1100, z: 1200 }], pathIdx: 0, moving: true, speedNow: 6, heading: 0, pathPartial: false });
};

afterEach(() => { ARTY_AIM_AB.route = true; ARTY_AIM_AB.pick = true; ARTY_AIM_AB.mass = true; ARTY_AIM_AB.stay = false; CAP_RAMP_AB.on = false; });

describe('artillery aim', () => {
  it('leads round the bend of the route and stops at its end', () => {
    const u = walker(worldAt(2));
    expect(alongRoute(u, 60)).toEqual({ x: 1060, z: 1000 });
    expect(alongRoute(u, 150)).toEqual({ x: 1100, z: 1050 });
    expect(alongRoute(u, 999)).toEqual({ x: 1100, z: 1200 });
    expect(aimAhead(u, 150)).toEqual({ x: 1100, z: 1050 });
    ARTY_AIM_AB.route = false;
    expect(aimAhead(u, 150)).toEqual({ x: 1150, z: 1000 });
  });

  it('prefers a target that stands, or soon will, over one on a long march', () => {
    const w = worldAt(2);
    const u = walker(w);
    expect(standScore(w, u)).toBeLessThan(0);
    expect(standScore(w, { ...u, moving: false })).toBe(ARTY_AIM.standBonus);
    expect(standScore(w, { ...u, path: [{ x: 1010, z: 1000 }] })).toBe(ARTY_AIM.standBonus);
    // The end of a partial route is not where it stops.
    expect(standScore(w, { ...u, path: [{ x: 1010, z: 1000 }], pathPartial: true })).toBeLessThanOrEqual(0);
    ARTY_AIM_AB.pick = false;
    expect(standScore(w, u)).toBe(0);
  });

  it('6.0: aims at the middle of a massed enemy, at a lone or spread squad itself, never more than massShiftM off', () => {
    const w = worldAt(1);
    for (const u of w.units.values()) u.hp = 0;
    w.removeDead();
    const put = (x: number): Unit => {
      const u = w.spawnUnit(1, 'infantry', { x, z: 1000 }, 0);
      Object.assign(u.pos, { x, z: 1000 });
      return u;
    };
    const t = put(1000);
    const far = put(1040); // outside a 27 m burst: spread
    w.spatial.rebuild(w.aliveUnits);
    expect(massAim(w, 0, t, 27)).toEqual({ x: 1000, z: 1000 });
    far.pos.x = 1010;
    w.spatial.rebuild(w.aliveUnits);
    expect(massAim(w, 0, t, 27)).toEqual({ x: 1005, z: 1000 });
    far.pos.x = 1026;
    w.spatial.rebuild(w.aliveUnits);
    expect(massAim(w, 0, t, 27).x).toBeCloseTo(1000 + Math.min(13, ARTY_AIM.massShiftM), 6);
    far.moving = true; // men on the move are gone when the shell lands
    expect(massAim(w, 0, t, 27)).toEqual({ x: 1000, z: 1000 });
    far.moving = false;
    ARTY_AIM_AB.mass = false;
    expect(massAim(w, 0, t, 27)).toEqual({ x: 1000, z: 1000 });
  });

  it('6.0: a target seen a moment ago scatters less than one never seen', () => {
    expect(DISPERSION.staleIntelMul).toBeGreaterThan(1);
    expect(DISPERSION.staleIntelMul).toBeLessThan(DISPERSION.noObserverMul);
  });

  it('6.0: no shells for a broken or retreating unit; a crew takes less of a burst than a rifle squad, in a pit or on the march', () => {
    const w = worldAt(1);
    const squad = w.spawnUnit(1, 'infantry', { x: 1000, z: 1000 }, 0);
    expect(steadyWorth(squad)).toBe(1);
    expect(steadyWorth({ ...squad, moving: true })).toBe(ARTY_AIM.movingWorth);
    expect(steadyWorth({ ...squad, routing: true })).toBe(ARTY_AIM.brokenWorth);
    expect(steadyWorth({ ...squad, behavior: 'retreat' })).toBe(ARTY_AIM.brokenWorth);
    expect(crewBlastMul(squad)).toBe(1);
    for (const id of ['mg', 'at_gun', 'mortar', 'howitzer']) expect(crewBlastMul(w.spawnUnit(1, id, { x: 1000, z: 1000 }, 0)), id).toBe(ARTY_AIM.crewBlast);
    expect(crewBlastMul(w.spawnUnit(1, 'light_tank', { x: 1000, z: 1000 }, 0))).toBe(1);
  });

  it('6.0: a mortar stays longer at one place than a howitzer; off: both as before', () => {
    const w = worldAt(1);
    const mortar = w.spawnUnit(1, 'mortar', { x: 1000, z: 1000 }, 0);
    const how = w.spawnUnit(1, 'howitzer', { x: 1050, z: 1000 }, 0);
    ARTY_AIM_AB.stay = true;
    expect(gunStay(mortar)).toBe(ARTY_AIM.stay.mortar);
    expect(gunStay(how)).toEqual({ walkM: Infinity, salvos: 6 });
    ARTY_AIM_AB.stay = false;
    expect(gunStay(mortar)).toEqual(gunStay(how));
  });

  it('6.0: AI sides fill the howitzer cap step by step until minute 20; the player\'s cap holds as he set it', () => {
    const w = worldAt(1);
    const f = w.factions[1];
    f.caps.howitzer = 20;
    const at = (s: number): number => { w.tick = s * w.tickHz; return autoCap(w, f, 'howitzer'); };
    const r = CAP_RAMP.howitzer;
    CAP_RAMP_AB.on = true;
    expect(at(0)).toBe(Math.ceil(20 * r.share));
    expect(at((r.fromS + r.fullS) / 2)).toBe(Math.ceil(20 * (1 + r.share) / 2));
    expect(at(r.fullS)).toBe(20);
    expect(at(0)).toBeLessThan(20);
    expect(autoCap(w, f, 'mortar')).toBe(f.caps.mortar);
    expect(autoCap(w, { ...f, isPlayer: true }, 'howitzer')).toBe(20);
    CAP_RAMP_AB.on = false;
    expect(at(0)).toBe(20);
  });

  it('leaves the choice of targets alone at movement scale 1', () => {
    const w = worldAt(1);
    expect(standScore(w, walker(w))).toBe(0);
  });
});
