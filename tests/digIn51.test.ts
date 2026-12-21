import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { bayCostP, digBay, digInBayCostP, digMoraleMul, isDigInBay, markDigIn, newBay, noBuildEnemyMFor } from '../src/sim/fieldworks';
import { STRUCT, underFire } from '../src/sim/structures';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 soak round: AI fronts finish their own dig-in lines (cost, morale, contact distance). */
const data = loadGameData();

function setup(scale: number): { w: World; p: V2; toward: number } {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: scale });
  const w = m.world;
  const hq = w.hqPos(0);
  const toward = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
  return { w, p: { x: hq.x + Math.cos(toward) * 300, z: hq.z + Math.sin(toward) * 300 }, toward };
}

const at = (p: V2, h: number, d: number): V2 => ({ x: p.x + Math.cos(h) * d, z: p.z + Math.sin(h) * d });

function bayAt(w: World, p: V2, toward: number) {
  const a = at(p, toward + Math.PI / 2, 6);
  const b = at(p, toward - Math.PI / 2, 6);
  const fort = newBay(w, 0, a, b, toward);
  w.forts.push(fort);
  return fort;
}

describe('5.1 front dig-in (soak round)', () => {
  it('a: a front dig-in bay costs digIn.costShare (0.3) of a zone / capital bay', () => {
    const { w, p, toward } = setup(36);
    const a = at(p, toward + Math.PI / 2, 6);
    const b = at(p, toward - Math.PI / 2, 6);
    expect(FIELDWORKS_TABLE.digIn.costShare).toBe(0.3);
    expect(digInBayCostP(w, a, b)).toBeCloseTo(bayCostP(w, a, b) * 0.3, 9);
    // A 320 m line (~26 bays of 12.5 m) at scale 36: ~2,000 P in full, ~600 P dug in.
    expect(bayCostP(w, a, b) * (320 / 12)).toBeGreaterThan(1500);
    expect(digInBayCostP(w, a, b) * (320 / 12)).toBeLessThan(700);
  });

  it('b: a suppressed digger digs at half rate, a pinned one adds nothing and drops the job', () => {
    const { w, p, toward } = setup(10);
    const fort = bayAt(w, p, toward);
    const u: Unit = w.spawnUnit(0, 'infantry', p, w.factions[0].fronts[0].id);
    u.pos.x = p.x; u.pos.z = p.z;
    const step = (state: Unit['moraleState']): number => {
      u.moraleState = state;
      const before = fort.progress;
      digBay(u, fort, () => undefined, () => undefined);
      return fort.progress - before;
    };
    const normal = step('normal');
    expect(normal).toBeGreaterThan(0);
    expect(step('suppressed')).toBeCloseTo(normal * 0.5, 9);
    expect(step('pinned')).toBe(0);
    expect(digMoraleMul({ ...u, moraleState: 'suppressed', routing: true } as Unit)).toBe(0);
    w.spatial.rebuild(w.aliveUnits);
    u.moraleState = 'suppressed';
    u.suppression = 60;
    expect(underFire(w, u, fort)).toBe(false);
    u.moraleState = 'pinned';
    expect(underFire(w, u, fort)).toBe(true);
  });

  it('c: a dig-in bay is worked down to 70 m from a known enemy; other works keep 150 m', () => {
    const { w, p, toward } = setup(10);
    const fort = bayAt(w, p, toward);
    const other = bayAt(w, at(p, toward + Math.PI / 2, 40), toward);
    markDigIn(w, fort);
    expect(isDigInBay(w, fort)).toBe(true);
    expect(isDigInBay(w, other)).toBe(false);
    expect(noBuildEnemyMFor(w, fort, STRUCT.noBuildEnemyM)).toBe(FIELDWORKS_TABLE.digIn.noBuildEnemyM);
    expect(FIELDWORKS_TABLE.digIn.noBuildEnemyM).toBe(70);
    expect(noBuildEnemyMFor(w, other, STRUCT.noBuildEnemyM)).toBe(150);
    const u: Unit = w.spawnUnit(0, 'infantry', p, w.factions[0].fronts[0].id);
    u.pos.x = p.x; u.pos.z = p.z;
    w.spawnUnit(1, 'infantry', at(p, toward, 100), w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    expect(underFire(w, u, fort)).toBe(false);
    expect(underFire(w, u, other)).toBe(true);
  });
});
