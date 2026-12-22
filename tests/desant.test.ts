import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { LoadedSoldier } from '../src/render/units/assetLoader';
import { UnitViews } from '../src/render/unitViews';
import { UnitArt } from '../src/render/units/unitArt';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { clipsJson } from './fixtures/unitAssets';

/**
 * Units stage 12: Tank Desant riders are new-art soldiers kneeling on the hull's tilted deck (no 4.x
 * kneeling batch), they pitch with the hull on a slope, the tank's own stamp still holds while they
 * ride, and a rider who falls leaves a body on the ground.
 */

function soldierAsset(): LoadedSoldier {
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  return {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry', 'motor_inf'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [9, 3], clips: clipsJson(), variants: { rifle: 1, leader: 4, gunner: 2 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
}

const TANK = { id: 'medium_tank', kind: 'vehicle', memberCount: 0, maxHp: 300, setupSeconds: 0, packSeconds: 0 };
const SQUAD = { id: 'motor_inf', kind: 'infantry', memberCount: 8, maxHp: 80, setupSeconds: 0, packSeconds: 0 };

function unit(id: number, def: typeof TANK | typeof SQUAD, extra: Partial<Unit> = {}): Unit {
  return {
    id, def, owner: 0, hp: def.maxHp, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0.4, turret: 0.4,
    vseed: id * 7, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x: 50, z: 20 }, prev: { x: 50, z: 20 }, y: 0, ...extra,
  } as unknown as Unit;
}

function scene(slope: (x: number, z: number) => number, tankType = 'medium_tank') {
  const tank = unit(1, { ...TANK, id: tankType });
  const squad = unit(2, SQUAD, { ridingTankId: 1 } as Partial<Unit>);
  const us = [tank, squad];
  const byId = new Map(us.map((u) => [u.id, u]));
  const w = {
    aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
    tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: slope, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
  } as unknown as World & { time: number; tick: number };
  const v = new UnitViews(w, slope);
  v.art = new UnitArt(v.group, '');
  v.art.attach([soldierAsset()]);
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
  cam.position.set(50, 40, 60); cam.lookAt(50, 0, 20); cam.updateMatrixWorld();
  const run = (n: number) => { for (let i = 0; i < n; i++) { w.time += 1 / 60; v.art!.setView(cam, 2.2, 50); v.sync(0.5, 1 / 60, cam, 0, false); } };
  const art = v.art as unknown as { soldierList: { layers: { count: number; arrays: Float32Array[] }[]; corpseCount: number }[] };
  const riders = (): number[][] => {
    const out: number[][] = [];
    for (const s of art.soldierList) for (const l of s.layers) for (let i = 0; i < l.count; i++) out.push([...l.arrays[0].slice(i * 4, i * 4 + 3)]);
    return out;
  };
  return { v, w, squad, run, riders, art };
}

describe('Tank Desant riders (units stage 12)', () => {
  // 5.1 renderfix (Lead brief): at most four riders drawn (was five), two along each side of the deck.
  it('are four new-art soldiers on the deck, with no 4.x kneeling batch', () => {
    const s = scene(() => 0);
    s.run(10);
    expect(s.riders().length).toBe(4);
    const b = (s.v as unknown as { batches: Map<string, { mesh: THREE.InstancedMesh }> }).batches.get('soldierKneel');
    expect(b?.mesh.count ?? 0).toBe(0);
    // Flat ground: every rider kneels 1.05 m above the ground.
    for (const r of s.riders()) expect(r[1]).toBeCloseTo(1.05, 4);
  });

  it('pitch with the hull on a slope, and the tank keeps its stamp while they ride', () => {
    const s = scene((x) => x * 0.25);
    s.run(10);
    const tv = s.v.views.get(1)!;
    expect(Math.abs(tv.pitch) + Math.abs(tv.roll)).toBeGreaterThan(0.05);
    const rs = s.riders();
    // On the tilted deck each rider follows the slope under him (a flat deck at the hull's height,
    // as the 4.x riders had, would be off by up to ~0.5 m here), so their heights differ.
    for (const r of rs) expect(Math.abs(r[1] - (r[0] * 0.25 + 1.05))).toBeLessThan(0.1);
    const y = rs.map((r) => r[1]);
    expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(0.2);
    const before = tv.stamp ? Float64Array.from(tv.stamp) : null;
    s.run(5);
    expect(before).not.toBeNull();
    expect(Array.from(tv.stamp!)).toEqual(Array.from(before!));
  });

  it('a rider who falls leaves a body on the ground beside the hull', () => {
    const s = scene(() => 0);
    s.run(10);
    // 8 men, 4 on the deck (5.1 renderfix, was 5): down to 3 alive takes the four not drawn and one rider.
    s.squad.hp = 30;
    s.run(3);
    expect(s.riders().length).toBe(3);
    expect(s.art.soldierList[0].corpseCount).toBe(1);
  });

  for (const type of ['light_tank', 'medium_tank', 'heavy_tank']) {
    it(`${type}: every rider who falls lands beside the hull, never under it`, () => {
      const s = scene(() => 0, type);
      s.run(10);
      s.squad.hp = 1; // all fall, the drawn riders leave bodies
      s.run(3);
      const tv = s.v.views.get(1)!;
      const hl = tv.spec.foot[0] * tv.spec.scale;
      const hw = tv.spec.foot[1] * tv.spec.scale;
      const field = (s.art.soldierList[0] as unknown as { corpses: { entries: { x: number; z: number }[] } }).corpses;
      expect(field.entries.length).toBeGreaterThan(0);
      const ch = Math.cos(tv.heading); const sh = Math.sin(tv.heading);
      for (const e of field.entries) {
        const dx = e.x - tv.x; const dz = e.z - tv.z;
        const along = Math.abs(dx * ch + dz * sh);
        const across = Math.abs(-dx * sh + dz * ch);
        expect(along <= hl && across <= hw, `${type} body at ${along.toFixed(2)}, ${across.toFixed(2)} inside ${hl.toFixed(2)} x ${hw.toFixed(2)}`).toBe(false);
      }
    });
  }
});
