import { beforeAll, describe, expect, it } from 'vitest';
import { STREET_LINK, STREET_SPECIES, YARD_SPECIES, NO_TOWN_TREES, clearNear, townTreePlants, townTreeSink, type TownTreePoint } from '../src/render/vegetation/townTrees';
import { vegArtEnabled } from '../src/render/vegetation/manifest';

// Two streets 200 m apart (10 m spacing), yards and an orchard corner.
const streetA: TownTreePoint[] = Array.from({ length: 20 }, (_, i) => ({ x: 100 + i * 10, z: 100, scale: 1, kind: 'street' }));
const streetB: TownTreePoint[] = Array.from({ length: 20 }, (_, i) => ({ x: 100 + i * 10, z: 300, scale: 1, kind: 'street' }));
const yards: TownTreePoint[] = Array.from({ length: 60 }, (_, i) => ({ x: 400 + (i % 10) * 23, z: 100 + Math.floor(i / 10) * 31, scale: 0.8, kind: 'yard' }));
const fruit: TownTreePoint[] = Array.from({ length: 12 }, (_, i) => ({ x: 50 + (i % 4) * 8, z: 500 + Math.floor(i / 4) * 8, scale: 1, kind: 'fruit' }));
const all = [...streetA, ...streetB, ...yards, ...fruit];

describe('town trees: placement', () => {
  const plants = townTreePlants(all);

  it('one plant per valid point, deterministic', () => {
    expect(plants.length).toBe(all.length);
    expect(townTreePlants(all)).toEqual(plants);
    for (const [p, q] of plants.map((p, i) => [p, all[i]] as const)) { expect(p.x).toBe(q.x); expect(p.z).toBe(q.z); }
  });

  it('drops invalid points', () => {
    const bad = [{ x: NaN, z: 1, scale: 1, kind: 'yard' }, { x: 1, z: 1, scale: 0, kind: 'yard' }, { x: 1, z: 1, scale: 1, kind: 'palm' }] as unknown as TownTreePoint[];
    expect(townTreePlants([...bad, ...fruit]).length).toBe(fruit.length);
  });

  it('fruit points are orchard trees', () => {
    for (const p of plants.slice(-fruit.length)) expect(p.sp).toBe('fruit');
  });

  it('a street is one tidy deciduous species, streets can differ', () => {
    const a = new Set(plants.slice(0, 20).map((p) => p.sp));
    const b = new Set(plants.slice(20, 40).map((p) => p.sp));
    expect(a.size).toBe(1);
    expect(b.size).toBe(1);
    for (const s of [...a, ...b]) expect(STREET_SPECIES).toContain(s);
    expect(STREET_SPECIES).toContain('poplar');
    expect(STREET_LINK).toBeGreaterThan(10);
  });

  it('yards mix smaller trees', () => {
    const y = plants.slice(40, 100);
    const kinds = new Set(y.map((p) => p.sp));
    expect(kinds.size).toBeGreaterThanOrEqual(3);
    for (const p of y) { expect(YARD_SPECIES).toContain(p.sp); expect(p.scale).toBeLessThan(0.8); }
  });

  it('clearNear removes only trees within r', () => {
    const left = clearNear(plants, 150, 100, 25);
    expect(left.length).toBe(plants.length - 5);
    for (const p of left) expect(Math.hypot(p.x - 150, p.z - 100)).toBeGreaterThan(25);
  });
});

describe('town trees: the hook on VegetationArt', () => {
  let Art: typeof import('../src/render/vegetation/vegetationArt').VegetationArt;
  beforeAll(async () => {
    (globalThis as { location?: { search: string } }).location ??= { search: '' };
    Art = (await import('../src/render/vegetation/vegetationArt')).VegetationArt;
  });
  const terrain = { width: 1000, depth: 1000, maxHeight: 40, groundAt: () => 0, heightAt: () => 0, trees: [], towns: [] };
  const make = (): InstanceType<typeof Art> => new Art(terrain, () => 0, { showOld: () => undefined });

  it('keeps the set before load, replaces it on a second call, clears near a point', () => {
    const v = make();
    expect(v.townTreesActive).toBe(true);
    v.setTownTrees(all);
    expect(v.townTreeCount).toBe(all.length);
    v.setTownTrees(fruit);
    expect(v.townTreeCount).toBe(fruit.length);
    v.clearTownTreesNear(50, 500, 1);
    expect(v.townTreeCount).toBe(fruit.length - 1);
  });

  it('reports inactive while switched off (A/B) and tells a listener', () => {
    const v = make();
    const seen: boolean[] = [];
    v.onTownTreesActive((on) => seen.push(on));
    v.setEnabled(false);
    expect(v.townTreesActive).toBe(false);
    v.setEnabled(true);
    expect(seen).toEqual([false, true]);
  });

  it('?veg=old: no vegetation, the sink is a no-op that reports false', () => {
    expect(vegArtEnabled('?veg=old')).toBe(false);
    const sink = townTreeSink(null);
    expect(sink).toBe(NO_TOWN_TREES);
    sink.setTownTrees(all);
    sink.clearTownTreesNear(0, 0, 100);
    expect(sink.townTreesActive).toBe(false);
    const v = make();
    expect(townTreeSink(v)).toBe(v);
  });
});
