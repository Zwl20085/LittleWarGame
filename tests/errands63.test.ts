import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { clearDuty, dealErrands, dutyOf, onErrand, setDuty, workersOf, type Need } from '../src/sim/engineerDuty';
import { openDefenceLine, planDrawnLines } from '../src/sim/drawnLines';
import { createMatch } from '../src/sim/sim';
import { assignJob, jobOf } from '../src/sim/structures';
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
    const road: Need = { kind: 'road', owner: 0, targets: [{ id: 5, pos: at(10) }], want: 1, reachM: 2000, takesWorks: false };
    const repair: Need = { kind: 'repair', owner: 0, targets: [{ id: 9, pos: at(300) }], want: 1, reachM: 2000, takesWorks: true };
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

  it('a breach does not take the engineer of its force who repairs a bridge', () => {
    const { w, put, at } = scene();
    const [a, b] = [put(0), put(40)];
    setDuty(a, 'repair', 9);
    const repair: Need = { kind: 'repair', owner: 0, targets: [{ id: 9, pos: at(0) }], want: 1, reachM: 2000, takesWorks: true };
    const breach: Need = { kind: 'breach', owner: 0, targets: [{ id: 20, pos: at(-30) }, { id: 21, pos: at(60) }], want: 2, reachM: 600, hands: [a.id, b.id], handsOnly: true, takesWorks: true };
    dealErrands(w, [breach, repair]);
    expect(dutyOf(a)).toEqual({ kind: 'repair', target: 9 });
    expect(dutyOf(b)).toEqual({ kind: 'breach', target: 21 }); // (the obstacle nearest to him)
  });

  it('a free engineer goes before one on a works job, however near; an errand ends the works job; a road takes nobody off one', () => {
    const { w, put, at } = scene();
    const busy = put(0);
    assignJob(busy, { id: 77 });
    const road: Need = { kind: 'road', owner: 0, targets: [{ id: 5, pos: at(0) }], want: 1, reachM: 2000, takesWorks: false };
    const charges: Need = { kind: 'demolition', owner: 0, targets: [{ id: 3, pos: at(0) }], want: 1, reachM: 2000, takesWorks: true };
    dealErrands(w, [road]);
    expect(jobOf(busy)).toBe(77);
    const free = put(500);
    dealErrands(w, [charges]);
    expect(dutyOf(free)).toEqual({ kind: 'demolition', target: 3 });
    expect(jobOf(busy)).toBe(77);
    free.manual = { type: 'move', dest: at(0), arrivedAt: null, hold: false };
    dealErrands(w, [charges]);
    expect(onErrand(free)).toBe(false);
    expect([jobOf(busy), dutyOf(busy)]).toEqual([null, { kind: 'demolition', target: 3 }]);
    clearDuty(busy);
    expect(dutyOf(busy)).toBeNull();
  });

  it('nobody is sent from beyond the reach but the one the order named', () => {
    const { w, put, at } = scene();
    const far = put(900);
    const need: Need = { kind: 'pontoon', owner: 0, targets: [{ id: 4, pos: at(0) }], want: 1, reachM: 500, takesWorks: true };
    dealErrands(w, [need]);
    expect(dutyOf(far)).toBeNull();
    dealErrands(w, [{ ...need, hands: [far.id] }]);
    expect(dutyOf(far)?.kind).toBe('pontoon');
  });

  it('the force\'s own engineer is on another errand: a breach takes a free one near it', () => {
    const { w, put, at } = scene();
    const own = put(0);
    const free = put(30);
    const road: Need = { kind: 'road', owner: 0, targets: [{ id: 5, pos: at(0) }], want: 1, reachM: 2000, takesWorks: false };
    dealErrands(w, [road]);
    expect(dutyOf(own)?.kind).toBe('road');
    dealErrands(w, [road, { kind: 'breach', owner: 0, targets: [{ id: 20, pos: at(-30) }], want: 1, reachM: 600, hands: [own.id], handsOnly: true, takesWorks: true }]);
    expect([dutyOf(own)?.kind, dutyOf(free)?.kind]).toEqual(['road', 'breach']);
  });

  it('an engineer named to a drawn line keeps his errand and goes back to the line after it', () => {
    const { w, put } = scene();
    const f = w.factions[0];
    const e = put(0);
    const hq = w.hqPos(0);
    const inward = hq.x < w.terrain.width / 2 ? 1 : -1;
    const r = openDefenceLine(w, f, { points: [{ x: hq.x + inward * 300, z: hq.z - 80 }, { x: hq.x + inward * 300, z: hq.z + 80 }], template: 'trench3', manual: true });
    if (!r.ok) throw new Error(`line refused: ${r.reason}`);
    r.line.engineers = [e.id];
    f.m = 1e5; f.p = 1e5;
    const look = (): void => { w.tick += 5 * w.tickHz; planDrawnLines(w, f); };
    look();
    expect(dutyOf(e)?.kind).toBe('works');
    setDuty(e, 'repair', 9);
    look();
    expect(dutyOf(e)).toEqual({ kind: 'repair', target: 9 });
    clearDuty(e);
    look();
    expect(dutyOf(e)?.kind).toBe('works');
  });
});
