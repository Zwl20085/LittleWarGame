import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { buildTownProps, townPropRecords } from '../src/render/townProps';
import { townGrids } from '../src/render/townPlan';
import { buildSettlements } from '../src/render/settlements';
import { PropGrid, propMatrix, TOPPLES } from '../src/render/buildings/propPlacement';

describe('town prop records (authored kit placement)', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
  const props = buildTownProps(t, townGrids(t), (x, z) => t.heightAt(x, z));
  const a = townPropRecords();

  it('records every kind of prop the towns place, all valid', () => {
    const types = new Set(a.records.map((r) => r.type));
    for (const k of ['lamp', 'fence_picket', 'fence_rail', 'wall_low', 'haystack', 'cart', 'well', 'bench', 'crates', 'stall', 'woodpile', 'laundry', 'signpost'] as const) {
      expect(types.has(k), k).toBe(true);
    }
    for (const r of a.records) {
      expect(Number.isFinite(r.x + r.y + r.z + r.yaw)).toBe(true);
      expect(r.s).toBeGreaterThan(0.5);
      if (r.type.startsWith('fence') || r.type === 'wall_low') {
        expect(r.sx).toBeGreaterThan(0.5);
        expect(r.sx).toBeLessThan(1.7);
      }
    }
    expect(a.records.length).toBeGreaterThan(2000);
  });

  it('places the same props in the same places every time', () => {
    buildTownProps(t, townGrids(t), (x, z) => t.heightAt(x, z));
    const b = townPropRecords();
    expect(b.records.length).toBe(a.records.length);
    expect(b.records.slice(0, 200)).toEqual(a.records.slice(0, 200));
    expect(b.records[b.records.length - 1]).toEqual(a.records[a.records.length - 1]);
  });

  it('keeps the 4.x drawing of those props in a group that can be hidden', () => {
    const s = buildSettlements(t, props, true, true);
    let meshes = 0;
    s.oldProps.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes++; });
    expect(meshes).toBeGreaterThan(0);
    s.setDetail(true);
    expect(s.oldProps.visible).toBe(true);
    s.setOldPropsVisible(false);
    expect(s.oldProps.visible).toBe(false);
  });
});

describe('props beside a ruin or a blast', () => {
  const recs = [
    { type: 'lamp' as const, x: 10, y: 0, z: 10, yaw: 0, sx: 1, s: 1 },
    { type: 'well' as const, x: 12, y: 0, z: 10, yaw: 0, sx: 1, s: 1 },
    { type: 'fence_picket' as const, x: 60, y: 0, z: 10, yaw: 0, sx: 1, s: 1 },
  ];

  it('finds the props within reach, by cell, and only once', () => {
    const g = new PropGrid(recs, 32);
    expect(g.knock(11, 10, 3).sort()).toEqual([0, 1]);
    expect(g.knock(11, 10, 3)).toEqual([]);
    expect(g.isKnocked(0) && g.isKnocked(1) && !g.isKnocked(2)).toBe(true);
    expect(g.dirtyCells().length).toBeGreaterThan(0);
  });

  it('topples what can fall over and removes what cannot', () => {
    expect(TOPPLES.has('fence_picket')).toBe(true);
    expect(TOPPLES.has('lamp')).toBe(false);
    expect(TOPPLES.has('well')).toBe(false);
    const up = new THREE.Vector3();
    const m = new THREE.Matrix4();
    m.fromArray(propMatrix(recs[0], false));
    up.setFromMatrixColumn(m, 1);
    expect(up.y).toBeCloseTo(1, 6);
    m.fromArray(propMatrix({ ...recs[0], type: 'fence_picket' }, true));
    up.setFromMatrixColumn(m, 1);
    expect(Math.abs(up.y)).toBeLessThan(0.3);
    m.fromArray(propMatrix(recs[1], true));
    expect(new THREE.Vector3().setFromMatrixScale(m).length()).toBe(0);
  });
});

describe('shipped prop kit', () => {
  it('keeps the picket fence light (it is placed thousands of times)', async () => {
    const { readFileSync } = await import('node:fs');
    const j = JSON.parse(readFileSync('public/assets/buildings/props.json', 'utf8')) as { modules: Record<string, { triangles: number }> };
    expect(j.modules.fence_picket.triangles).toBeLessThanOrEqual(40);
    expect(j.modules.fence_rail.triangles).toBeLessThanOrEqual(60);
    expect(j.modules.wall_low.triangles).toBeLessThanOrEqual(40);
  });
});

describe('prop layers stay idle when nothing they show changes', () => {
  it('does not ask for frames after knocking props in cells that are not drawn', async () => {
    const { PropArt } = await import('../src/render/buildings/propArt');
    const { palettes } = await import('../src/render/buildings/materials');
    const t = new THREE.Texture();
    const kit = { asset: {} as never, modules: new Map([['lamp', new THREE.BoxGeometry()], ['well', new THREE.BoxGeometry()]]), maps: { albedo: t, normal: t, mask: t } };
    const recs = [
      { type: 'lamp' as const, x: 10, y: 0, z: 10, yaw: 0, sx: 1, s: 1 },
      { type: 'well' as const, x: 3000, y: 0, z: 3000, yaw: 0, sx: 1, s: 1 },
    ];
    const art = new PropArt(new THREE.Group(), kit, recs, palettes());
    expect(art.pending).toBe(false);
    art.knock(3000, 3000, 5);
    expect(art.pending).toBe(false);
  });
});

describe('props beside a ruin are removed, not toppled', () => {
  it('marks props knocked by a collapse as removed', () => {
    const recs = [{ type: 'fence_picket' as const, x: 10, y: 0, z: 10, yaw: 0, sx: 1, s: 1 }, { type: 'bench' as const, x: 40, y: 0, z: 10, yaw: 0, sx: 1, s: 1 }];
    const g = new PropGrid(recs, 32);
    g.knock(10, 10, 3, true);
    g.knock(40, 10, 3);
    expect(g.isRemoved(0)).toBe(true);
    expect(g.isRemoved(1)).toBe(false);
    expect(g.isKnocked(1)).toBe(true);
  });
});

describe('look-check flag for props beside ruins', () => {
  it('reads ?ruinprops=topple (old look) and defaults to removing them', async () => {
    const { ruinPropsTopple } = await import('../src/render/buildings/manifest');
    expect(ruinPropsTopple('?quick&ruinprops=topple')).toBe(true);
    expect(ruinPropsTopple('?quick')).toBe(false);
  });
});

describe('props beside ruins: toppled at close zoom only', () => {
  it('shows removed props toppled only above the close threshold', async () => {
    const { ruinPropsShown, RUIN_PROPS_CLOSE_PPM } = await import('../src/render/buildings/propPlacement');
    expect(ruinPropsShown(RUIN_PROPS_CLOSE_PPM + 1)).toBe(true);
    expect(ruinPropsShown(RUIN_PROPS_CLOSE_PPM - 1)).toBe(false);
  });
});
