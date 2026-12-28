import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { buildGameData } from '../src/data/loader';
import { isCombatant, isCommander, isSupplyTruck } from '../src/sim/formulas';

/**
 * 6.0 stage E step 0: the `role` column of units.csv. Code asks formulas.isSupplyTruck / isCombatant; the id
 * `supply_truck` is named only in tables keyed by unit id and where a truck is spawned or looked up.
 */
const data = loadGameData();
const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');

describe('unit roles', () => {
  it('every unit has a role: one supply carrier, the commander is staff, the train is transport', () => {
    const by = (role: string): string[] => [...data.units.values()].filter((d) => d.role === role).map((d) => d.id);
    expect(by('supply')).toEqual(['supply_truck']);
    expect(by('command')).toEqual(['commander']);
    expect(by('transport')).toEqual(['train']);
    expect(by('ship')).toEqual(['supply_ship', 'troop_ship', 'merchant_ship', 'destroyer', 'submarine', 'carrier', 'battleship']);
    expect(by('rail')).toEqual(['rail_gun_light', 'rail_gun_heavy', 'rail_gun_super']);
    expect(by('combat').length).toBe(data.units.size - 13);
    for (const d of data.units.values()) {
      expect(isSupplyTruck(d)).toBe(d.id === 'supply_truck');
      // The helper that replaced "not the truck and not the commander" (the train is rail stock, never a unit on the map).
      expect(isCombatant(d)).toBe(d.id !== 'supply_truck' && !isCommander(d) && d.id !== 'train' && d.role !== 'ship' && d.role !== 'rail');
    }
  });

  it('the loader refuses a unit without a role or with an unknown one', () => {
    const lines = rd('units.csv').split('\n');
    const col = lines[0].trim().split(',').indexOf('role');
    expect(col).toBeGreaterThan(0);
    const withRole = (v: string): string => lines.map((l, i) => (i === 1 ? l.trim().split(',').map((c, k) => (k === col ? v : c)).join(',') : l)).join('\n');
    expect(() => buildGameData(withRole('lorry'), rd('weapons.csv'), rd('rules.json'))).toThrow(/role/);
    expect(() => buildGameData(withRole(''), rd('weapons.csv'), rd('rules.json'))).toThrow(/role/);
  });

  it('src/sim tests no unit for being the supply truck by its id (outside two tables keyed by id)', () => {
    // Tables keyed by unit id: the opening roster's counts (scale.ts) and the formation row of an id (formationTable.ts).
    const tables = new Set(['scale.ts', 'formationTable.ts']);
    const hits: string[] = [];
    for (const f of readdirSync('src/sim').filter((n) => n.endsWith('.ts'))) {
      readFileSync(`src/sim/${f}`, 'utf8').split('\n').forEach((line, i) => {
        if (/[!=]==\s*'supply_truck'|'supply_truck'\s*[!=]==/.test(line) && !tables.has(f)) hits.push(`${f}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
