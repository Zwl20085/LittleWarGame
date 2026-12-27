import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COUNTRYSIDE_AB, countrysideLanes, countrysideStats, countrysideWorn, ruralSite } from '../src/sim/countryside';
import { generateMap, type GenOptions } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { cacheUse, freshMaps } from './mapCache/store';

/** The maps the tests share (tests/mapCache) are the maps the game generates, and nobody gets another test's copy. */
const OPT: GenOptions = { seed: 7, factions: 2, size: 'medium' };
/** Everything in `o` as one string, typed arrays by their bytes (toEqual walks them number by number: half a minute). */
const said = (o: unknown): string => JSON.stringify(o, (_k, v: unknown) => (ArrayBuffer.isView(v)
  ? `${v.constructor.name} ${createHash('sha256').update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)).digest('hex')}`
  : v === undefined ? 'undefined' : v));
const all = (t: Terrain): string => said({ fields: { ...t }, stats: countrysideStats(t), worn: countrysideWorn(t), lanes: countrysideLanes(t), sites: t.buildings.map(ruralSite) });

describe.skipIf(process.env.LWG_MAP_CACHE === 'off')('the shared maps of the tests', () => {
  it('a map and a terrain read back are what the generation makes, every field', () => {
    const map = freshMaps(() => generateMap(OPT));
    const terrain = freshMaps(() => new Terrain(map));
    // (`freshMaps` neither reads nor writes)
    expect(cacheUse).toEqual({ read: 0, written: 0 });
    for (let k = 0; k < 2; k++) { // (the first may write them, the second reads)
      const m = generateMap(OPT);
      expect(said(m) === said(map)).toBe(true);
      const t = new Terrain(m);
      expect(Object.keys(t)).toEqual(Object.keys(terrain));
      expect(all(t) === all(terrain)).toBe(true);
      // The same objects where the game has the same objects, and arrays that own their buffer.
      expect(countrysideStats(t)!.buildings.every((b) => t.buildings.includes(b))).toBe(true);
      expect(t.heights.buffer.byteLength).toBe(t.heights.byteLength);
      expect(m.heightfield!.buffer.byteLength).toBe(m.heightfield!.byteLength);
    }
    // Two maps and two terrains, the second of each read at the least: the cache is in use.
    expect(cacheUse.read + cacheUse.written).toBe(4);
    expect(cacheUse.read).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('each caller has a copy of its own', () => {
    const a = new Terrain(generateMap(OPT));
    const was = a.heights[100];
    a.heights[100] = 999;
    a.buildings.length = 0;
    const b = new Terrain(generateMap(OPT));
    expect(b.heights[100]).toBe(was);
    expect(b.buildings.length).toBeGreaterThan(0);
  }, 60_000);

  it('a switch turned by a test gives another map, not the shared one', () => {
    const on = new Terrain(generateMap(OPT)).buildings.length;
    COUNTRYSIDE_AB.enabled = false;
    try {
      expect(new Terrain(generateMap(OPT)).buildings.length).not.toBe(on);
    } finally {
      COUNTRYSIDE_AB.enabled = true;
    }
  }, 60_000);
});
