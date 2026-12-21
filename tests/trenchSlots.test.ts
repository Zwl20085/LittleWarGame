import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { absorbHit, garrisonBlastMul } from '../src/sim/structures';
import { addBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { nearestTrenchSlot, refreshTrenchSlot, slotOf, trenchProtection, trenchSlotsForLine } from '../src/sim/trenchSlots';
import type { Fort, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 trench slots and protection (trenchSlots.ts, structures.absorbHit / garrisonBlastMul hooks). */
const data = loadGameData();
const T = FIELDWORKS_TABLE;

function smallWorld(): World {
  return createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
}

/** A straight fire trench of 14 finished bays (about 210 m) along +x, 120 m south of HQ 0, facing +z (north). */
function line(w: World, progress = 1): { a: V2; b: V2; bays: Fort[] } {
  const hq = w.hqPos(0);
  const L = 14 * T.bayM;
  const a = { x: hq.x - 100, z: hq.z - 120 };
  const b = { x: a.x + L, z: a.z };
  const bays: Fort[] = [];
  for (let i = 0; i < 14; i++) {
    const f = addBay(w, 0, { x: a.x + i * T.bayM, z: a.z }, { x: a.x + (i + 1) * T.bayM, z: a.z }, Math.PI / 2);
    f.progress = progress;
    bays.push(f);
  }
  return { a, b, bays };
}

function put(w: World, u: Unit, p: V2): void {
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.moving = false;
  u.fortId = null;
  w.spatial.rebuild([...w.units.values()]);
  refreshTrenchSlot(w, u);
}

const foot = (w: World, owner: number, k = 0): Unit => [...w.unitsOf(owner)].filter((u) => u.def.kind === 'infantry')[k];

describe('trench slots', () => {
  it('a defended line of N squads gets N slots spaced by the infantry spacing', () => {
    const w = smallWorld();
    const { a, b } = line(w);
    for (const n of [1, 3, 5, 7]) {
      const s = trenchSlotsForLine(w, 0, a, b, n);
      expect(s.length).toBe(n);
      for (let i = 1; i < s.length; i++) {
        const d = Math.hypot(s[i].pos.x - s[i - 1].pos.x, s[i].pos.z - s[i - 1].pos.z);
        expect(d).toBeGreaterThanOrEqual(T.slotSpacingM - T.bayM * 0.25);
        expect(d).toBeLessThanOrEqual(T.slotSpacingM + T.bayM);
      }
      for (const x of s) expect(x.facing).toBeCloseTo(Math.PI / 2);
    }
    // A 210 m line cannot hold 20 squads at the infantry interval: it gives what fits.
    expect(trenchSlotsForLine(w, 0, a, b, 20).length).toBeLessThanOrEqual(9);
  });

  it('nearestTrenchSlot gives a free bay on the axis and skips a taken one', () => {
    const w = smallWorld();
    const { a } = line(w);
    const p = { x: a.x + 50, z: a.z + 10 };
    const s1 = nearestTrenchSlot(w, p.x, p.z, 0, 60)!;
    expect(s1).not.toBeNull();
    expect(Math.abs(s1.pos.z - a.z)).toBeLessThan(0.01);
    put(w, foot(w, 0), s1.pos);
    const s2 = nearestTrenchSlot(w, p.x, p.z, 0, 60)!;
    expect(s2.fortId).not.toBe(s1.fortId);
    expect(nearestTrenchSlot(w, p.x + 2000, p.z, 0, 60)).toBeNull();
  });

  it('protects only a stopped squad standing in a slot', () => {
    const w = smallWorld();
    const { a } = line(w);
    const inSlot = foot(w, 0, 0);
    const near = foot(w, 0, 1);
    put(w, inSlot, { x: a.x + 56.25, z: a.z + 1 });
    put(w, near, { x: a.x + 80, z: a.z - 8 });
    expect(slotOf(w, inSlot)).not.toBeNull();
    expect(slotOf(w, near)).toBeNull();
    const p = T.protection.fire;
    expect(absorbHit(w, inSlot, 100, 5, 1)).toBeCloseTo(100 * p.smallArms);
    expect(absorbHit(w, inSlot, 100, 80, 1)).toBeCloseTo(100 * p.directHit);
    expect(garrisonBlastMul(inSlot, 10)).toBeCloseTo(p.splash);
    expect(garrisonBlastMul(inSlot, 1)).toBeCloseTo(p.directHit);
    expect(absorbHit(w, near, 100, 5, 1)).toBe(100);
    expect(garrisonBlastMul(near, 10)).toBeNull();
    // Within the coordinator's cap: <= 35 % off small arms, <= 45 % off splash, none off direct hits.
    for (const tier of Object.values(T.protection)) {
      expect(tier.smallArms).toBeGreaterThanOrEqual(0.65);
      expect(tier.splash).toBeGreaterThanOrEqual(0.55);
      expect(tier.directHit).toBe(1);
    }
    inSlot.moving = true;
    expect(trenchProtection(inSlot)).toBeNull();
  });

  it('a scrape (trench being dug) shelters from splash only', () => {
    const w = smallWorld();
    const { a } = line(w, 0.5);
    const u = foot(w, 0);
    put(w, u, { x: a.x + 30, z: a.z });
    expect(trenchProtection(u)).toEqual(T.protection.scrape);
    expect(absorbHit(w, u, 100, 5, 1)).toBe(100);
  });

  it('a captured trench works for the new side, turned round and weaker', () => {
    const w = smallWorld();
    const { a, b } = line(w);
    const e = foot(w, 1);
    put(w, e, { x: a.x + 30, z: a.z });
    const s = slotOf(w, e)!;
    expect(s.facing).toBeCloseTo(Math.PI / 2 + Math.PI);
    const sa = 1 - (1 - T.protection.fire.smallArms) * T.capturedShare;
    expect(absorbHit(w, e, 100, 5, 0)).toBeCloseTo(100 * sa);
    expect(trenchSlotsForLine(w, 1, a, b, 2).every((x) => Math.abs(x.facing - (Math.PI / 2 + Math.PI)) < 1e-9)).toBe(true);
  });

  it('a communication trench gives no fire slot and splash cover only', () => {
    const w = smallWorld();
    const hq = w.hqPos(0);
    const a = { x: hq.x + 300, z: hq.z - 200 };
    addBay(w, 0, a, { x: a.x, z: a.z + 12.5 }, Math.PI / 2).progress = 1;
    expect(nearestTrenchSlot(w, a.x, a.z + 6, 0, 30)).toBeNull();
    const u = foot(w, 0);
    put(w, u, { x: a.x, z: a.z + 6 });
    expect(trenchProtection(u)!.smallArms).toBe(1);
    expect(trenchProtection(u)!.splash).toBe(T.protection.fire.splash);
  });
});
