import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { HOME } from '../src/sim/commandTable';
import { createMatch } from '../src/sim/sim';
import { jobOf } from '../src/sim/structures';
import { isLabourSite, planStructures } from '../src/sim/fortplans';
import { addBay, isBay } from '../src/sim/fieldworks';
import { addSuppression } from '../src/sim/damage';
import { refreshTrenchSlot } from '../src/sim/trenchSlots';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { CELL } from '../src/sim/trenchLine';
import { worldLineProbe } from '../src/sim/trenchProbe';
import type { Fort } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 fieldworks: engineer job priority, traced capital line, labour detachments. */
const data = loadGameData();

function smallWorld(seed = 7): World {
  return createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
}

describe('traced capital line', () => {
  function runPlans(w: World, seconds: number): void {
    const f = w.factions[0];
    f.p = 1e5;
    f.m = 1e5;
    for (let t = 0; t < seconds; t += 5) {
      w.tick += 5 * w.tickHz;
      planStructures(w, f);
    }
  }

  for (const seed of [7, 11, 23]) {
    it(`is a chain of short bays clear of roads, rail, water and houses (seed ${seed})`, () => {
      const w = smallWorld(seed);
      runPlans(w, 240);
      const hq = w.hqPos(0);
      const bays = w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, hq) < HOME.worksRadiusM);
      expect(bays.length).toBeGreaterThan(3);
      const probe = worldLineProbe(w);
      for (const b of bays) {
        expect(isBay(b)).toBe(true);
        for (let k = 0; k <= 10; k++) {
          const x = b.start!.x + ((b.end!.x - b.start!.x) * k) / 10;
          const z = b.start!.z + ((b.end!.z - b.start!.z) * k) / 10;
          // Ignore the pillboxes the plan put down meanwhile (the probe treats them as hard).
          const c = probe.cell(x, z);
          if (c !== CELL.free) expect(w.forts.some((p) => p.kind === 'pillbox' && dist(p.pos, { x, z }) < 9)).toBe(true);
        }
      }
      // Connected: most bays share an end with another bay.
      const joined = (b: Fort): boolean => bays.some((o) => o !== b && (dist(o.start!, b.end!) < 0.01 || dist(o.end!, b.start!) < 0.01));
      expect(bays.filter(joined).length / bays.length).toBeGreaterThan(0.7);
    }, 60_000);
  }

  it('the quiet capital is built by labour, without engineers or riflemen', () => {
    const w = smallWorld();
    const f = w.factions[0];
    for (const u of w.units.values()) if (u.owner === 1) u.hp = 0;
    runPlans(w, 120);
    const hq = w.hqPos(0);
    const bays = w.forts.filter((x) => x.owner === 0 && x.kind === 'trench' && dist(x.pos, hq) < HOME.worksRadiusM);
    expect(bays.some((b) => b.progress > 0)).toBe(true);
    for (const u of w.units.values()) {
      if (u.owner !== 0) continue;
      const j = jobOf(w, u);
      if (j !== null) expect(bays.some((b) => b.id === j)).toBe(false);
    }
    const open = bays.filter((b) => b.progress < 1);
    expect(open.length === 0 || open.some((b) => isLabourSite(w, b))).toBe(true);
    expect(f.alive).toBe(true);
  });
});

describe('trench suppression', () => {
  it('a squad in a slot takes the tier share of suppression, one beside it all of it', () => {
    const w = smallWorld();
    const hq = w.hqPos(0);
    const a = { x: hq.x - 100, z: hq.z - 120 };
    addBay(w, 0, a, { x: a.x + 15, z: a.z }, Math.PI / 2).progress = 1;
    const [u, v] = [...w.unitsOf(0)].filter((x) => x.def.kind === 'infantry');
    for (const [x, p] of [[u, { x: a.x + 7, z: a.z }], [v, { x: a.x + 7, z: a.z - 9 }]] as const) {
      x.pos.x = p.x; x.pos.z = p.z; x.moving = false; x.fortId = null; x.suppression = 0;
      refreshTrenchSlot(w, x);
    }
    addSuppression(w, u, 20);
    addSuppression(w, v, 20);
    expect(u.suppression).toBeCloseTo(20 * FIELDWORKS_TABLE.protection.fire.suppression);
    expect(v.suppression).toBeCloseTo(20);
  });
});
