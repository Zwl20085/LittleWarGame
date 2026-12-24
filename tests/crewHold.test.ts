import { afterEach, describe, expect, it } from 'vitest';
import { makeArena } from '../scripts/lab/command/arena';
import { parseScenario } from '../scripts/lab/command/scenario';
import { killsOf } from '../scripts/quickwar/war';
import type { WarRecord } from '../scripts/lab/record/record';
import { betterSpot, CREW_HOLD, CREW_HOLD_AB, holdsGun, keepsFiring, noteTarget, postStands, sightedTarget } from '../src/sim/crewHold';
import { loadGameData } from '../src/data';
import { noteBurst } from '../src/sim/tacticsFire';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 6.0 crews that stay on the gun (crewHold.ts), on the lab's flat open map with a wall of our own making. */
const data = loadGameData();
function scene(id: string, foe: string, d: number): { w: World; gun: Unit; foe: Unit } {
  const army = (side: number) => ({ side, units: { infantry: 1 }, shape: 'line', at: { x: 0, z: 0 } });
  const w = makeArena(data, parseScenario({ id: 'hold', armies: [army(0), army(1)], armyScale: 6 }, data, 'test'), 1).world;
  const gun = w.spawnUnit(0, id, { x: 1400, z: 700 }, w.factions[0].mainFront);
  const e = w.spawnUnit(1, foe, { x: 1400 + d, z: 700 }, w.factions[1].mainFront);
  for (const u of [gun, e]) { u.y = w.terrain.heightAt(u.pos.x, u.pos.z); u.ammo = 1; }
  w.spatial.rebuild(w.aliveUnits);
  return { w, gun, foe: e };
}
/** Nothing is seen through x = 1400 + `at` between z = `lo` and `hi`. */
function wall(w: World, at: number, lo: number, hi: number): void {
  const los = w.terrain.los.bind(w.terrain);
  w.terrain.los = (ax, ay, az, bx, by, bz) => {
    const x = 1400 + at;
    const z = az + ((bz - az) * (x - ax)) / (bx - ax);
    if ((ax - x) * (bx - x) < 0 && z > lo && z < hi) return false;
    return los(ax, ay, az, bx, by, bz);
  };
}
const later = (w: World, s: number): void => { w.tick += s * w.tickHz; };
const on = { ...CREW_HOLD_AB };
afterEach(() => { Object.assign(CREW_HOLD_AB, on); });

describe('crews that stay on the gun (crewHold.ts)', () => {
  it('a packed crew has no target behind a wall, and takes the one it does see', () => {
    const { w, gun, foe } = scene('mg', 'infantry', 120);
    expect(sightedTarget(w, gun, foe)).toBe(foe);
    wall(w, 60, 690, 900);
    expect(sightedTarget(w, gun, foe)).toBeNull();
    const seen = w.spawnUnit(1, 'infantry', { x: 1500, z: 664 }, w.factions[1].mainFront);
    seen.y = w.terrain.heightAt(1500, 664);
    w.spatial.rebuild(w.aliveUnits);
    expect(sightedTarget(w, gun, foe)).toBe(seen);
    CREW_HOLD_AB.sight = false;
    expect(sightedTarget(w, gun, foe)).toBe(foe);
  });

  it('it stays quietS after its last target, nearS with an enemy it can hurt near by', () => {
    const { w, gun, foe } = scene('mg', 'infantry', 120);
    gun.setup = 'set';
    expect(holdsGun(w, gun)).toBe(false); // it never had a target here
    noteTarget(w, gun);
    later(w, CREW_HOLD.quietS + 1);
    expect(holdsGun(w, gun)).toBe(true);
    foe.pos = { x: 1900, z: 700 };
    w.spatial.rebuild(w.aliveUnits);
    expect(holdsGun(w, gun)).toBe(false);
    foe.pos = { x: 1520, z: 700 };
    w.spatial.rebuild(w.aliveUnits);
    later(w, CREW_HOLD.nearS);
    expect(holdsGun(w, gun)).toBe(false);
    noteTarget(w, gun);
    gun.setup = 'packed';
    expect(holdsGun(w, gun)).toBe(false);
  });

  it('a tank does not hold a machine gun to its place, an anti-tank gun it does', () => {
    for (const [id, stays] of [['mg', false], ['at_gun', true]] as const) {
      const { w, gun } = scene(id, 'medium_tank', 120);
      gun.setup = 'set';
      noteTarget(w, gun);
      later(w, CREW_HOLD.quietS + 1);
      expect(holdsGun(w, gun)).toBe(stays);
    }
  });

  it('set up and blind for blindS, it moves to a place near by that sees the enemy', () => {
    const { w, gun, foe } = scene('mg', 'infantry', 120);
    wall(w, 60, 692, 900);
    gun.setup = 'set';
    expect(betterSpot(w, gun)).toBeNull();
    later(w, CREW_HOLD.blindS + 1);
    const p = betterSpot(w, gun)!;
    expect(p).not.toBeNull();
    expect(w.terrain.los(p.x, w.terrain.heightAt(p.x, p.z) + 1.3, p.z, foe.pos.x, foe.y + 0.9, foe.pos.z)).toBe(true);
    gun.setup = 'packed';
    expect(betterSpot(w, gun)).toBe(p); // it goes on until it is there
    noteTarget(w, gun);
    expect(betterSpot(w, gun)).toBeNull();
  });

  it('on its way it keeps to a post that still has an enemy in range, not to one the fight has left', () => {
    const { w, gun } = scene('mg', 'infantry', 400);
    CREW_HOLD_AB.post = true;
    expect(postStands(w, gun, { x: 1680, z: 700 })).toBe(true);
    expect(postStands(w, gun, { x: 1500, z: 700 })).toBe(false);
    CREW_HOLD_AB.post = false;
    expect(postStands(w, gun, { x: 1680, z: 700 })).toBe(false);
  });

  it('a few shells do not take a firing crew off its gun, a barrage does', () => {
    const { w, gun } = scene('mg', 'infantry', 120);
    gun.setup = 'set';
    noteTarget(w, gun);
    noteBurst(w, { x: 1420, z: 700 });
    noteBurst(w, { x: 1420, z: 710 });
    expect(keepsFiring(w, gun)).toBe(true);
    noteBurst(w, { x: 1400, z: 690 });
    expect(keepsFiring(w, gun)).toBe(false);
  });

  it('with nobody to fire at it takes cover at the first shell, as before', () => {
    const { w, gun } = scene('mg', 'infantry', 120);
    gun.setup = 'set';
    noteTarget(w, gun);
    later(w, 2);
    expect(keepsFiring(w, gun)).toBe(false);
  });
});

it('quickwar: units destroyed and lost by class, the crews of works and own fire kept apart', () => {
  const r = { hits: { '0|0|mg|mg|1|infantry': [1, 9, 9, 0, 2], '0|0|works|mg|1|infantry': [1, 9, 9, 0, 1], '0|1|mortar|mortar_shell|1|mg': [1, 9, 9, 0, 1], '0|1|mortar|mortar_shell|0|works': [1, 9, 9, 0, 1] }, removed: { '0|0|works|evacuated|-1': [5] } } as unknown as WarRecord;
  expect(killsOf(r)).toEqual({ mg: [2, 1], infantry: [0, 3], works: [1, 6] });
});
