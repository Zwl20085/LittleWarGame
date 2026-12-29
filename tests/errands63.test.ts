import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { clearDuty, dealErrands, dutyOf, onErrand, setDuty, workersOf, type Need } from '../src/sim/engineerDuty';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** One book of who works on what (engineerDuty.ts): nobody has two jobs, whoever asks. */
function scene(): { w: World; put: (dx: number) => Unit; at: (dx: number) => { x: number; z: number } } {
  const w = createMatch(loadGameData(), { mapId: 'greystone_pinecreek', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  const hq = w.hqPos(0);
  const at = (dx: number): { x: number; z: number } => ({ x: hq.x + dx, z: hq.z });
  return { w, at, put: (dx) => { const u = w.spawnUnit(0, 'engineer', at(dx)); u.pos.x = at(dx).x; u.pos.z = at(dx).z; return u; } };
}

describe('who goes on which errand', () => {
  it('two needs and one engineer: the first in the order has him, the other waits; the need gone, he is free and takes it', () => {
    const { w, put, at } = scene();
    const e = put(0);
    const road: Need = { kind: 'road', owner: 0, targets: [{ id: 5, pos: at(10) }], want: 1, reachM: 2000 };
    const repair: Need = { kind: 'repair', owner: 0, targets: [{ id: 9, pos: at(300) }], want: 1, reachM: 2000 };
    dealErrands(w, [road, repair]);
    expect(dutyOf(e)).toEqual({ kind: 'repair', target: 9 });
    expect(workersOf(w, 0, 'road', 5)).toEqual([]);
    dealErrands(w, [road]);
    expect(dutyOf(e)).toEqual({ kind: 'road', target: 5 });
    // (who is on an errand stays on it, also for one that comes before it)
    dealErrands(w, [road, repair]);
    expect(dutyOf(e)).toEqual({ kind: 'road', target: 5 });
    dealErrands(w, []);
    expect(dutyOf(e)).toBeNull();
  });

  it('a job of a higher level is served first, whatever its kind', () => {
    const { w, put, at } = scene();
    const e = put(0);
    const repair: Need = { kind: 'repair', owner: 0, targets: [{ id: 9, pos: at(10) }], want: 1, reachM: 2000 };
    const road: Need = { kind: 'road', owner: 0, targets: [{ id: 5, pos: at(300) }], want: 1, reachM: 2000, level: 3 };
    dealErrands(w, [repair, road]);
    expect(dutyOf(e)).toEqual({ kind: 'road', target: 5 });
  });

  it('of several targets each takes the one nearest to him; who is on another errand is left on it', () => {
    const { w, put, at } = scene();
    const [a, b, c] = [put(0), put(40), put(-40)];
    setDuty(a, 'repair', 9);
    const repair: Need = { kind: 'repair', owner: 0, targets: [{ id: 9, pos: at(0) }], want: 1, reachM: 2000 };
    const rail: Need = { kind: 'rail', owner: 0, targets: [{ id: 20, pos: at(-60) }, { id: 21, pos: at(60) }], want: 2, reachM: 600 };
    dealErrands(w, [rail, repair]);
    expect(dutyOf(a)).toEqual({ kind: 'repair', target: 9 });
    expect([dutyOf(b), dutyOf(c)]).toEqual([{ kind: 'rail', target: 21 }, { kind: 'rail', target: 20 }]);
  });

  it('a direct order of the player ends the errand and keeps him off the next', () => {
    const { w, put, at } = scene();
    const e = put(0);
    const need: Need = { kind: 'demolition', owner: 0, targets: [{ id: 3, pos: at(0) }], want: 1, reachM: 2000 };
    dealErrands(w, [need]);
    expect(onErrand(e)).toBe(true);
    clearDuty(e);
    e.manual = { type: 'move', dest: at(0), arrivedAt: null, hold: false };
    dealErrands(w, [need]);
    expect(onErrand(e)).toBe(false);
  });

  it('nobody is sent from beyond the reach but the one the order named', () => {
    const { w, put, at } = scene();
    const far = put(900);
    const need: Need = { kind: 'pontoon', owner: 0, targets: [{ id: 4, pos: at(0) }], want: 1, reachM: 500 };
    dealErrands(w, [need]);
    expect(dutyOf(far)).toBeNull();
    dealErrands(w, [{ ...need, hands: [far.id] }]);
    expect(dutyOf(far)?.kind).toBe('pontoon');
  });
});
