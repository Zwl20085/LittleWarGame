import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ARTY_SPLASH_AB } from '../src/data/artySplash';
import { buildGameData } from '../src/data/loader';
import { resolveBlast } from '../src/sim/damage';
import { createMatch } from '../src/sim/sim';
import { TACTICS } from '../src/sim/tacticsTable';
import { targetBias, VETO } from '../src/sim/tacticsTarget';
import type { World } from '../src/sim/world';

/** 5.1 artillery splash scale (data/artySplash.ts): wider bursts of howitzer and mortar shells, against troops only. */
const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const dataAt = (k: number): ReturnType<typeof buildGameData> => buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify({ ...JSON.parse(rd('rules.json')), arty_splash_scale: k }));
const K = 1.5;
function worldAt(k: number): World {
  const w = createMatch(dataAt(k), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  for (const u of [...w.units.values()]) { u.hp = 0; w.units.delete(u.id); }
  w.aliveUnits.length = 0;
  w.forts.length = 0;
  w.fx.length = 0;
  return w;
}
const OPEN = (w: World): { x: number; z: number } => w.nav(false, 10).nearestPassable({ x: w.hqPos(0).x + 500, z: w.hqPos(0).z }, 400)!;

afterEach(() => { ARTY_SPLASH_AB.on = true; });

describe('artillery splash scale', () => {
  it('widens the shells of mortars and howitzers only, and nothing else about them', () => {
    const a = dataAt(1);
    const b = dataAt(K);
    for (const [id, w] of a.weapons) {
      expect(b.weapons.get(id)).toEqual(w.fireMode === 'ballistic' ? { ...w, blastRadius: w.blastRadius * K } : w);
    }
    expect(b.weapons.get('howitzer_shell')!.blastRadius).toBe(18 * K);
    ARTY_SPLASH_AB.on = false;
    expect(dataAt(K).weapons).toEqual(a.weapons);
    expect(() => dataAt(0)).toThrow();
  });

  it('hits troops in the wider ring, and works and effects as before', () => {
    const hit = [1, K].map((k) => {
      const w = worldAt(k);
      const p = OPEN(w);
      const shell = w.data.weapons.get('howitzer_shell')!;
      const u = w.spawnUnit(1, 'infantry', { x: p.x + 21, z: p.z }, 0);
      w.spatial.rebuild([u]);
      const hp = u.hp;
      resolveBlast(w, { x: p.x, y: w.terrain.heightAt(p.x, p.z), z: p.z }, shell.blastRadius, shell.damage, 0, 0, shell.id, 'shell', null);
      const fx = w.fx.find((e) => e.t === 'explosion');
      return { lost: hp - u.hp, radius: fx?.t === 'explosion' ? fx.radius : -1, burst: fx?.t === 'explosion' ? fx.burst : -1 };
    });
    expect(hit[0].lost).toBe(0);
    expect(hit[1].lost).toBeGreaterThan(0);
    expect(hit[1].radius).toBeCloseTo(hit[0].radius);
    // What is drawn follows the wider blast; without a scale the event is as it always was.
    expect(hit[0].burst).toBeUndefined();
    expect(hit[1].burst).toBeCloseTo(18 * K);
  });

  it('keeps the wider burst off own troops', () => {
    const vetoAt = (k: number, d: number): boolean => {
      const w = worldAt(k);
      const p = OPEN(w);
      const gun = w.spawnUnit(0, 'howitzer', { x: p.x - 300, z: p.z }, 0);
      const foe = w.spawnUnit(1, 'infantry', p, 0);
      const own = w.spawnUnit(0, 'infantry', { x: p.x + d, z: p.z }, 0);
      w.spatial.rebuild([gun, foe, own]);
      return targetBias(w, gun, w.data.weapons.get('howitzer_shell')!, foe) === VETO;
    };
    const near = TACTICS.howitzerSafeM + 18 * (K - 1) - 2;
    expect(vetoAt(1, near)).toBe(false);
    expect(vetoAt(K, near)).toBe(true);
    expect(vetoAt(K, near + 6)).toBe(false);
  });
});
