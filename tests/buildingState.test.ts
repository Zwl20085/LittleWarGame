import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Building, Terrain } from '../src/sim/terrain';
import { DamageLedger, isCollapseBlast } from '../src/render/buildings/damage';
import { chooseLevels } from '../src/render/buildings/levels';
import { LegacyMask, mergeRecorded } from '../src/render/buildings/legacyMask';

const B: Building[] = [
  { x: 100, z: 100, w: 9, d: 8, h: 7, rot: 0, kind: 'house' },
  { x: 110, z: 100, w: 9, d: 8, h: 7, rot: 0, kind: 'house' },
  { x: 300, z: 300, w: 19.2, d: 15, h: 11, rot: 0, kind: 'factory' },
];
const terrain = { buildings: B } as unknown as Terrain;
/** Axis-aligned footprint lookup with the sim's pad semantics (first match). */
const lookup = (t: Terrain, x: number, z: number, pad: number): number =>
  t.buildings.findIndex((b) => Math.abs(x - b.x) <= b.w / 2 + pad && Math.abs(z - b.z) <= b.d / 2 + pad);
const collapse = (b: Building) => ({ x: b.x, z: b.z, radius: Math.min(16, 6 + Math.max(b.w, b.d) * 0.5), kind: 'he' });

describe('render-side building damage', () => {
  it('recognises the sim collapse signature exactly', () => {
    expect(isCollapseBlast(B[0], collapse(B[0]))).toBe(true);
    expect(isCollapseBlast(B[0], { ...collapse(B[0]), kind: 'shell' })).toBe(false);
    expect(isCollapseBlast(B[0], { ...collapse(B[0]), radius: 9 })).toBe(false);
    expect(isCollapseBlast(B[0], { ...collapse(B[0]), x: 100.5 })).toBe(false);
  });

  it('a collapse ruins the building it is centred on, not its padded neighbour', () => {
    const l = new DamageLedger(terrain, lookup);
    expect(l.note(collapse(B[1]))).toBe(1);
    expect(l.stateOf(1)).toBe(2);
    expect(l.stateOf(0)).toBe(0);
    expect(l.drain()).toEqual([1]);
    expect(l.drain()).toEqual([]);
  });

  it('one big or two small blasts on the footprint mark it damaged; misses and sparks do nothing', () => {
    const l = new DamageLedger(terrain, lookup);
    expect(l.note({ x: 302, z: 301, radius: 3, kind: 'shell' })).toBe(-1);
    expect(l.stateOf(2)).toBe(0);
    expect(l.note({ x: 290, z: 309, radius: 3, kind: 'he' })).toBe(2);
    expect(l.stateOf(2)).toBe(1);
    expect(l.note({ x: 101, z: 99, radius: 8, kind: 'shell' })).toBe(0);
    expect(l.note({ x: 500, z: 500, radius: 8, kind: 'shell' })).toBe(-1);
    expect(l.note({ x: 110, z: 100, radius: 1, kind: 'mg' })).toBe(-1);
    // Ruins stay ruins.
    l.note(collapse(B[0]));
    expect(l.note({ x: 100, z: 100, radius: 8, kind: 'shell' })).toBe(-1);
    expect(l.stateOf(0)).toBe(2);
  });
});

describe('building level selection', () => {
  const run = (ppm: number[], vis: number[], prev: number[], cap = 10) => {
    const out = new Int8Array(ppm.length);
    const n0 = chooseLevels(new Float32Array(ppm), new Uint8Array(vis), new Int8Array(prev), out, new Int32Array(ppm.length), [6, 2.2], cap);
    return { out: [...out], n0 };
  };

  it('maps scale to levels and culls invisible buildings', () => {
    expect(run([10, 4, 1, 10], [1, 1, 1, 0], [-1, -1, -1, -1])).toEqual({ out: [0, 1, 2, -1], n0: 1 });
  });

  it('keeps a level inside the hysteresis band', () => {
    // 5.8 is below 6 but within 12 %: a building already at level 0 stays there.
    expect(run([5.8], [1], [0]).out).toEqual([0]);
    expect(run([5.8], [1], [1]).out).toEqual([1]);
    expect(run([5.0], [1], [0]).out).toEqual([1]);
  });

  it('caps level 0 to the largest on screen', () => {
    const r = run([7, 30, 9, 12, 8], [1, 1, 1, 1, 1], [-1, -1, -1, -1, -1], 2);
    expect(r.out).toEqual([1, 0, 1, 0, 1]);
    expect(r.n0).toBe(2);
  });
});

describe('building view change', () => {
  it('rebuilds on a real move, not on drift below the thresholds', async () => {
    const { ViewChange } = await import('../src/render/buildings/viewChange');
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    cam.position.set(100, 200, 300);
    const v = new ViewChange();
    expect(v.moved(cam, 5, 300)).toBe(true);
    v.keep(cam, 5);
    expect(v.moved(cam, 5, 300)).toBe(false);
    // 1000 frames of a 0.1 mm ease: still within 0.2 % of 300 m from the kept pose.
    for (let i = 0; i < 100; i++) cam.position.x += 0.0001;
    expect(v.moved(cam, 5, 300)).toBe(false);
    cam.position.x += 1;
    expect(v.moved(cam, 5, 300)).toBe(true);
    v.keep(cam, 5);
    cam.rotateY(0.002);
    expect(v.moved(cam, 5, 300)).toBe(true);
    v.keep(cam, 5);
    expect(v.moved(cam, 5.05, 300)).toBe(true);
    v.reset();
    expect(v.moved(cam, 5, 300)).toBe(true);
    // Camera shake (frozen while paused) offsets the pose up to 1.5 x the shake per axis, so two
    // shaken poses differ by up to 4.24 x the shake: inside that it is not a move; a pan beyond is.
    v.keep(cam, 5);
    cam.position.x += 1.2;
    expect(v.moved(cam, 5, 300)).toBe(true);
    expect(v.moved(cam, 5, 300, 0.6)).toBe(false);
    cam.position.x += 2.5;
    expect(v.moved(cam, 5, 300, 0.6)).toBe(true);
  });
});

describe('legacy mask', () => {
  it('hides a kind by compacting the instances still shown, and restores them', () => {
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
    for (let i = 0; i < 3; i++) {
      im.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * 10 + 1, 0, 0));
      im.setColorAt(i, new THREE.Color(i / 4, 0, 0));
    }
    const mask = new LegacyMask();
    mask.addInstance('house', im, 0);
    mask.addInstance('block', im, 2);
    mask.setHidden('house', true);
    const a = im.instanceMatrix.array as Float32Array;
    const c = im.instanceColor!.array as Float32Array;
    expect(im.count).toBe(2);
    expect([a[12], a[16 + 12]]).toEqual([11, 21]);
    expect(c[0]).toBeCloseTo(0.25);
    mask.setHidden('block', true);
    expect(im.count).toBe(1);
    expect(im.visible).toBe(true);
    mask.setHidden('house', false);
    mask.setHidden('block', false);
    expect(im.count).toBe(3);
    expect([a[12], a[16 + 12], a[32 + 12]]).toEqual([1, 11, 21]);
  });

  it('hides a whole mesh when every instance is a hidden kind', () => {
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    const mask = new LegacyMask();
    mask.addInstance('factory', im, 0);
    mask.setHidden('factory', true);
    expect(im.visible).toBe(false);
  });

  it('records merged landmark ranges and collapses only that kind', () => {
    const tri = (x: number): THREE.BufferGeometry => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([x, 0, 0, x + 1, 0, 0, x, 1, 0], 3));
    const mask = new LegacyMask();
    const g = mergeRecorded([['other', tri(0)], ['house', tri(10)], ['factory', tri(20)]], mask);
    mask.setHidden('house', true);
    const p = g.getAttribute('position').array as Float32Array;
    expect([...p.slice(9, 18)]).toEqual([10, 0, 0, 10, 0, 0, 10, 0, 0]);
    expect(p[0]).toBe(0);
    expect(p[18]).toBe(20);
    expect(g.drawRange.count).toBe(Infinity);
    // With the tail kinds all hidden the draw range stops before them.
    mask.setHidden('factory', true);
    expect(g.drawRange.count).toBe(3);
    mask.setHidden('house', false);
    expect(g.drawRange.count).toBe(6);
    expect([...p.slice(9, 18)]).toEqual([10, 0, 0, 11, 0, 0, 10, 1, 0]);
  });
});
