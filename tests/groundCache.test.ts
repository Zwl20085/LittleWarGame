import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { UnitViews } from '../src/render/unitViews';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * Units stage 12 (allocation): unit and soldier ground heights, hull rest poses and blob normals are
 * re-read only after a move. The cached run must draw exactly what a run that re-reads every frame
 * draws (heights, pitch, roll, blobs, every batch), over sloped ground, moving, turning and stopping.
 */

const DEFS = [
  { id: 'medium_tank', kind: 'vehicle', memberCount: 0, maxHp: 300, setupSeconds: 0, packSeconds: 0 },
  { id: 'at_gun', kind: 'gun', memberCount: 4, maxHp: 80, setupSeconds: 2, packSeconds: 2 },
  { id: 'infantry', kind: 'infantry', memberCount: 6, maxHp: 60, setupSeconds: 0, packSeconds: 0 },
];

function unit(id: number, def: (typeof DEFS)[number], x: number, z: number): Unit {
  return {
    id, def, owner: 0, hp: def.maxHp, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0.3, turret: 0.3,
    vseed: id * 7, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x, z }, prev: { x, z }, y: 0,
  } as unknown as Unit;
}

const slope = (x: number, z: number): number => Math.sin(x * 0.05) * 3 + Math.cos(z * 0.07) * 2 + x * 0.02;

function run(poison: boolean, surfaceChange = false): string[] {
  const us = [unit(1, DEFS[0], 10, 10), unit(2, DEFS[1], 40, 20), unit(3, DEFS[2], 70, 5)];
  const byId = new Map(us.map((u) => [u.id, u]));
  const w = {
    aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
    tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: slope, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
  } as unknown as World & { time: number; tick: number };
  // A surface that changes under still units at frame 100 (a bridge cut, a pontoon), with its revision.
  let lift = 0;
  let rev = 0;
  const surface = (x: number, z: number): number => slope(x, z) + lift;
  const v = new UnitViews(w, surface, null, () => rev);
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
  cam.position.set(40, 120, 140); cam.lookAt(40, 0, 0); cam.updateMatrixWorld();
  const out: string[] = [];
  for (let f = 0; f < 180; f++) {
    if (f % 3 === 0) {
      w.tick++; w.time += 0.05;
      for (const u of us) {
        u.prev = { x: u.pos.x, z: u.pos.z };
        const moving = (f > 20 && f < 70) || (f > 110 && f < 140);
        u.moving = moving; u.speedNow = moving ? 2 : 0;
        if (moving) u.pos = { x: u.pos.x + 0.3, z: u.pos.z + 0.1 };
        if (f === 90) { u.heading = 1.1; u.turret = 1.4; }
      }
    }
    if (surfaceChange && f === 100) { lift = 0.7; rev++; }
    if (poison) for (const view of v.views.values()) { view.groundCache.fill(NaN); view.groundAt.fill(NaN); }
    v.sync((f % 3) / 3, 1 / 60, cam, 0, false);
    for (const view of [...v.views.values()].sort((a, b) => a.id - b.id)) out.push(`${f} ${view.id} y ${view.y} p ${view.pitch} r ${view.roll}`);
    const blobs = (v as unknown as { blobs: { rows(): Float32Array } }).blobs.rows();
    out.push(`${f} blobs ${Array.from(blobs).join(',')}`);
    const batches = (v as unknown as { batches: Map<string, { mesh: THREE.InstancedMesh }> }).batches;
    for (const [k, b] of [...batches].sort()) out.push(`${f} ${k} ${Array.from((b.mesh.instanceMatrix.array as Float32Array).subarray(0, b.mesh.count * 16)).join(',')}`);
  }
  return out;
}

describe('ground caches draw what fresh ground reads draw (units stage 12)', () => {
  it('180 frames over sloped ground: cached == re-read every frame, row for row', () => {
    const a = run(false);
    const b = run(true);
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) expect(a[i]).toBe(b[i]);
  });

  it('the surface changing under halted units (new surface revision): cached == re-read, row for row', () => {
    const a = run(false, true);
    const b = run(true, true);
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) expect(a[i]).toBe(b[i]);
    // And the change is really drawn: the tank stands 0.7 m higher after it.
    const y = (rows: string[], f: number) => Number(rows.find((r) => r.startsWith(`${f} 1 y `))!.split(' ')[3]);
    expect(y(a, 105) - y(a, 95)).toBeCloseTo(0.7, 1);
  });
});
