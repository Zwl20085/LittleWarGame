import { describe, expect, it } from 'vitest';
import { farFadeBand, RURAL_FADE_PPM, ruralFade, townKind, townOf, VILLAGE_FADE_PPM } from '../src/render/buildings/ruralFade';
import { generateMap } from '../src/sim/mapgen';
import type { TownDef } from '../src/sim/mapdef';
import { Terrain, type Building } from '../src/sim/terrain';

/** 5.1 whole-map speckle: village-kind settlement buildings fade like the countryside, on a lower band. */

const house = (x: number, z: number): Building => ({ x, z, w: 8, d: 6, h: 5, rot: 0, kind: 'house' });

describe('townOf / townKind', () => {
  const towns: TownDef[] = [
    { x: 0, z: 0, r: 100, buildings: 12, kind: 'village' },
    { x: 150, z: 0, r: 120, buildings: 60, kind: 'town' },
    { x: 1000, z: 0, r: 80, buildings: 20 },
  ];
  it('picks the disc that holds the building most centrally, none outside every disc', () => {
    expect(townOf(towns, house(10, 0))).toBe(towns[0]);
    // In both discs: 0.9 r of the village, 0.5 r of the town.
    expect(townOf(towns, house(90, 0))).toBe(towns[1]);
    expect(townOf(towns, house(500, 500))).toBeUndefined();
  });
  it('reads the kind as the terrain layout does (no kind: more than 40 buildings is a town)', () => {
    expect(townKind(towns[2])).toBe('village');
    expect(townKind({ ...towns[2], buildings: 41 })).toBe('town');
  });
});

describe('VILLAGE_FADE_PPM', () => {
  it('is a slightly lower band than the countryside: a village is whole down to ~0.7 px/m', () => {
    expect(VILLAGE_FADE_PPM[1]).toBeLessThan(RURAL_FADE_PPM[1]);
    expect(VILLAGE_FADE_PPM[0]).toBeLessThan(RURAL_FADE_PPM[0]);
    expect(ruralFade(0.7, VILLAGE_FADE_PPM)).toBe(1);
    expect(ruralFade(0.3, VILLAGE_FADE_PPM)).toBe(0);
  });
});

describe('farFadeBand on a generated map', () => {
  it('village houses fade on the village band, town and city buildings never, the countryside on its own band', () => {
    const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
    const count = { village: 0, settled: 0, rural: 0 };
    for (const b of t.buildings) {
      const band = farFadeBand(t.def, b);
      const tw = townOf(t.def.towns, b);
      if (band === RURAL_FADE_PPM) count.rural++;
      else if (band === VILLAGE_FADE_PPM) {
        count.village++;
        expect(tw && townKind(tw)).toBe('village');
      } else {
        expect(band).toBeNull();
        // Town / city street grids may reach past r (no disc then): drawn at every zoom all the same.
        if (tw) expect(townKind(tw)).not.toBe('village');
        count.settled++;
      }
    }
    expect(count.village).toBeGreaterThan(20);
    expect(count.settled).toBeGreaterThan(20);
    expect(count.rural).toBeGreaterThan(20);
  });
});
