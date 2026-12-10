import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newLodView } from '../src/render/units/lod';
import { newTankMotion, type TankMotion, type TankPose } from '../src/render/units/tankArt';
import { drawVehicle, FrozenVehicles, newFrozen, type TankSink } from '../src/render/units/tankFreeze';

/** A fake TankArt: level from a settable value, counts fresh pushes and re-appended instances. */
class Sink implements TankSink {
  readonly lodPpm = [5, 1.6];
  level = 0;
  fresh = 0;
  reused = 0;
  kept = 0;
  released = 0;
  lastPose: TankPose | null = null;
  lodAt(): number { return this.level; }
  push(p: TankPose): number { this.fresh++; this.lastPose = { ...p }; return 0; }
  keep(lod: number): unknown { this.kept++; return { lod }; }
  release(): void { this.released++; }
}

/** drawVehicle counting a reuse (the frozen slot stays, nothing written). */
function draw(s: Sink, m: TankMotion, f: ReturnType<typeof newFrozen>, p: TankPose, view = 1, frame = 0): boolean {
  const r = drawVehicle(s, m, f, p, newLodView(), view, 1 / 60, frame);
  if (r) s.reused++;
  return r;
}

const color = new THREE.Color(1, 0, 0);
const pose = (o: Partial<TankPose> = {}): TankPose => ({ x: 10, y: 1, z: 20, heading: 0.5, pitch: 0, roll: 0, scale: 1.75, turretRel: 0, gunElev: 0.03, recoil: 0, setup: 0, color, ...o });

/** A vehicle parked long enough to be frozen (springs settled, standing). */
function parked(): { s: Sink; m: TankMotion; f: ReturnType<typeof newFrozen> } {
  const s = new Sink();
  const m = newTankMotion();
  const f = newFrozen();
  for (let i = 0; i < 3; i++) draw(s, m, f, pose());
  expect(f.ok).toBe(true);
  s.fresh = 0;
  s.reused = 0;
  return { s, m, f };
}

describe('parked vehicles are frozen (stage 5)', () => {
  it('re-appends a parked vehicle unchanged under the same camera', () => {
    const { s, m, f } = parked();
    for (let i = 0; i < 5; i++) expect(draw(s, m, f, pose())).toBe(true);
    expect(s.reused).toBe(5);
    expect(s.fresh).toBe(0);
  });

  it('wakes the same frame it starts moving (its kept slot freed), and stays awake while it moves', () => {
    const { s, m, f } = parked();
    expect(draw(s, m, f, pose({ x: 10.1 }))).toBe(false);
    expect(s.lastPose!.x).toBeCloseTo(10.1);
    expect(f.ok).toBe(false);
    expect(s.released).toBe(1);
    expect(draw(s, m, f, pose({ x: 10.2 }))).toBe(false);
    expect(m.trackL).toBeGreaterThan(0);
  });

  it('wakes on a traverse, a shot, a slope or setup change, a new colour', () => {
    for (const change of [{ turretRel: 0.2 }, { recoil: 1 }, { pitch: 0.05 }, { setup: 1 }, { gunElev: 0.3 }, { color: new THREE.Color(0, 1, 0) }] as Partial<TankPose>[]) {
      const { s, m, f } = parked();
      expect(draw(s, m, f, pose(change))).toBe(false);
      expect(s.fresh).toBe(1);
    }
  });

  it('wakes on a camera change and takes the new level of detail that frame', () => {
    const { s, m, f } = parked();
    s.level = 1;
    expect(draw(s, m, f, pose(), 2)).toBe(false);
    expect(m.lod).toBe(1);
    expect(s.lastPose).not.toBeNull();
    // Kept again once the camera held for a frame (stage 7), at the new level.
    expect(draw(s, m, f, pose(), 2)).toBe(false);
    expect(f.lod).toBe(1);
    expect(draw(s, m, f, pose(), 2)).toBe(true);
  });

  it('never keeps a vehicle whose pose changes every frame (a traversing turret: no keep / release churn)', () => {
    const { s, m, f } = parked();
    const keptBefore = s.kept;
    for (let i = 1; i <= 10; i++) expect(draw(s, m, f, pose({ turretRel: i * 0.01 }))).toBe(false);
    expect(s.kept).toBe(keptBefore);
    expect(s.released).toBe(1);
    // It stops traversing: kept on the second still frame, reused from the third.
    expect(draw(s, m, f, pose({ turretRel: 0.1 }))).toBe(false);
    expect(s.kept).toBe(keptBefore + 1);
    expect(draw(s, m, f, pose({ turretRel: 0.1 }))).toBe(true);
  });

  it('starts awake after death (a forgotten vehicle gets fresh motion and freeze state)', () => {
    const s = new Sink();
    expect(draw(s, newTankMotion(), newFrozen(), pose())).toBe(false);
    expect(s.fresh).toBe(1);
  });

  it('does not step the springs while it stands', () => {
    const { s, m, f } = parked();
    const before = { ...m };
    f.ok = false;
    draw(s, m, f, pose());
    expect(m.trackL).toBe(before.trackL);
    expect(m.pitch).toBe(before.pitch);
    expect(m.speed).toBe(0);
  });
});

describe('squad freeze key (stage 5)', () => {
  it('is stable for unchanged inputs and changes with any place, facing, posture, speed or firing', async () => {
    const { squadKey } = await import('../src/render/units/squadView');
    const d = new Float64Array(7 * 4);
    for (let i = 0; i < d.length; i++) d[i] = (i * 37) % 11 + 0.25;
    const k = squadKey(d, 4, false);
    expect(squadKey(d, 4, false)).toBe(k);
    expect(squadKey(d, 4, true)).not.toBe(k);
    for (const i of [0, 3, 5, 6, 27]) {
      const e = d.slice();
      e[i] += 0.01;
      expect(squadKey(e, 4, false)).not.toBe(k);
    }
    expect(squadKey(d, 3, false)).not.toBe(k);
  });
});

describe('kept vehicles leave with their visibility (stage 6)', () => {
  it('frees a frozen vehicle not drawn this frame (culled, dead, gone) and keeps the drawn ones', () => {
    const s = new Sink();
    const set = new FrozenVehicles();
    const a = { m: newTankMotion(), f: newFrozen() };
    const b = { m: newTankMotion(), f: newFrozen() };
    for (let frame = 1; frame <= 3; frame++) {
      for (const v of [a, b]) { drawVehicle(s, v.m, v.f, pose(), newLodView(), 1, 1 / 60, frame); set.track(v.f, s); }
      set.sweep(frame);
    }
    expect(set.size).toBe(2);
    // Frame 4: only a is drawn (b left the view).
    drawVehicle(s, a.m, a.f, pose(), newLodView(), 1, 1 / 60, 4);
    set.track(a.f, s);
    set.sweep(4);
    expect(set.size).toBe(1);
    expect(b.f.ok).toBe(false);
    expect(s.released).toBe(1);
    // a dies: dropped at once.
    set.drop(a.f);
    expect(a.f.ok).toBe(false);
    expect(s.released).toBe(2);
  });

  it('takes a new level of detail in the same frame: the old slot freed, a new one kept', () => {
    const s = new Sink();
    const m = newTankMotion();
    const f = newFrozen();
    for (let i = 0; i < 3; i++) drawVehicle(s, m, f, pose(), newLodView(), 1, 1 / 60, i);
    const keptBefore = s.kept;
    s.level = 1;
    expect(drawVehicle(s, m, f, pose(), newLodView(), 2, 1 / 60, 3)).toBe(false);
    expect(s.released).toBe(1);
    expect(s.kept).toBe(keptBefore);
    expect(drawVehicle(s, m, f, pose(), newLodView(), 2, 1 / 60, 4)).toBe(false);
    expect(s.kept).toBe(keptBefore + 1);
    expect(f.lod).toBe(1);
  });
});
