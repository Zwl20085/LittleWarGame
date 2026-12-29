import { describe, expect, it } from 'vitest';
import { menuItems, isPanel } from '../src/ui/menu/items';
import { LAB_ENTRIES, labHref } from '../src/ui/menu/labs';
import { hillShade, rasterSheet, SHEET_COLORS } from '../src/ui/menu/mapRaster';
import { previewKey } from '../src/ui/menu/mapPreviewTypes';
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
