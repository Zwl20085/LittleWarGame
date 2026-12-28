import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { moveTo, updateMovement } from '../src/sim/movement';
import { wadesFords } from '../src/sim/riverProfile';
import { limbered, TOW, TOW_AB, TOW_STATUS, tows } from '../src/sim/tow';
import { applyDamage } from '../src/sim/damage';
import { thinkUnit } from '../src/sim/behavior';
import { createMatch } from '../src/sim/sim';
import { readFileSync } from 'node:fs';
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

  it('a howitzer of an artillery group stays behind its truck until an enemy is near; one of no group unhitches earlier', () => {
    const run = (grouped: boolean): number => {
      const { f, at } = ground();
      const u = squad(f, 0, 'howitzer', at(-700));
      const foe = squad(f, 1, 'infantry', at(0, 60));
      if (grouped) f.world.factions[0].groups = { seq: 2, taskSeq: 1, named: { infantry: 0, armour: 0, raiders: 0, artillery: 1, salvo: 0, tactical: 0, missile: 0, guard: 0 }, rev: 1, list: [{ id: 1, owner: 0, kind: 'artillery', name: 'artillery:1', members: [u.id], task: null, state: 'ready', reason: '', stateAt: 0, centre: { ...u.pos }, strength: 1, have: {}, refill: 1, merged: [] }] };
      let was = false;
      let off = -1;
      drive(f, u, at(400), 260, () => { if (was && !u.mounted && off < 0) off = dist(u.pos, foe.pos); was = u.mounted; });
      return off;
    };
    const far = run(false);
    const near = run(true);
    expect(far).toBeGreaterThan(TOW.fireGroupEnemyM + 100);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThanOrEqual(TOW.fireGroupEnemyM + 10);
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
  it('reads hitching, under tow and unhitching on its card (zh and en), and takes 1.4 x the damage limbered', () => {
    const { f, at } = ground();
    const u = squad(f, 0, 'at_gun', at(-300));
    const read = new Set<string>();
    drive(f, u, at(300), 120, () => { if (u.mounted || f.world.time < u.mountUntil) read.add(u.status); });
    expect([...read].sort()).toEqual([TOW_STATUS.hitching, TOW_STATUS.towed, TOW_STATUS.unhitching].sort());
    // Both tables of src/ui/i18n.ts name each key.
    const i18n = readFileSync('src/ui/i18n.ts', 'utf8');
    for (const k of Object.values(TOW_STATUS)) expect(i18n.split(`'${k}':`).length - 1).toBe(2);
    // The same hit on the same gun, by hand and limbered.
    const hit = (limber: boolean): number => {
      const g = squad(f, 0, 'at_gun', at(-200, limber ? 80 : 120));
      g.mounted = limber;
      const hp = g.hp;
      applyDamage(f.world, g, 50, 1, 'rifle');
      return hp - g.hp;
    };
    expect(hit(true) / hit(false)).toBeCloseTo(TOW.damageMul, 5);
  });

  it('the player\'s move order limbers the gun as the automatic one does', () => {
    const { f, at } = ground();
    const u = squad(f, 0, 'at_gun', at(-300));
    u.manual = { type: 'move', dest: at(300), arrivedAt: null, hold: true };
    const w = f.world;
    let rode = false;
    for (let i = 0; i < 120 * w.tickHz; i++) {
      w.tick++;
      w.spatial.rebuild(w.aliveUnits);
      if (i % 10 === 0) thinkUnit(w, u);
      updateMovement(w, u);
      rode ||= limbered(u) && w.time >= u.mountUntil;
    }
    expect(rode).toBe(true);
    expect(dist(u.pos, at(300))).toBeLessThan(12);
    expect(u.mounted).toBe(false);
  });
});

describe('the last stretch (seed 7 map)', () => {
  it('a goal no truck stands on: the truck stops at the nearest ground it can, the crew pushes the rest, and it does not limber again', () => {
    const w = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: data.rules.proposed_defaults.army_scale ?? 10 }).world;
    for (const o of w.aliveUnits) if (o.owner !== 0) o.hp = 0;
    w.removeDead();
    const road = w.nav(true, TOW.slopeDeg, true);
    const def = w.data.units.get('at_gun')!;
    const foot = w.nav(false, def.maxSlopeDeg, false, false, true);
    // A goal on the crew's ground, off the truck's, 20-75 m from where a truck stands; a start 220-340 m from there on the truck's ground, no enemy near.
    let scene: { start: V2; goal: V2; stop: V2 } | null = null;
    for (let x = 300; x < w.terrain.width - 300 && !scene; x += 40) {
      for (let z = 300; z < w.terrain.depth - 300 && !scene; z += 40) {
        const goal = { x, z };
        if (!foot.walkableXZ(x, z) || road.walkableXZ(x, z)) continue;
        const stop = road.nearestPassable(goal, TOW.pushMaxM);
        if (!stop || dist(stop, goal) < 20 || dist(stop, goal) > 75 || foot.regionFrom(stop) !== foot.regionFrom(goal)) continue;
        for (let a = 0; a < 32 && !scene; a++) {
          const r = 220 + (a % 2) * 120;
          const start = { x: stop.x + Math.cos((a * Math.PI) / 16) * r, z: stop.z + Math.sin((a * Math.PI) / 16) * r };
          if (!w.terrain.inBounds(start.x, start.z) || !road.walkableXZ(start.x, start.z) || road.regionFrom(start) !== road.regionFrom(stop) || foot.regionFrom(start) !== foot.regionFrom(goal)) continue;
          scene = { start, goal, stop };
        }
      }
    }
    expect(scene).not.toBeNull();
    const { start, goal } = scene!;
    const u = w.spawnUnit(0, 'at_gun', start);
    let hitches = 0;
    let unhitchedAt: V2 | null = null;
    let was = false;
    for (let i = 0; i < 400 * w.tickHz; i++) {
      w.tick++;
      w.spatial.rebuild(w.aliveUnits);
      if (i % 10 === 0 && dist(u.pos, goal) > 6) moveTo(w, u, goal);
      updateMovement(w, u);
      if (u.mounted && !was) hitches++;
      if (!u.mounted && was) unhitchedAt = { ...u.pos };
      was = u.mounted;
    }
    process.stdout.write(`TOW last stretch: start ${dist(start, goal).toFixed(0)} m out, unhitched ${unhitchedAt ? dist(unhitchedAt, goal).toFixed(0) : '-'} m short, ended ${dist(u.pos, goal).toFixed(0)} m from the goal, hitched ${hitches}x, ${u.setup}\n`);
    expect(hitches).toBe(1);
    expect(unhitchedAt).not.toBeNull();
    expect(dist(unhitchedAt!, goal)).toBeLessThanOrEqual(TOW.pushMaxM + 24);
    expect(dist(u.pos, goal)).toBeLessThan(12);
    expect(u.setup).toBe('set');
  }, 120_000);
});
