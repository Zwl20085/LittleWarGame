import { describe, expect, it } from 'vitest';
import { emptyMatch, labMap } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { fullValue } from '../src/sim/formulas';
import { kindOfSlot, slotOfType } from '../src/sim/groups/battleGroups';
import { indirectRow } from '../src/sim/indirectTable';
import { unitValue } from '../src/sim/strength';
import { losing } from '../src/sim/tacticsFallback';
import { sense } from '../src/sim/tacticsSense';

/** 6.1: one answer to "what is it worth" and "which group does it belong to" (docs/SYSTEMS.md). */
const data = loadGameData();
const places = [{ id: 'west', pos: { x: 900, z: 800 }, kind: 'town' as const, owner: 0 }, { id: 'east', pos: { x: 2100, z: 800 }, kind: 'town' as const, owner: 1 }];
const map = labMap({ id: 'lab_value61', width: 3000, depth: 1600, capitals: [{ x: 60, z: 800 }, { x: 2940, z: 800 }], places, roads: [[{ x: 60, z: 800 }, { x: 2940, z: 800 }]], rivers: [] });

describe('one value, one kind', () => {
  it('every unit type that fights has a slot in an establishment, and an unknown one is an error', () => {
    for (const d of data.units.values()) if (d.role === 'combat') expect(() => kindOfSlot(slotOfType(d))).not.toThrow();
    expect(() => kindOfSlot(slotOfType(data.units.get('battleship')!))).toThrow(/battleship/);
  });
  it('every weapon that fires indirectly has its row, and an unknown one is an error', () => {
    for (const w of data.weapons.values()) if (w.fireMode === 'ballistic') expect(() => indirectRow(w.id)).not.toThrow();
    expect(() => indirectRow('trebuchet')).toThrow(/trebuchet/);
  });
  it('a squad sees itself and its enemy by the same measure: two equally worn squads are level', () => {
    const { world } = emptyMatch(data, map, places, 10, 60, 1);
    const a = world.spawnUnit(0, 'infantry', { x: 1500, z: 800 }, {});
    const b = world.spawnUnit(1, 'infantry', { x: 1550, z: 800 }, {});
    a.hp = a.def.maxHp * 0.3;
    b.hp = b.def.maxHp * 0.3;
    a.lastDamagedAt = world.time;
    a.moraleState = 'pinned';
    world.spatial.rebuild(world.aliveUnits);
    const sn = sense(world, a);
    expect(sn.enemyValue).toBeCloseTo(fullValue(b.def) * 0.3);
    expect(unitValue(a)).toBeCloseTo(sn.enemyValue);
    expect(losing(world, a, { ...sn, underFire: true })).toBe(false);
  });
  it('a commander alone is no strength, but his fire has a direction', () => {
    const { world } = emptyMatch(data, map, places, 10, 60, 1);
    const a = world.spawnUnit(0, 'infantry', { x: 1500, z: 800 }, {});
    world.spawnUnit(1, 'commander', { x: 1550, z: 800 }, {});
    a.lastDamagedAt = world.time;
    world.spatial.rebuild(world.aliveUnits);
    const sn = sense(world, a);
    expect(sn.enemyValue).toBe(0);
    expect(sn.threat.x).toBeCloseTo(1550);
  });
});
