import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { beltStrength } from '../src/sim/beltLines';
import { newBay } from '../src/sim/fieldworks';
import { strengthAt } from '../src/sim/strength';
import { createMatch } from '../src/sim/sim';
import type { Fort } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 5.2 what a fortified line is worth (strength.strengthAt, beltLines.beltStrength). No game is run. */
const data = loadGameData();
let w: World;
beforeEach(() => {
  w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 10 }).world;
});
describe('strength of a fortified line', () => {
  it('counts built-in works once, through the belt, and only when something there is known', () => {
    const at = { ...w.objectives.find((o) => o.owner < 0)!.pos };
    for (const u of w.unitsOf(1)) u.hp = 0;
    w.removeDead();
    w.forts.length = 0;
    const bay = newBay(w, 1, { x: at.x - 8, z: at.z }, { x: at.x + 8, z: at.z }, 0, 1);
    const crew = w.spawnUnit(1, 'mg', at, { fixed: true });
    const nest: Fort = { ...bay, id: bay.id + 1, kind: 'mg_nest', bayId: bay.id, pos: at, hp: 2400, maxHp: 2400, occupant: crew.id };
    w.forts.push(bay, nest);
    w.spatial.rebuild(w.aliveUnits);
    const belt = beltStrength(w, 1, at, at, 100).value;
    expect(belt).toBeGreaterThan(0);
    expect(strengthAt(w, 0, at, 100)).toBe(belt);
    nest.hp /= 2;
    expect(strengthAt(w, 0, at, 100)).toBeCloseTo(belt / 2);
    crew.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(strengthAt(w, 0, at, 100)).toBe(0);
  });
});

