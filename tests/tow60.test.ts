import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { moveTo, updateMovement } from '../src/sim/movement';
import { wadesFords } from '../src/sim/riverProfile';
import { limbered, TOW, TOW_AB, tows } from '../src/sim/tow';
import type { Unit } from '../src/sim/types';
import { isMotorized } from '../src/sim/upgradestats';
import { dist, type V2 } from '../src/sim/vec';
import { makeArena } from '../scripts/lab/movement/arena';
import { parseScenario } from '../scripts/lab/movement/scenario';
import { squad, type Field } from './fixtures/firefight';

/**
 * 6.0 stage E step 2 (tow.ts): a towed gun limbers behind its truck for a long move and unlimbers before it sets up.
 * Ground: the movement lab's level map with a west-east road (scripts/lab/movement/arena.ts, map `junction`).
 */
const data = loadGameData();

function ground(): { f: Field; at: (x: number, z?: number) => V2 } {
  const sc = parseScenario({ id: 't', map: 'junction', groups: [{ units: { infantry: 1 }, from: { x: -100, z: 0 }, to: { x: 100, z: 0 } }] }, data);
  const f = makeArena(data, sc, 1);
  return { f, at: (x, z = 0) => ({ x: f.c.x + x, z: f.c.z + z }) };
}

/** Step `u` toward `goal` for `seconds` (the order kept, as a think does); the states it went through, in order. */
function drive(f: Field, u: Unit, goal: V2, seconds: number, each?: () => void): string[] {
  const w = f.world;
  const seen: string[] = [];
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    if (i % 10 === 0 && dist(u.pos, goal) > 6) moveTo(w, u, goal);
    updateMovement(w, u);
    const s = u.mounted ? (w.time < u.mountUntil ? 'hitching' : 'limbered') : w.time < u.mountUntil ? 'unhitching' : u.setup;
    if (seen[seen.length - 1] !== s) seen.push(s);
    each?.();
  }
  return seen;
}

describe('towed guns', () => {
  afterEach(() => { TOW_AB.on = true; });

  it('an anti-tank gun and a howitzer tow; nothing else does, and no gun counts as motorised', () => {
    const { f, at } = ground();
    const of = (id: string): Unit => squad(f, 0, id, at(-300, 40));
    expect(['at_gun', 'howitzer', 'mortar', 'mg', 'infantry', 'supply_truck'].map((id) => tows(of(id)))).toEqual([true, true, false, false, false, false]);
    expect(isMotorized(of('at_gun'))).toBe(false);
    TOW_AB.on = false;
    expect(tows(of('at_gun'))).toBe(false);
  });

  it('600 m of road: packs, hitches, rides at the truck\'s speed, unhitches, sets up; never fords', () => {
    const { f, at } = ground();
    const u = squad(f, 0, 'at_gun', at(-300));
    u.setup = 'set';
    let top = 0;
    let waded = false;
    const seen = drive(f, u, at(300), 120, () => {
      if (u.mounted) top = Math.max(top, dist(u.pos, u.prev) * f.world.tickHz);
      waded ||= wadesFords(u);
    });
    expect(seen).toEqual(['packing', 'packed', 'hitching', 'limbered', 'unhitching', 'setting', 'set']);
    expect(dist(u.pos, at(300))).toBeLessThan(8);
    expect(waded).toBe(false);
    // By hand it walks units.csv speed_mps; behind the truck several times that.
    expect(top).toBeGreaterThan(4 * u.def.speed);
    const byHand = squad(f, 0, 'at_gun', at(-300, 60));
    TOW_AB.on = false;
    drive(f, byHand, at(300, 60), 120);
    expect(byHand.mounted).toBe(false);
    expect(dist(byHand.pos, at(300, 60))).toBeGreaterThan(100);
  });

  it('a short move is by hand', () => {
    const { f, at } = ground();
    const u = squad(f, 0, 'at_gun', at(0));
    const seen = drive(f, u, at(TOW.rows.at_gun.limberTripM - 20), 60);
    expect(seen.includes('limbered')).toBe(false);
  });

  it('a known enemy within the unlimber radius: the gun unhitches where it is and does not limber again', () => {
    const { f, at } = ground();
    const u = squad(f, 0, 'at_gun', at(-400));
    const foe = squad(f, 1, 'infantry', at(0, 200));
    expect(f.world.knows(0, foe)).toBe(true);
    let unhitchedAt = -1;
    drive(f, u, at(400), 150, () => {
      if (unhitchedAt < 0 && !u.mounted && f.world.time < u.mountUntil && u.pos.x > f.c.x - 380) unhitchedAt = dist(u.pos, foe.pos);
      if (unhitchedAt >= 0 && f.world.time >= u.mountUntil) expect(limbered(u)).toBe(false);
    });
    expect(unhitchedAt).toBeGreaterThan(0);
    expect(unhitchedAt).toBeLessThanOrEqual(TOW.rows.at_gun.unlimberEnemyM + 10);
    expect(unhitchedAt).toBeGreaterThan(TOW.rows.at_gun.unlimberEnemyM - 40);
  });
});
