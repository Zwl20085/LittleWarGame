import { CORPSE_LOD_PPM } from '../src/render/units/lodTable';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DeadField, viewMoved, type DeadEntry } from '../src/render/units/deadField';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { newLodView, setLodView } from '../src/render/units/lod';

function layers(n: number): InstanceLayer[] {
  const g = new THREE.Group();
  return Array.from({ length: n }, () => new InstanceLayer(g, new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iFade', size: 1 }], 4).persistent());
}

const everything = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));

function entry(x: number, born: number): DeadEntry {
  return { x, y: 0, z: 0, born, fadeAt: Infinity, lod: -1, write: (l, i) => { l.matrices[i * 16 + 12] = x; } };
}

describe('dead-unit fields (persistent corpses and wrecks)', () => {
  it('detects real camera moves and zooms only', () => {
    const a = setLodView(newLodView(), 0, 100, 0, 4, 100, true);
    const b = setLodView(newLodView(), 1, 100, 0, 4, 100, true);
    const c = setLodView(newLodView(), 30, 100, 0, 4, 100, true);
    const d = setLodView(newLodView(), 0, 100, 0, 4.8, 100, true);
    expect(viewMoved(a, b)).toBe(false);
    expect(viewMoved(a, c)).toBe(true);
    expect(viewMoved(a, d)).toBe(true);
  });

  it('appends without rebuilding, and does nothing per frame while the view is still', () => {
    const ls = layers(2);
    const f = new DeadField(ls, [3], { life: 100, cap: 10, fadeS: 2, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, everything);
    f.add(entry(0, 0), 0, v, everything);
    f.add(entry(1, 0), 0, v, everything);
    expect(ls[0].count + ls[1].count).toBe(2);
    const r = f.rebuilds;
    for (let t = 1; t < 60; t++) f.update(t / 60, v, everything);
    expect(f.rebuilds).toBe(r);
  });

  it('rebuilds when the view moves (rate-limited) and assigns levels by scale', () => {
    const ls = layers(2);
    const f = new DeadField(ls, [3], { life: 100, cap: 10, fadeS: 2, radius: 4 });
    const near = setLodView(newLodView(), 0, 10, 0, 40, 10, true);
    f.add(entry(0, 0), 0, near, everything);
    f.add(entry(500, 0), 0, near, everything);
    f.update(0, near, everything);
    expect(ls[0].count).toBe(1);
    expect(ls[1].count).toBe(1);
    const far = setLodView(newLodView(), 0, 1000, 0, 0.4, 1000, true);
    for (let i = 0; i < 10; i++) f.update(1 + i / 60, far, everything);
    expect(ls[0].count).toBe(0);
    expect(ls[1].count).toBe(2);
  });

  it('fades the oldest out past the cap and drops expired entries', () => {
    const ls = layers(1);
    const f = new DeadField(ls, [], { life: Infinity, cap: 2, fadeS: 2, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, everything);
    const e0 = entry(0, 0);
    f.add(e0, 0, v, everything);
    f.add(entry(1, 1), 1, v, everything);
    f.add(entry(2, 2), 2, v, everything);
    expect(e0.fadeAt).toBe(2);
    expect(f.count).toBe(3);
    // Faded out (sunk) at 4 s; dropped lazily (stage 8): no rebuild for one expiry right away,
    // but within LAZY_DROP_S of it.
    for (let i = 0; i < 20; i++) f.update(4.5 + i / 60, v, everything);
    expect(f.count).toBe(3);
    for (let i = 0; i < 20; i++) f.update(15 + i / 60, v, everything);
    expect(f.count).toBe(2);
    expect(ls[0].count).toBe(2);
    const g = new DeadField(layers(1), [], { life: 10, cap: 99, fadeS: 2, radius: 4 });
    g.add(entry(0, 0), 0, v, everything);
    for (let i = 0; i < 20; i++) g.update(10.5 + i / 60, v, everything);
    expect(g.count).toBe(0);
  });
});

describe('corpse levels', () => {
  it('draws still bodies coarser than living men at the same scale, never at level 0', () => {
    const ls = layers(4);
    const f = new DeadField(ls, CORPSE_LOD_PPM, { life: 100, cap: 10, fadeS: 2, radius: 4 });
    const near = setLodView(newLodView(), 0, 10, 0, 40, 10, true);
    f.update(0, near, everything);
    f.add(entry(0, 0), 0, near, everything);
    expect(ls.map((l) => l.count)).toEqual([0, 1, 0, 0]);
  });
});

describe('dead-unit field: retirement, cap order, clock base', () => {
  it('moves entries older than retireAfter to the retire level (rebuild at that time), and keeps them', () => {
    const ls = layers(3);
    const f = new DeadField(ls, [3, 1], { life: Infinity, cap: 10, fadeS: 2, radius: 4, retireAfter: 180, retireLod: 2 });
    const near = setLodView(newLodView(), 0, 10, 0, 40, 10, true);
    f.update(0, near, everything);
    f.add(entry(0, 0), 0, near, everything);
    expect(ls[0].count).toBe(1);
    for (let i = 0; i < 10; i++) f.update(179 + i / 60, near, everything);
    expect(ls[0].count).toBe(1);
    // Retired in a batch within RETIRE_LAG_S (stage 12).
    for (let i = 0; i < 10; i++) f.update(180.2 + i / 60, near, everything);
    expect(ls[0].count).toBe(1);
    for (let i = 0; i < 10; i++) f.update(190.2 + i / 60, near, everything);
    expect([ls[0].count, ls[1].count, ls[2].count]).toEqual([0, 0, 1]);
    for (let i = 0; i < 10; i++) f.update(5000 + i / 60, near, everything);
    expect(f.count).toBe(1);
  });

  it('fades the oldest non-fading entry each time the cap is passed', () => {
    const f = new DeadField(layers(1), [], { life: Infinity, cap: 2, fadeS: 100, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    const es = [0, 1, 2, 3, 4].map((i) => entry(i, i));
    es.forEach((e, i) => f.add(e, i, v, everything));
    expect(es.map((e) => e.fadeAt)).toEqual([2, 3, 4, Infinity, Infinity]);
  });

  it('writes times relative to the clock base and rewrites everything when the base moves', () => {
    const ls = layers(1);
    const f = new DeadField(ls, [], { life: Infinity, cap: 9, fadeS: 2, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    const seen: number[] = [];
    const e: DeadEntry = { x: 0, y: 0, z: 0, born: 5000, fadeAt: Infinity, lod: -1, write: (_l, _i, base) => { seen.push(base); } };
    f.base = 4096;
    f.update(5000, v, everything);
    f.add(e, 5000, v, everything);
    f.base = 5000;
    for (let i = 0; i < 10; i++) f.update(5000 + i / 60, v, everything);
    expect(seen).toEqual([4096, 5000]);
  });
});

describe('dead-unit field under a running war (stage 8)', () => {
  it('fades the oldest past the cap in place: its slot rewritten, no rebuild', () => {
    const ls = layers(1);
    const f = new DeadField(ls, [], { life: Infinity, cap: 3, fadeS: 2, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, everything);
    const writes: number[] = [];
    const mk = (x: number, born: number): DeadEntry => ({ x, y: 0, z: 0, born, fadeAt: Infinity, lod: -1, write: (l, i) => { writes.push(x); l.matrices[i * 16 + 12] = x; l.matrices[i * 16 + 13] = 0; } });
    const es = [0, 1, 2].map((i) => mk(i, i));
    es.forEach((e, i) => f.add(e, i, v, everything));
    const r = f.rebuilds;
    writes.length = 0;
    f.add(mk(3, 3), 3, v, everything);
    expect(es[0].fadeAt).toBe(3);
    // The new one appended, the faded one rewritten in its slot (its sink time changed).
    expect(writes.sort()).toEqual([0, 3]);
    expect(f.rebuilds).toBe(r);
    expect(ls[0].count).toBe(4);
  });

  it('a long war of deaths past the cap rebuilds rarely (expired, sunk bodies are dropped in batches)', () => {
    const ls = layers(2);
    const f = new DeadField(ls, [3], { life: Infinity, cap: 500, fadeS: 3, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, everything);
    let t = 0;
    let x = 0;
    // 60 fps, 4 deaths a frame for 60 s (8x speed at a busy front): 14,400 deaths.
    for (let frame = 0; frame < 3600; frame++) {
      t += 1 / 60;
      for (let k = 0; k < 4; k++) f.add(entry(x++ % 50, t), t, v, everything);
      f.update(t, v, everything);
    }
    // Every expired body went within the lazy window; the field never grows past cap + backlog.
    expect(f.count).toBeLessThanOrEqual(500 + 4 * 60 * 3 + 500 * 0.25 + 4);
    expect(f.rebuilds).toBeLessThan(3600 / 6 / 4);
    expect(ls[0].count + ls[1].count).toBe(f.count);
  });
});

describe('dead-unit field: retirement in a running war (stage 12)', () => {
  it('retires bodies in batches: a death every frame past the retire age does not rebuild every few frames', () => {
    const ls = layers(3);
    const f = new DeadField(ls, [3, 1], { life: Infinity, cap: 4000, fadeS: 3, radius: 4, retireAfter: 180, retireLod: 2 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, everything);
    let t = 0;
    let x = 0;
    // 60 fps, a death every 15 frames (4 a second, under the cap) for 5 minutes: from 180 s on a
    // body reaches the retire age every 15 frames.
    for (let frame = 0; frame < 300 * 60; frame++) {
      t += 1 / 60;
      if (frame % 15 === 0) f.add(entry(x++ % 50, t), t, v, everything);
      f.update(t, v, everything);
    }
    // 120 s of retirements: batched (about one rebuild per RETIRE_LAG_S), not one per body.
    expect(f.rebuilds).toBeLessThan(30);
    // Every body older than retireAfter + the lag is at the retire level, the rest at level 0.
    expect(ls[2].count).toBeGreaterThanOrEqual(4 * (300 - 180 - 11));
    expect(ls[0].count + ls[2].count).toBe(f.count);
  });

  it('stage 12: long-lived corpses are never retired: an old body at close range keeps its distance level (no coarse mannequins)', async () => {
    const { LONG_LIVES } = await import('../src/render/units/life');
    expect(LONG_LIVES.retireS).toBeUndefined();
    // The corpse field as SoldierArt builds it (CORPSE_LOD_PPM, no retire): a 10-minute-old body at close range.
    const ls = layers(4);
    const f = new DeadField(ls, CORPSE_LOD_PPM, { life: Infinity, cap: 4000, fadeS: 3, radius: 4 });
    const close = setLodView(newLodView(), 0, 10, 0, 300, 10, true);
    f.update(0, close, everything);
    f.add(entry(0, 0), 0, close, everything);
    for (let i = 0; i < 30; i++) f.update(600 + i / 60, close, everything);
    expect(ls.map((l) => l.count)).toEqual([0, 1, 0, 0]);
  });
});
