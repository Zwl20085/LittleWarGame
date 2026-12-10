import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GROUND_LAST_ORDER, TerrainView } from '../src/render/terrainView';

/**
 * Ground drawn last among the opaque objects (perceptual: early-z rejects the ground under what
 * stands on it). Checked with three's own render-list sort: after every renderOrder-0 opaque object
 * whatever their material ids or depths, before the layers that already follow it (renderOrder >= 1).
 */

function view(tiles: THREE.Mesh[], mats?: { pbr: THREE.Material; lambert: THREE.Material }): TerrainView {
  const g = new THREE.Group();
  for (const t of tiles) g.add(t);
  const v = Object.create(TerrainView.prototype) as TerrainView;
  Object.assign(v, { tiles: g, groundMats: mats ?? null });
  return v;
}

/** three's internal render list (no type declarations for the src path: loaded by path). */
interface RenderList {
  init(): void;
  push(o: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, groupOrder: number, z: number, group: null): void;
  sort(a: undefined, b: undefined): void;
  opaque: { object: THREE.Object3D }[];
}
const LISTS = 'three/src/renderers/webgl/WebGLRenderLists.js';
const { WebGLRenderList } = (await import(/* @vite-ignore */ LISTS)) as { WebGLRenderList: new () => RenderList };

/** The opaque draw order three would use for these objects (z = view depth). */
function drawOrder(objs: { o: THREE.Mesh; z: number }[]): string[] {
  const list = new WebGLRenderList();
  list.init();
  for (const { o, z } of objs) list.push(o, o.geometry, o.material as THREE.Material, 0, z, null);
  list.sort(undefined, undefined);
  return list.opaque.map((it) => it.object.name);
}

describe('ground draw order', () => {
  const geo = new THREE.BufferGeometry();
  const mk = (name: string, mat: THREE.Material, order = 0): THREE.Mesh => Object.assign(new THREE.Mesh(geo, mat), { name, renderOrder: order });
  // Materials made before and after the ground's: material id order must not matter.
  const early = new THREE.MeshStandardMaterial();
  const groundMat = new THREE.MeshStandardMaterial();
  const late = new THREE.MeshStandardMaterial();
  const tiles = [mk('ground-a', groundMat), mk('ground-b', groundMat)];
  const others = [
    { o: mk('house', early), z: 50 }, { o: mk('tree', late), z: 10 }, { o: mk('unit', late), z: 900 },
    { o: mk('decal-opaque-1', late, 1), z: 5 }, { o: mk('marker-2', early, 2), z: 5 },
  ];
  const scene = [...others, { o: tiles[0], z: 1 }, { o: tiles[1], z: 2000 }];

  it('switched off (`?gorder=first`): the old order (renderOrder 0, sorted among the others by material id)', () => {
    const v = view(tiles);
    v.setGroundDrawLast(false);
    expect(v.groundDrawLast).toBe(false);
    expect(tiles.every((t) => t.renderOrder === 0)).toBe(true);
    const order = drawOrder(scene);
    expect(order.indexOf('ground-a')).toBeGreaterThan(order.indexOf('house'));
    expect(order.indexOf('ground-a')).toBeLessThan(order.indexOf('tree'));
  });

  it('draw last: after every renderOrder-0 opaque, before the renderOrder >= 1 layers; reversible', () => {
    const v = view(tiles);
    v.setGroundDrawLast(true);
    expect(v.groundDrawLast).toBe(true);
    expect(tiles.every((t) => t.renderOrder === GROUND_LAST_ORDER)).toBe(true);
    const order = drawOrder(scene);
    expect(order).toEqual(['house', 'tree', 'unit', 'ground-a', 'ground-b', 'decal-opaque-1', 'marker-2']);
    v.setGroundDrawLast(false);
    expect(v.groundDrawLast).toBe(false);
    expect(tiles.every((t) => t.renderOrder === 0)).toBe(true);
  });

  it('the constructor defaults to ground last unless ?gorder=first', () => {
    const src = readFileSync('src/render/terrainView.ts', 'utf8');
    expect(src).toContain("this.setGroundDrawLast(new URLSearchParams(search).get('gorder') !== 'first');");
    // Lambert lighting is the default too, `?glight=pbr` the escape.
    expect(src).toContain("this.setGroundLighting(new URLSearchParams(search).get('glight') === 'pbr' ? 'pbr' : 'lambert');");
  });

  it('4.x ground (no groundMats): the own material of the tiles takes the strict depth test too', () => {
    const legacy = new THREE.MeshStandardMaterial();
    const t = [mk('legacy-a', legacy), mk('legacy-b', legacy)];
    const v = view(t);
    v.setGroundDrawLast(true);
    expect(legacy.depthFunc).toBe(THREE.LessDepth);
    expect(t.every((m) => m.renderOrder === GROUND_LAST_ORDER)).toBe(true);
    v.setGroundDrawLast(false);
    expect(legacy.depthFunc).toBe(THREE.LessEqualDepth);
  });

  it('draw last: the ground loses depth ties (strict Less), both lighting materials; back to LessEqual when off', () => {
    const mats = { pbr: groundMat, lambert: new THREE.MeshLambertMaterial() };
    const v = view(tiles, mats);
    expect(mats.pbr.depthFunc).toBe(THREE.LessEqualDepth);
    v.setGroundDrawLast(true);
    expect(mats.pbr.depthFunc).toBe(THREE.LessDepth);
    expect(mats.lambert.depthFunc).toBe(THREE.LessDepth);
    v.setGroundDrawLast(false);
    expect(mats.pbr.depthFunc).toBe(THREE.LessEqualDepth);
    expect(mats.lambert.depthFunc).toBe(THREE.LessEqualDepth);
  });
});
