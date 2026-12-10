import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CameraRig } from '../src/render/camera';
import { capHalfExtents, DIET, dietFromSearch, quantizeExtent, shadowTexel, snapToTexel, tileOf, vegLevel } from '../src/render/diet';
import { fitSunShadow } from '../src/render/shadowFit';
import { shelfPlace } from '../src/render/spriteAtlas';
import { trs } from '../src/render/instancing';
import { regroupByMaterial } from '../src/render/terrainView';
import { registerEconModels } from '../src/render/econModels';
import { registerWorksModels } from '../src/render/worksModels';
import { structureKind } from '../src/render/structureKinds';
import { StructureViews, wholeGeometry, type StructureRecord } from '../src/render/structures';
import type { Terrain } from '../src/sim/terrain';

/** 5.0 Phase 1a overview diet: LOD selection, shadow box maths and overlay atlas packing (no WebGL). */

describe('diet switch and LOD selection', () => {
  it('is on unless ?diet=off', () => {
    expect(dietFromSearch('')).toBe(true);
    expect(dietFromSearch('?quick&diet=on')).toBe(true);
    expect(dietFromSearch('?quick&diet=off&seed=7')).toBe(false);
  });

  it('picks the far vegetation below the ppm threshold only', () => {
    expect(vegLevel(0.29)).toBe('far');
    expect(vegLevel(0.7)).toBe('far');
    expect(vegLevel(DIET.vegFarBelowPpm - 1e-6)).toBe('far');
    expect(vegLevel(DIET.vegFarBelowPpm)).toBe('near');
    expect(vegLevel(1.97)).toBe('near');
    expect(vegLevel(11.25)).toBe('near');
  });

  it('keys tiles by floor division', () => {
    expect(tileOf(0, 0, 400)).toBe('0,0');
    expect(tileOf(399.9, 400, 400)).toBe('0,1');
    expect(tileOf(-1, 801, 400)).toBe('-1,2');
  });

  it('sizes a shadow texel from the box half-extent and the map size', () => {
    expect(shadowTexel(1024, 2048)).toBeCloseTo(1, 9);
    expect(shadowTexel(150, 2048)).toBeCloseTo(0.146484375, 9);
  });
});

describe('shadow box maths', () => {
  it('caps half-extents at the orthographic box without moving anything else', () => {
    expect(capHalfExtents(409, 240, 300)).toEqual({ hx: 300, hy: 240 });
    expect(capHalfExtents(100, 120, 300)).toEqual({ hx: 100, hy: 120 });
  });

  it('quantises extents upward by at most 1/16 and is idempotent', () => {
    for (const h of [3.3, 17, 173.4, 296, 300, 417.2, 1123, 1700]) {
      const q = quantizeExtent(h);
      expect(q).toBeGreaterThanOrEqual(h);
      expect(q / h).toBeLessThanOrEqual(1 + 1 / 16 + 1e-9);
      expect(quantizeExtent(q)).toBeCloseTo(q, 9);
    }
    // Small changes of the fitted extent (panning over uneven ground) give the same box.
    expect(quantizeExtent(296.1)).toBe(quantizeExtent(299.9));
  });

  it('snaps to whole texels', () => {
    expect(snapToTexel(10.26, 0.25)).toBeCloseTo(10.25, 9);
    expect(snapToTexel(-3.13, 0.5)).toBeCloseTo(-3, 9);
    expect(snapToTexel(7.7, 0)).toBe(7.7);
  });
});

describe('fitSunShadow with the diet', () => {
  const sunDir = new THREE.Vector3(-0.45, 0.72, -0.53).normalize();
  const lx = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sunDir).normalize();
  const ly = new THREE.Vector3().crossVectors(sunDir, lx);

  function fitted(x: number, z: number, zoom: number, diet: boolean, yaw = 0.18): { sun: THREE.DirectionalLight; ext: number } {
    const r = new CameraRig({ w: 3600, d: 3600 }, 'perspective');
    r.resize(1600, 900);
    r.yaw = yaw;
    r.lookAt(x, z);
    r.setZoom(zoom);
    r.zoom = zoom;
    r.update(0, () => 20);
    const sun = new THREE.DirectionalLight();
    sun.shadow.mapSize.set(2048, 2048);
    const ext = fitSunShadow(sun, sunDir, r, diet);
    return { sun, ext };
  }

  it('keeps the box within the (quantised) orthographic cap', () => {
    for (const zoom of [0.25, 0.7, 1, 1.75]) {
      const { sun, ext } = fitted(1800, 1800, zoom, true);
      const sc = sun.shadow.camera;
      expect(sc.right).toBeLessThanOrEqual(quantizeExtent(ext) + 1e-6);
      expect(sc.top).toBeLessThanOrEqual(quantizeExtent(ext) + 1e-6);
    }
  });

  it('puts the box centre on the shadow texel grid wherever the camera pans', () => {
    for (const [x, z] of [[1800, 1800], [1803.37, 1791.2], [912.6, 2210.05]]) {
      const { sun } = fitted(x, z, 1, true);
      const sc = sun.shadow.camera;
      const c = sun.target.position;
      const tx = shadowTexel(sc.right, 2048);
      const ty = shadowTexel(sc.top, 2048);
      const u = c.dot(lx) / tx;
      const v = c.dot(ly) / ty;
      expect(Math.abs(u - Math.round(u))).toBeLessThan(1e-3);
      expect(Math.abs(v - Math.round(v))).toBeLessThan(1e-3);
    }
  });

  it('leaves the Phase 0 fit (uncapped light-space bounds of the footprint) with the diet off', () => {
    const off = fitted(1800, 1800, 1, false);
    const on = fitted(1800, 1800, 1, true);
    // At zoom 1 the perspective footprint's light-space box is wider than the 300 m cap.
    expect(Math.max(off.sun.shadow.camera.right, off.sun.shadow.camera.top)).toBeGreaterThan(off.ext);
    expect(Math.max(on.sun.shadow.camera.right, on.sun.shadow.camera.top)).toBeLessThanOrEqual(quantizeExtent(on.ext));
  });
});

describe('overlay sprite atlas packing', () => {
  it('packs left to right, wraps to a new shelf and reports a full page', () => {
    const s = { x: 0, y: 0, rowH: 0 };
    expect(shelfPlace(s, 40, 20, 100)).toEqual({ x: 0, y: 0 });
    expect(shelfPlace(s, 40, 30, 100)).toEqual({ x: 41, y: 0 });
    // 82 + 40 > 100: next shelf, below the tallest sprite of the row plus the gap.
    expect(shelfPlace(s, 40, 10, 100)).toEqual({ x: 0, y: 31 });
    expect(shelfPlace(s, 101, 10, 100)).toBeNull();
    expect(shelfPlace(s, 10, 80, 100)).toBeNull();
  });

  it('never overlaps two placed sprites', () => {
    const s = { x: 0, y: 0, rowH: 0 };
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    for (let k = 0; k < 200; k++) {
      const w = 5 + ((k * 37) % 50);
      const h = 4 + ((k * 13) % 30);
      const at = shelfPlace(s, w, h, 256);
      if (!at) break;
      for (const p of placed) {
        const apart = at.x >= p.x + p.w || p.x >= at.x + w || at.y >= p.y + p.h || p.y >= at.y + h;
        expect(apart).toBe(true);
      }
      expect(at.x + w).toBeLessThanOrEqual(256);
      expect(at.y + h).toBeLessThanOrEqual(256);
      placed.push({ ...at, w, h });
    }
    expect(placed.length).toBeGreaterThan(20);
  });
});

describe('table slab regrouping', () => {
  it('keeps every face and draws each material once', () => {
    const box = new THREE.BoxGeometry(10, 2, 8);
    const out = regroupByMaterial(box, [1, 1, 0, 0, 1, 1]);
    expect(out.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
    expect(out.groups[0].count).toBe(12);
    expect(out.groups[1].count).toBe(24);
    const faces = (g: THREE.BufferGeometry, from: number, to: number): string[] => {
      const ix = g.getIndex()!;
      const tri: string[] = [];
      for (let i = from; i < to; i += 3) tri.push([ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)].join(','));
      return tri.sort();
    };
    const src = box.groups;
    const want0 = [...faces(box, src[2].start, src[2].start + src[2].count), ...faces(box, src[3].start, src[3].start + src[3].count)].sort();
    expect(faces(out, 0, 12)).toEqual(want0);
    expect(out.getIndex()!.count).toBe(box.getIndex()!.count);
  });
});

describe('merged body + roof of finished structures', () => {
  const KINDS = ['pillbox', 'bunker', 'factory', 'recruit', 'depot', 'ezone1', 'ezone2', 'ezone3', 'fortress', 'at_emplacement', 'strongpoint', 'minefield'];
  registerEconModels();
  registerWorksModels();
  const tris = (g: THREE.BufferGeometry): number => (g.index ? g.index.count : g.getAttribute('position').count) / 3;

  it('merges every registered kind with a roof, keeping all triangles', () => {
    for (const kind of KINDS) {
      const def = structureKind(kind)!;
      expect(def).toBeDefined();
      const whole = wholeGeometry(def);
      if (!def.roof) {
        expect(whole).toBeNull();
        continue;
      }
      expect(whole, kind).not.toBeNull();
      expect(tris(whole!)).toBe(tris(def.body) + tris(def.roof));
    }
  });

  it('places the roof where draw() puts it (top of the body + 0.05 m)', () => {
    const def = structureKind('pillbox')!;
    const whole = wholeGeometry(def)!;
    whole.computeBoundingBox();
    def.roof!.computeBoundingBox();
    const roofTop = def.roof!.boundingBox!.max.y + def.height + 0.05;
    expect(whole.boundingBox!.max.y).toBeCloseTo(Math.max(roofTop, def.height), 6);
  });

  it('draws a finished structure with one merged instance, an unfinished one with parts', () => {
    const flat = { heightAt: () => 0 } as unknown as Terrain;
    const v = new StructureViews(flat, () => '#aa3322', true);
    const rec = (id: number, progress: number): StructureRecord => ({ id, kind: 'pillbox', pos: { x: 10 * id, z: 0 }, facing: 0, progress, hp: 100, maxHp: 100, owner: 0 });
    v.sync([rec(1, 1), rec(2, 0.9)], 0);
    const counts = new Map<THREE.BufferGeometry, number>();
    v.group.traverse((o) => { const m = o as THREE.InstancedMesh; if (m.isInstancedMesh && m.count > 0) counts.set(m.geometry, m.count); });
    const def = structureKind('pillbox')!;
    expect(counts.get(def.body)).toBe(1); // the unfinished one
    expect(counts.get(def.roof!)).toBe(1);
    const merged = [...counts.entries()].filter(([g]) => g !== def.body && g !== def.roof && tris(g) === tris(def.body) + tris(def.roof!));
    expect(merged.map(([, n]) => n)).toEqual([1]);
  });
});

describe('merged scatter shape', () => {
  it('scaling through the instance matrix gives the same vertices as the pre-scaled geometry', () => {
    const pre = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.6, 0.85);
    const raw = new THREE.IcosahedronGeometry(1, 0);
    const inst = trs(812.4, 31.2, 1640.9, 0.3, 2.1, 0.2, 1.7);
    const merged = inst.clone().multiply(new THREE.Matrix4().makeScale(1, 0.6, 0.85));
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const pp = pre.getAttribute('position');
    const rp = raw.getAttribute('position');
    expect(rp.count).toBe(pp.count);
    for (let i = 0; i < pp.count; i++) {
      a.fromBufferAttribute(pp, i).applyMatrix4(inst);
      b.fromBufferAttribute(rp, i).applyMatrix4(merged);
      expect(a.distanceTo(b)).toBeLessThan(1e-9 * 4096);
    }
  });
});
