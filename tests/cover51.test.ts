import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { COVER, type CoverLevel } from '../src/sim/config';
import { coverAgainst, NEAR_COVER } from '../src/sim/damage';
import { extentAlong, shieldBuilding } from '../src/sim/buildings';
import { SHELTER } from '../src/sim/shelter';
import { ARTY } from '../src/sim/combat';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';

/** 5.1: cover protects about half as much as in 5.0; merely standing near a house gives little. */
const data = loadGameData();
/** 5.0 protection (1 - multiplier) per level: hit, direct, blast. */
const OLD: Record<CoverLevel, [number, number, number]> = { 0: [0, 0, 0], 1: [0.2, 0.1, 0.1], 2: [0.4, 0.25, 0.25], 3: [0.55, 0.35, 0.45] };

describe('5.1 cover reduction', () => {
  it('every cover level keeps half of its 5.0 hit / direct / blast protection', () => {
    for (const lvl of [0, 1, 2, 3] as CoverLevel[]) {
      const c = COVER[lvl];
      expect(1 - c.hit).toBeCloseTo(OLD[lvl][0] / 2, 6);
      expect(1 - c.direct).toBeCloseTo(OLD[lvl][1] / 2, 6);
      expect(1 - c.blast).toBeCloseTo(OLD[lvl][2] / 2, 6);
    }
    // Direct fire on the best cover: 71 % of the damage stopped in 5.0, 40 % now.
    expect(1 - COVER[3].hit * COVER[3].direct).toBeCloseTo(0.4019, 3);
  });

  it('inside a building the blast is cut by 35 % (5.0: 70 %); the gunners estimate it the same way', () => {
    expect(SHELTER.insideBlastMul).toBe(0.65);
    expect(ARTY.housedExposure).toBe(SHELTER.insideBlastMul);
  });

  it('a squad in the lee of a house, or in town, is only at light cover', () => {
    expect(NEAR_COVER.lee).toBe(1);
    expect(NEAR_COVER.terrain).toBe(1);
    const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
    const w = m.world;
    const t = w.terrain;
    const k = t.buildings.findIndex((b) => {
      if (b.kind !== 'house') return false;
      const ux = Math.cos(-b.rot);
      const uz = Math.sin(-b.rot);
      const e = extentAlong(b, ux, uz) + 1.8;
      if (t.buildingH(b.x + ux * e, b.z + uz * e) !== 0) return false;
      for (let s = e; s <= e + 40; s += 2) if (t.buildingH(b.x - ux * s, b.z - uz * s) !== 0) return false;
      return t.groundAt(b.x - ux * (e + 40), b.z - uz * (e + 40)) !== Ground.Water;
    });
    expect(k).toBeGreaterThanOrEqual(0);
    const b = t.buildings[k];
    const ux = Math.cos(-b.rot);
    const uz = Math.sin(-b.rot);
    const e = extentAlong(b, ux, uz) + 1.8;
    const lee: V2 = { x: b.x + ux * e, z: b.z + uz * e };
    const enemy: V2 = { x: b.x - ux * (e + 40), z: b.z - uz * (e + 40) };
    const sq: Unit = w.spawnUnit(0, 'infantry', lee, 0);
    sq.pos.x = lee.x; sq.pos.z = lee.z;
    sq.cover = t.coverAt(lee.x, lee.z);
    expect(sq.cover).toBe(3);
    expect(shieldBuilding(w, sq.pos, enemy)).toBe(k);
    expect(coverAgainst(w, sq, enemy)).toBe(1);
    // Town ground (terrain cover 2) is capped the same way.
    sq.cover = 2;
    expect(coverAgainst(w, sq, enemy)).toBe(1);
  });
});
