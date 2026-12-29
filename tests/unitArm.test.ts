import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildGameData } from '../src/data/loader';
import { UNIT_CARDS } from '../src/render/unitCards';
import { SHIP_GLYPH } from '../src/render/ships/shipGlyph';
import { isTank } from '../src/sim/armour';
import { kindOfSlot, slotOfType } from '../src/sim/groups/battleGroups';
import { isSalvo, isTube } from '../src/sim/indirectTable';
import { moveClassOf } from '../src/sim/transport';
import { visionRules } from '../src/sim/visionRules';
import { TOW } from '../src/sim/tow';
import type { Unit } from '../src/sim/types';
import { classMask } from '../src/sim/upgradestats';

const read = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
const csv = read('units.csv').trimEnd().split(/\r?\n/);
const load = (rows: readonly string[]) => buildGameData(rows.join('\n'), read('weapons.csv'), read('rules.json'));

describe('units.csv: one row a unit, and what it counts as', () => {
  it('a new type of an arm that is there needs its row and nothing else', () => {
    const variant = (of: string, id: string): string => csv.find((l) => l.startsWith(`${of},`))!.replace(of, id);
    const { units, rules } = load([...csv, variant('medium_tank', 'assault_gun'), variant('howitzer', 'siege_howitzer'), variant('tactical_launcher', 'long_launcher'), variant('motor_inf', 'guards'), variant('mg', 'heavy_mg')]);
    const optics = visionRules(rules).artillery.optics_m;
    const like = (id: string, of: string): void => {
      const [a, b] = [units.get(id)!, units.get(of)!];
      const u = (def: typeof a): Unit => ({ def, fixed: false }) as Unit;
      expect(kindOfSlot(slotOfType(a))).toBe(kindOfSlot(slotOfType(b)));
      expect([isTank(u(a)), isTube(a), isSalvo(u(a)), classMask(a), TOW.rows[a.arm], moveClassOf(rules.transport!, a), optics[a.arm]]).toEqual([isTank(u(b)), isTube(b), isSalvo(u(b)), classMask(b), TOW.rows[b.arm], moveClassOf(rules.transport!, b), optics[b.arm]]);
    };
    like('assault_gun', 'medium_tank');
    like('siege_howitzer', 'howitzer');
    like('long_launcher', 'tactical_launcher');
    like('guards', 'motor_inf');
    like('heavy_mg', 'mg');
  });

  it('says so when a row names no arm', () => {
    expect(() => load(csv.map((l) => (l.startsWith('mortar,') ? l.replace('combat,mortar', 'combat,morter') : l)))).toThrow(/"arm" must be one of/);
  });

  it('what is towed has its row in the tow table, and nothing else has', () => {
    for (const d of load(csv).units.values()) expect([d.id, d.arm in TOW.rows]).toEqual([d.id, d.towed]);
  });

  it('every type has its card, and a sign unless it is the train', () => {
    const ids = [...load(csv).units.keys()];
    expect(Object.keys(UNIT_CARDS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect([id, !!UNIT_CARDS[id].sign || id in SHIP_GLYPH]).toEqual([id, id !== 'train']);
  });
});
