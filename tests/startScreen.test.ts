import { describe, expect, it } from 'vitest';
import { menuItems, isPanel } from '../src/ui/menu/items';
import { LAB_ENTRIES, labHref } from '../src/ui/menu/labs';
import { hillShade, rasterSheet, SHEET_COLORS } from '../src/ui/menu/mapRaster';
import { previewKey } from '../src/ui/menu/mapPreviewTypes';
import { bridgeSpots, columnSpot, fitToMap, nearestOnLine, riverTownSpots, staticCycle, type SpotMap } from '../src/ui/menu/scenicSpots';
import { defaultState, parseState, quickConfig, spectateConfig, toConfig } from '../src/ui/menu/setupState';
import { HOVER_HOOKS, pickHook } from '../src/ui/menu/sound';
import { MENU_EN, MENU_ZH } from '../src/ui/menu/text';

describe('start screen menu entries', () => {
  it('lists every 5.0 entry plus language; labs only for developers; quit only in the desktop app', () => {
    expect(menuItems({ desktop: false, dev: false }).map((i) => i.id)).toEqual(['start', 'setup', 'spectate', 'settings', 'language']);
    expect(menuItems({ desktop: false, dev: true }).map((i) => i.id)).toEqual(['start', 'setup', 'spectate', 'labs', 'settings', 'language']);
    expect(menuItems({ desktop: true, dev: false }).map((i) => i.id)).toContain('quit');
  });
  it('marks the panel entries', () => {
    expect(menuItems({ desktop: false, dev: true }).filter((i) => i.panel).map((i) => i.id)).toEqual(['setup', 'labs', 'settings']);
    expect(isPanel('labs')).toBe(true);
    expect(isPanel('start')).toBe(false);
  });
});

describe('start screen strings', () => {
  it('has the same keys in zh and en, none empty', () => {
    expect(Object.keys(MENU_ZH).sort()).toEqual(Object.keys(MENU_EN).sort());
    for (const [k, v] of Object.entries({ ...MENU_ZH, ...MENU_EN })) expect(v.length, k).toBeGreaterThan(0);
  });
  it('has a label and description for every entry and lab', () => {
    for (const it of menuItems({ desktop: true, dev: true })) {
      expect(MENU_ZH[`mn.${it.id}`]).toBeTruthy();
      expect(MENU_EN[`mn.${it.id}Desc`]).toBeTruthy();
    }
    for (const lab of LAB_ENTRIES) expect(MENU_EN[`mn.lab.${lab.id}`]).toBeTruthy();
  });
});

describe('labs', () => {
  it('keeps the page path and adds the lab query', () => {
    expect(labHref(LAB_ENTRIES[0], { pathname: '/app/index.html' })).toBe('/app/index.html?lab=fx');
    expect(LAB_ENTRIES.map((e) => e.search)).toEqual(['?lab=fx', '?lab=units', '?quick&map=gen', '?quick&map=gen&stats']);
  });
});

describe('setup state', () => {
  const def = { ...defaultState(), seed: 5 };
  it('falls back field by field on bad storage', () => {
    expect(parseState(null, def)).toEqual(def);
    expect(parseState('{not json', def)).toEqual(def);
    const s = parseState(JSON.stringify({ factions: 9, difficulty: 'hard', infoMode: 'fog', templates: ['nope', 9, 2] }), def);
    expect(s.factions).toBe(4);
    expect(s.difficulty).toBe('hard');
    expect(s.infoMode).toBe('fog');
    expect(s.templates).toEqual(['random', 'random', 2, 'random']);
  });
  it('a stored hand-made map (5.x menu) becomes a generated one: every war has its sea', () => {
    const s = parseState(JSON.stringify({ mapId: 'two_wings', factions: 2 }), def);
    expect(toConfig(s)).toMatchObject({ mapId: 'generated', factions: 2 });
  });
  it('builds the same configs as the 5.0 menu', () => {
    const c = toConfig({ ...def, factions: 3, teams: '2v2' });
    expect(c.factions).toBe(3);
    expect(c.teams).toBe('ffa');
    const q = quickConfig(def);
    expect([q.mapId, q.infoMode, q.spectate, q.factions, q.difficulty]).toEqual(['generated', 'fog', false, 4, 'normal']);
    const v = spectateConfig(def);
    expect([v.spectate, v.infoMode, v.templates]).toEqual([true, 'open', ['random', 'random', 'random', 'random']]);
  });
});

describe('scenic spots', () => {
  const river = { points: [{ x: 0, z: 500 }, { x: 1000, z: 500 }], width: 30 };
  const map: SpotMap = {
    width: 1000, depth: 1000,
    towns: [{ x: 300, z: 580, r: 60, kind: 'town' }, { x: 800, z: 100, r: 60, kind: 'town' }, { x: 600, z: 520, r: 20, kind: 'village' }],
    rivers: [river],
    rails: [{ pts: [{ x: 700, z: 300 }, { x: 700, z: 500 }, { x: 700, z: 700 }] }],
    roads: [[{ x: 200, z: 300 }, { x: 200, z: 500 }, { x: 200, z: 700 }]],
  };
  it('finds the nearest point on a polyline', () => {
    const n = nearestOnLine({ x: 250, z: 520 }, river.points);
    expect(n.d).toBeCloseTo(20);
    expect([n.x, n.z]).toEqual([250, 500]);
  });
  it('frames river towns (not villages, not towns far from water) looking from the water', () => {
    const s = riverTownSpots(map);
    expect(s).toHaveLength(1);
    expect(s[0].z).toBeGreaterThan(500);
    expect(s[0].heading).toBeCloseTo(Math.PI / 2);
  });
  it('puts rail bridges before road bridges and looks along the river', () => {
    const b = bridgeSpots(map);
    expect(b.map((x) => x.x)).toEqual([700, 200]);
    expect(Math.abs(Math.cos(b[0].heading))).toBeCloseTo(1);
  });
  it('turns a shot round when its far side would fall off the table, and scores edge spots down', () => {
    const edge = fitToMap({ kind: 'bridge', x: 500, z: 900, heading: Math.PI / 2, zoom: 1, score: 100 }, map);
    expect(edge.heading).toBeCloseTo(Math.PI * 1.5);
    expect(edge.score).toBeLessThan(100);
    const mid = fitToMap({ kind: 'bridge', x: 500, z: 500, heading: Math.PI / 2, zoom: 1, score: 100 }, map);
    expect([mid.heading, mid.score]).toEqual([Math.PI / 2, 100]);
  });
  it('interleaves towns and bridges in the static cycle', () => {
    expect(staticCycle(map).map((s) => s.kind)).toEqual(['riverTown', 'bridge', 'bridge']);
  });
  it('finds the heaviest marching group side-on, or nothing for stragglers', () => {
    const movers = Array.from({ length: 8 }, (_, i) => ({ x: 62 + i * 3, z: 100, heading: 0, w: 1 }));
    const c = columnSpot([...movers, { x: 900, z: 900, heading: 1, w: 1 }]);
    expect(c?.x).toBeCloseTo(72.5);
    expect(c?.heading).toBeCloseTo(Math.PI / 2);
    expect(columnSpot(movers.slice(0, 2))).toBeNull();
  });
});

describe('map preview raster', () => {
  it('shades slopes lit from the north-west and leaves flat ground neutral', () => {
    expect(hillShade(0, 0)).toBeCloseTo(1);
    expect(hillShade(-1, -1)).toBeGreaterThan(1);
    expect(hillShade(1, 1)).toBeLessThan(1);
  });
  it('draws water, keeps the map aspect and marks capitals', () => {
    const nx = 11, nz = 6;
    const ground = new Uint8Array(nx * nz);
    for (let i = 0; i < nx; i++) ground[3 * nx + i] = 5; // a river along row 3
    const sheet = rasterSheet({ nx, nz, heights: new Float32Array(nx * nz), ground }, { width: 40, depth: 20, rails: [], capitals: [{ x: 5, z: 5 }] }, 40);
    expect([sheet.w, sheet.h]).toEqual([40, 20]);
    const px = (x: number, y: number): number[] => [...sheet.data.slice((y * 40 + x) * 4, (y * 40 + x) * 4 + 3)];
    expect(px(30, 12)).toEqual([...SHEET_COLORS.water]);
    expect(px(30, 2)).toEqual([...SHEET_COLORS.paper]);
    expect(px(5, 5)).toEqual([...SHEET_COLORS.capital]);
  });
  it('caches generated maps by seed and size, hand maps by id', () => {
    expect(previewKey({ mapId: 'generated', mapSize: 'large', land: 'plains', factions: 3, seed: 9, size: 220 })).toBe('gen:large:plains:3:9:220');
    expect(previewKey({ mapId: 'generated', mapSize: 'large', land: 'mountains', factions: 3, seed: 9, size: 220 })).toBe('gen:large:mountains:3:9:220');
    expect(previewKey({ mapId: 'four_cities', mapSize: 'large', land: 'plains', factions: 3, seed: 9, size: 220 })).toBe('four_cities:220');
  });
});

describe('menu sound hooks', () => {
  it('picks the first exported function and ignores missing names', () => {
    const f = (): void => undefined;
    expect(pickHook({ uiHover: f, playUiHover: 'x' }, HOVER_HOOKS)).toBe(f);
    expect(pickHook({}, HOVER_HOOKS)).toBeNull();
  });
});
