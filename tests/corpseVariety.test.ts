import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DeadField, type DeadEntry } from '../src/render/units/deadField';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { newLodView, setLodView } from '../src/render/units/lod';
import { BODY_GAP, FALL_SPREAD, fallPose, JITTER_MAX, JITTER_MIN, spreadSpot, THROW_MAX, THROW_MIN, type FallPose } from '../src/render/units/corpseVariety';

/**
 * Units stage 12: bodies of one squad no longer lie as parallel rows on the formation grid in
 * alternating poses (fx town-close still). Deterministic from the seed; never inside a building.
 */

const pose = (): FallPose => ({ x: 0, z: 0, face: 0, pick: 0 });
const squad = (vseed: number) => Array.from({ length: 10 }, (_, k) => vseed + k * 13);

describe('corpse variety (units stage 12)', () => {
  it('is deterministic: the same seed gives the same body', () => {
    const a = fallPose(1234, 10, 20, 0.5, null, null, pose());
    const b = fallPose(1234, 10, 20, 0.5, null, null, pose());
    expect(a).toEqual(b);
  });

  it('a squad facing one way does not lie one way: yaw spread, off-slot jitter in range', () => {
    const faces: number[] = [];
    for (const s of squad(777)) {
      const p = fallPose(s, 0, 0, 1.0, null, null, pose());
      const d = p.face - 1.0;
      expect(Math.abs(d)).toBeLessThanOrEqual(FALL_SPREAD + 1e-9);
      faces.push(d);
      const r = Math.hypot(p.x, p.z);
      expect(r).toBeGreaterThanOrEqual(JITTER_MIN - 1e-9);
      expect(r).toBeLessThanOrEqual(JITTER_MAX + 1e-9);
    }
    const mean = faces.reduce((a, b) => a + b, 0) / faces.length;
    const sd = Math.sqrt(faces.reduce((a, b) => a + (b - mean) ** 2, 0) / faces.length);
    // Old: ±0.12 rad (sd ~0.07). Now well spread.
    expect(sd).toBeGreaterThan(0.8);
  });

  it('pose choice is hashed: no strict A/B alternation along a squad, both poses common', () => {
    let alternating = 0;
    let ones = 0;
    let total = 0;
    for (let v = 0; v < 200; v++) {
      const picks = squad(v * 7919).map((s) => fallPose(s, 0, 0, 0, null, null, pose()).pick);
      if (picks.every((p, i) => i === 0 || p !== picks[i - 1])) alternating++;
      ones += picks.reduce((a, b) => a + b, 0);
      total += picks.length;
    }
    expect(alternating).toBeLessThan(5);
    expect(ones / total).toBeGreaterThan(0.4);
    expect(ones / total).toBeLessThan(0.6);
  });

  it('a blast throws the body away from the burst, any yaw', () => {
    for (let s = 0; s < 100; s++) {
      const p = fallPose(s, 5, 0, 0, { x: 0, z: 0 }, null, pose());
      const r = Math.hypot(p.x - 5, p.z);
      expect(r).toBeGreaterThanOrEqual(THROW_MIN - 1e-9);
      expect(r).toBeLessThanOrEqual(THROW_MAX + 1e-9);
      expect(p.x).toBeGreaterThan(5); // away from the burst at the origin (±0.4 rad spread)
    }
  });

  it('a blocked spot (building, water) keeps the body on its slot', () => {
    const blocked = (x: number) => x > 100;
    for (let s = 0; s < 50; s++) {
      const p = fallPose(s, 100, 0, 0, null, blocked, pose());
      if (p.x !== 100) expect(p.x).toBeLessThanOrEqual(100);
      else expect(p.z).toBe(0);
    }
    const all = fallPose(9, 3, 4, 0, null, () => true, pose());
    expect([all.x, all.z]).toEqual([3, 4]);
  });

  it('per-area cap: past 10 bodies in an 8 m square the oldest there sink, 15 s apart (5 s when far over); other squares untouched', () => {
    const l = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 1 }], 8).persistent();
    const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
    const f = new DeadField([l], [], { life: Infinity, cap: 4000, fadeS: 3, radius: 4, areaCap: { cell: 8, max: 10, gapS: 15 } });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, all);
    const mk = (x: number, z: number, born: number): DeadEntry => ({ x, y: 0, z, born, fadeAt: Infinity, lod: -1, write: () => {} });
    const square = Array.from({ length: 25 }, (_, i) => mk(1 + (i % 5), 1 + Math.floor(i / 5), i * 0.1));
    const other = Array.from({ length: 8 }, (_, i) => mk(20 + i * 0.5, 20, i));
    for (const e of square) f.add(e, e.born, v, all);
    for (const e of other) f.add(e, 3, v, all);
    // 15 over the cap in the square: the 15 oldest, first at once (2.4 s, the 25th death), then 15 s apart.
    const fading = square.filter((e) => e.fadeAt !== Infinity);
    expect(fading).toEqual(square.slice(0, 15));
    // 15 s apart while up to 15 lie there, then 5 s apart (over 1.5 x the cap: the next test).
    const gaps = fading.slice(1).map((e, i) => Math.round(e.fadeAt - fading[i].fadeAt));
    expect(gaps.every((g) => g === 15 || g === 5)).toBe(true);
    expect(gaps.indexOf(5) === -1 || gaps.slice(gaps.indexOf(5)).every((g) => g === 5)).toBe(true);
    expect(fading[0].fadeAt).toBeLessThanOrEqual(2.4 + 1e-9);
    expect(square.slice(15).every((e) => e.fadeAt === Infinity)).toBe(true);
    expect(other.every((e) => e.fadeAt === Infinity)).toBe(true);
    // A body arriving later in the square takes its turn after the scheduled ones.
    const late = mk(2, 2, 100);
    f.add(late, 100, v, all);
    expect(square[15].fadeAt).toBeGreaterThanOrEqual(100);
  });

  it('a formation dying in place does not pile up: each body finds a free spot within 1.5 m when there is one', () => {
    const placed: { x: number; z: number }[] = [];
    const crowded = (x: number, z: number) => placed.some((q) => Math.hypot(q.x - x, q.z - z) < BODY_GAP);
    // 30 men in close ranks (1.1 m x 1.4 m), all falling in their slots.
    for (let k = 0; k < 30; k++) {
      const p = { x: (k % 6) * 1.1, z: Math.floor(k / 6) * 1.4, face: 0, pick: 0 };
      spreadSpot(k * 7 + 3, crowded, null, p);
      expect(Math.hypot(p.x - (k % 6) * 1.1, p.z - Math.floor(k / 6) * 1.4)).toBeLessThanOrEqual(1.5 + 1e-9);
      placed.push({ x: p.x, z: p.z });
    }
    let overlaps = 0;
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) if (Math.hypot(placed[i].x - placed[j].x, placed[i].z - placed[j].z) < BODY_GAP) overlaps++;
    expect(overlaps).toBe(0);
  });

  it('the spread spot is deterministic and never lands where it is blocked', () => {
    const crowded = (x: number, z: number) => Math.hypot(x, z) < BODY_GAP;
    const a = { x: 0, z: 0, face: 0, pick: 0 };
    const b = { x: 0, z: 0, face: 0, pick: 0 };
    spreadSpot(42, crowded, (x) => x > 0, a);
    spreadSpot(42, crowded, (x) => x > 0, b);
    expect(a).toEqual(b);
    expect(a.x).toBeLessThanOrEqual(0);
  });

  it('a square far over its cap (over 1.5x) sinks its surplus three times as fast', () => {
    const l = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 1 }], 8).persistent();
    const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
    const f = new DeadField([l], [], { life: Infinity, cap: 4000, fadeS: 3, radius: 4, areaCap: { cell: 8, max: 10, gapS: 15 } });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, all);
    const mk = (i: number): DeadEntry => ({ x: 1 + (i % 6) * 0.9, y: 0, z: 1 + Math.floor(i / 6), born: 0, fadeAt: Infinity, lod: -1, write: () => {} });
    const es = Array.from({ length: 30 }, (_, i) => mk(i));
    for (const e of es) f.add(e, 0, v, all);
    const t = es.filter((e) => e.fadeAt !== Infinity).map((e) => e.fadeAt).sort((x, y) => x - y);
    expect(t.length).toBe(20);
    // Up to 15 lying there (1.5 x 10, sinking ones counted until they have sunk): 15 s apart; past it, 5 s.
    expect(t[1] - t[0]).toBeCloseTo(15);
    expect(t[19] - t[18]).toBeCloseTo(5);
    // All 20 surplus bodies gone well before 20 x 15 s.
    expect(t[19]).toBeLessThan(150);
  });

  it('crowdedAt sees the bodies of the neighbouring squares, not the sinking ones', () => {
    const l = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 1 }], 8).persistent();
    const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
    const f = new DeadField([l], [], { life: Infinity, cap: 4000, fadeS: 3, radius: 4, areaCap: { cell: 8, max: 10, gapS: 15 } });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, all);
    f.add({ x: 7.9, y: 0, z: 4, born: 0, fadeAt: Infinity, lod: -1, write: () => {} }, 0, v, all);
    expect(f.crowdedAt(8.3, 4, BODY_GAP)).toBe(true);
    expect(f.crowdedAt(9.5, 4, BODY_GAP)).toBe(false);
  });

  it('squares are dropped once all their bodies have sunk (the map does not keep every square ever fought over)', () => {
    const l = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 1 }], 8).persistent();
    const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
    const f = new DeadField([l], [], { life: 20, cap: 4000, fadeS: 3, radius: 4, areaCap: { cell: 8, max: 10, gapS: 15 } });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    f.update(0, v, all);
    for (let i = 0; i < 60; i++) f.add({ x: (i % 10) * 9, y: 0, z: Math.floor(i / 10) * 9, born: 0, fadeAt: Infinity, lod: -1, write: () => {} }, 0, v, all);
    for (let i = 0; i < 10; i++) f.update(0.5 + i / 60, v, all);
    expect(f.areaCells).toBeGreaterThan(30);
    for (let i = 0; i < 120; i++) f.update(30 + i / 60, v, all);
    expect(f.count).toBe(0);
    expect(f.areaCells).toBe(0);
  });
});
