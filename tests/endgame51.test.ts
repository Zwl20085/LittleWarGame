import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { GameData } from '../src/data/types';
import { capitalGates } from '../src/sim/capitalGates';
import { thinkHomeDefence } from '../src/sim/homeguard';
import { attackersStrength, HOME_ATTACKERS, HOME_ATTACKERS_AB, noteAttackers } from '../src/sim/homeForecast';
import { musterRules } from '../src/sim/muster';
import { advanceProduction } from '../src/sim/production';
import { createMatch, step } from '../src/sim/sim';
import { assessFinisher, duel, ENDGAME, ENDGAME_AB, FINISH, forcedStorm } from '../src/sim/storm';
import type { Faction, ProductionOrder, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import { FOCUS_AB } from '../src/sim/warFocus';
import type { World } from '../src/sim/world';

/** 5.1 endgame rules (.probe/5.1/endgame): wars between equal or broken sides must end. */

const data = loadGameData();

function makeWorld(factions: number, d: GameData = data, seed = 21): World {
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
    id: w.newId(), unitId: 'infantry', facility: def.facility, slot: 0, manual: true, frontId: f.fronts[0].id,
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
  return Array.from({ length: n }, (_, i) => w.spawnUnit(owner, id, w.terrain.freeNear({ x: at.x + (i % 4) * 8, z: at.z + Math.floor(i / 4) * 8 }, 30), w.factions[owner].fronts[0].id));
}

function rolledOut(w: World): number {
  const before = new Set(w.units.keys());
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

describe('5.1 endgame: the hopeless test weighs every attacker (homeForecast.ts, homeguard.ts)', () => {
  afterEach(() => { HOME_ATTACKERS_AB.all = true; });

  it('main attacker army + the other attackers\' aimed value (>= minAimed); A/B off = the main attacker alone', () => {
    const f = { id: 0 } as Faction;
    noteAttackers(f, new Map([[1, 5000], [2, 3000], [3, HOME_ATTACKERS.minAimed - 1]]));
    expect(attackersStrength(f, 1, 10000)).toBe(13000);
    expect(attackersStrength(f, 2, 8000)).toBe(13000);
    expect(attackersStrength(f, -1, 0)).toBe(-1);
    HOME_ATTACKERS_AB.all = false;
    expect(attackersStrength(f, 1, 10000)).toBe(10000);
  });

  it('two attackers at the gates make the defence hopeless where the main one alone does not', () => {
    const m = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
    for (let i = 0; i < 30 * m.world.tickHz; i++) {
      step(m);
      m.world.fx.length = 0;
    }
    const w = m.world;
    const f = w.factions[0];
    const hq = w.hqPos(0);
    const think = (all: boolean): boolean => {
      HOME_ATTACKERS_AB.all = all;
      w.spatial.rebuild(w.aliveUnits);
      thinkHomeDefence(w, f);
      return f.command.homeThreat.hopeless;
    };
    // Equal waves of faction 1 and faction 2 tanks 300 m out (in contact, aimed) until the defence is hopeless.
    let waves = 0;
    while (!think(true) && waves < 40) {
      spawnArmy(w, 1, 'medium_tank', 4, { x: hq.x + 300, z: hq.z });
      spawnArmy(w, 2, 'medium_tank', 3, { x: hq.x - 300, z: hq.z });
      waves++;
    }
    expect(waves).toBeGreaterThan(0);
    expect(waves).toBeLessThan(40);
    expect(f.command.homeThreat.attacker).toBe(1);
    expect(think(false)).toBe(false);
    expect(think(true)).toBe(true);
  });
});

describe('5.1 endgame: duel and broken-target finisher (storm.ts)', () => {
  afterEach(() => {
    ENDGAME_AB.duel = true;
    ENDGAME_AB.broken = true;
    FOCUS_AB.duelLeader = true;
  });

  it('in a duel a side at >= duelPopRatio of the enemy population finishes and forces the storm at duelForceRatio', () => {
    // The ENDGAME duel ratios proper (5.1 war focus off: warFocus51.test.ts covers the duel-leader rule).
    FOCUS_AB.duelLeader = false;
    const w = makeWorld(2);
    const [a, b] = w.factions;
    expect(duel(w, a)).toBe(true);
    a.command.finishTarget = 1;
    a.popPresent = 950;
    b.popPresent = 1000;
    expect(a.popPresent / b.popPresent).toBeLessThan(FINISH.popRatio);
    const s = a.fronts[0];
    s.targetCity = 1;
    assessFinisher(w, a, ENDGAME.duelForceRatio * 1000, new Map([[1, 1000]]));
    expect(a.command.finisher).toBe(true);
    expect(forcedStorm(a, s, w)).toBe(true);
    expect(forcedStorm(a, s)).toBe(false); // without the world: the pre-5.1 ratio (FINISH.forceArmyRatio)
    ENDGAME_AB.duel = false;
    a.command.finisher = false;
    assessFinisher(w, a, ENDGAME.duelForceRatio * 1000, new Map([[1, 1000]]));
    expect(a.command.finisher).toBe(false);
  });

  it('not a duel with three sides alive: the same numbers make no finisher', () => {
    const w = makeWorld(4);
    const f = w.factions[0];
    expect(duel(w, f)).toBe(false);
    f.command.finishTarget = 1;
    for (const g of w.factions) g.popPresent = 1000;
    assessFinisher(w, f, 1000, new Map([[1, 1000]]));
    expect(f.command.finisher).toBe(false);
  });

  it('a broken target is finished from ENDGAME.brokenArmyRatio (was FINISH.brokenArmyRatio) and stormed by force', () => {
    const w = makeWorld(4);
    const f = w.factions[0];
    // Faction 2 keeps one settlement: broken (held share well under FINISH.brokenHeldShare).
    const theirs = w.objectives.filter((o) => o.owner === 2 && o.kind !== 'point');
    for (const o of theirs.slice(1)) o.owner = 0;
    for (const g of w.factions) g.popPresent = 1000;
    f.command.finishTarget = 2;
    f.command.fullness = FINISH.brokenFullness + 0.05;
    const ratio = (ENDGAME.brokenArmyRatio + FINISH.brokenArmyRatio) / 2;
    expect(ratio).toBeGreaterThanOrEqual(ENDGAME.brokenForceRatio);
    assessFinisher(w, f, ratio * 1000, new Map([[2, 1000]]));
    expect(f.command.finisher).toBe(true);
    const s = f.fronts[0];
    s.targetCity = 2;
    expect(forcedStorm(f, s, w)).toBe(true);
    ENDGAME_AB.broken = false;
    f.command.finisher = false;
    assessFinisher(w, f, ratio * 1000, new Map([[2, 1000]]));
    expect(f.command.finisher).toBe(false);
  });
});
