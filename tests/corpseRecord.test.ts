import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AnimTracks, clipTable, packAnim } from '../src/render/units/animClips';
import { CorpseRecord } from '../src/render/units/corpseRecord';
import { DeadField, type DeadEntry } from '../src/render/units/deadField';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { newLodView, setLodView } from '../src/render/units/lod';
import { SOLDIER_ATTRS } from '../src/render/units/vatMaterial';
import { clipsJson } from './fixtures/unitAssets';

/**
 * Units stage 12: pooled corpse records. A record writes exactly what the per-death closure wrote
 * (place, clocks, tint, shape), and the field hands every entry it lets go of back to its owner.
 */

const clips = clipTable(clipsJson())!;
const FPS = 20;
const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));

function layer(): InstanceLayer {
  return new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, SOLDIER_ATTRS, 8, true, { matrix: false }).persistent();
}

describe('corpse records (units stage 12)', () => {
  it('writes the same instance data as the per-death closure did', () => {
    const t = new AnimTracks(1);
    t.cur[0] = 3; t.t0[0] = 10.5; t.rate[0] = 1.1; t.prev[0] = 1; t.prevT0[0] = 8.25; t.prevRate[0] = 0.9; t.tSwitch[0] = 10.5;
    const look = [0.2, 0.3, 0.4, 0.8, 0.5, 1.05, 0.97];
    const c = Math.cos(0.7); const s = Math.sin(0.7);
    const rec = new CorpseRecord(clips, FPS).set(5, 1.5, -7, c, s, 10.5, t, look, 9);
    rec.fadeAt = 30;
    const a = layer();
    const i = a.add();
    rec.write(a, i, 4);
    // The old closure: writePlace + packAnim(entry.fadeAt) + tint + shape.
    const b = layer();
    const j = b.add();
    const [p, x, y, z, tint, v] = b.arrays;
    p.set([5, 1.5, -7, Math.atan2(s, c)], j * 4);
    packAnim(x, y, z, j * 4, clips, t, 0, 9, 30, 4, FPS);
    tint.set(look.slice(0, 3), j * 3);
    v.set(look.slice(3), j * 4);
    for (let k = 0; k < a.arrays.length; k++) expect(Array.from(a.arrays[k])).toEqual(Array.from(b.arrays[k]));
  });

  it('the field gives back what it drops, and a reused record carries only its new body', () => {
    const dropped: DeadEntry[] = [];
    const l = layer();
    const f = new DeadField([l], [], { life: 10, cap: 99, fadeS: 2, radius: 4 }, (e) => dropped.push(e));
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    const t = new AnimTracks(1);
    t.cur[0] = 2; t.prev[0] = 2;
    f.update(0, v, all);
    const first = new CorpseRecord(clips, FPS).set(1, 0, 1, 1, 0, 0, t, [1, 1, 1, 1, 1, 1, 1], 1);
    f.add(first, 0, v, all);
    for (let i = 0; i < 40; i++) f.update(11 + i / 60, v, all);
    expect(f.count).toBe(0);
    expect(dropped).toEqual([first]);
    const again = (dropped.pop() as CorpseRecord).set(2, 0, 2, 1, 0, 20, t, [0, 0, 0, 0, 0, 1, 1], 2);
    expect(again).toBe(first);
    expect(again.fadeAt).toBe(Infinity);
    expect(again.born).toBe(20);
    f.add(again, 20, v, all);
    f.update(20, v, all);
    expect(l.count).toBe(1);
    expect(l.arrays[0][0]).toBe(2);
    f.clear();
    expect(dropped).toEqual([first]);
  });
});
