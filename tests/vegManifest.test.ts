import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  VEG_MANIFEST_VERSION, VegManifestError, parseVegAsset, parseVegIndex, vegArtEnabled, vegSeasonFromSearch,
} from '../src/render/vegetation/manifest';
import { SPECIES } from '../src/render/vegetation/placement';

const species = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  family: 'broadleaf', evergreen: false, height: 10.5, radius: 4.4, crownY: 6.6, crownR: 4.4,
  levels: [{ mesh: 'oak_0', triangles: 948 }, { mesh: 'oak_1', triangles: 126 }], ...over,
});
const asset = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'trees', kind: 'species', glb: 'trees.glb', albedo: 'veg_albedo.webp', normal: 'veg_normal.webp',
  species: { oak: species() }, ...over,
});
const read = (f: string): unknown => JSON.parse(readFileSync(`public/assets/vegetation/${f}`, 'utf8'));

describe('vegetation manifest', () => {
  it('parses the index and a species set', () => {
    expect(parseVegIndex({ version: VEG_MANIFEST_VERSION, assets: ['trees', 'shrubs'] }).assets).toEqual(['trees', 'shrubs']);
    const a = parseVegAsset(asset());
    expect(a.species.oak.levels.map((l) => l.mesh)).toEqual(['oak_0', 'oak_1']);
    expect(a.species.oak.family).toBe('broadleaf');
    expect(a.species.oak.crownR).toBe(4.4);
  });

  it('rejects a wrong version, odd ids and an empty list', () => {
    expect(() => parseVegIndex({ version: 2, assets: ['trees'] })).toThrow(VegManifestError);
    expect(() => parseVegIndex({ version: 1, assets: ['../trees'] })).toThrow(/plain id/);
    expect(() => parseVegIndex({ version: 1, assets: [] })).toThrow(VegManifestError);
  });

  it('accepts only plain file names', () => {
    for (const bad of ['../x.glb', 'a/b.glb', '/x.glb', 'http://x/y.glb', 'a\\b.glb', '']) {
      expect(() => parseVegAsset(asset({ glb: bad }))).toThrow(VegManifestError);
      expect(() => parseVegAsset(asset({ albedo: bad }))).toThrow(VegManifestError);
    }
  });

  it('checks species: known id, family, 1-2 levels, integer triangles, positive sizes', () => {
    expect(() => parseVegAsset(asset({ species: { baobab: species() } }))).toThrow(/unknown species/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ family: 'cactus' }) } }))).toThrow(/family/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ levels: [] }) } }))).toThrow(/levels/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ levels: [1, 2, 3].map((k) => ({ mesh: `m${k}`, triangles: 3 })) }) } }))).toThrow(/levels/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ levels: [{ mesh: 'oak_0', triangles: 2.5 }] }) } }))).toThrow(/integer/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ height: 0 }) } }))).toThrow(/height/);
    expect(() => parseVegAsset(asset({ species: { oak: species({ evergreen: 'yes' }) } }))).toThrow(/evergreen/);
    expect(() => parseVegAsset(asset({ species: {} }))).toThrow(/empty/);
    expect(() => parseVegAsset(asset({ kind: 'kit' }))).toThrow(/kind/);
  });

  it('`?veg=old` keeps the 4.x vegetation; `?season=` picks the season (summer default)', () => {
    expect(vegArtEnabled('?veg=old')).toBe(false);
    expect(vegArtEnabled('?quick&veg=new')).toBe(true);
    expect(vegArtEnabled('')).toBe(true);
    expect(vegSeasonFromSearch('')).toBe('summer');
    expect(vegSeasonFromSearch('?season=winter')).toBe('winter');
    expect(vegSeasonFromSearch('?season=autumn')).toBe('autumn');
    expect(vegSeasonFromSearch('?season=spring')).toBe('spring');
    expect(vegSeasonFromSearch('?season=monsoon')).toBe('summer');
  });

  it('the shipped assets parse and cover every species the placement uses', () => {
    const idx = parseVegIndex(read('manifest.json'));
    const assets = idx.assets.map((a) => parseVegAsset(read(`${a}.json`)));
    const shipped = new Set(assets.flatMap((a) => Object.keys(a.species)));
    expect(SPECIES.filter((s) => !shipped.has(s))).toEqual([]);
    for (const a of assets) {
      for (const sp of Object.values(a.species)) {
        // Level 1 is the cheap one: always far fewer triangles than level 0.
        if (sp.levels.length === 2) expect(sp.levels[1].triangles).toBeLessThan(sp.levels[0].triangles / 2);
      }
    }
  });
});
