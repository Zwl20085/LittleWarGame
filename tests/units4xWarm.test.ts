import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { warmObjects, warmRegistryNames } from '../src/render/perceptual/shaderWarm';
import { UnitViews } from '../src/render/unitViews';
import type { World } from '../src/sim/world';

/**
 * Units stage 12: the 4.x soldier batches still draw with the new art on (squads before their asset
 * has loaded, Tank Desant riders, gun crews before the gun's asset). Their programs are warmed at
 * load through the registry: one representative per soldier model, the live soldier material,
 * instanced with colour and stride, casting shadows (so the depth variant links too).
 */
describe('4.x soldier batches in the shader warm (units stage 12)', () => {
  it('registers one hidden-ready instanced representative per soldier model, on the live soldier material', () => {
    const w = { aliveUnits: [], units: new Map(), factions: [], visibleTo: [], tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: () => null } as unknown as World;
    const v = new UnitViews(w, () => 0);
    expect(warmRegistryNames()).toContain('units4x');
    const reps = warmObjects().filter((o) => o.name.startsWith('unitWarm4x:')) as THREE.InstancedMesh[];
    expect(reps.map((r) => r.name).sort()).toEqual(['soldier', 'soldierEngineer', 'soldierKneel', 'soldierMG', 'soldierOfficer', 'soldierRecon'].map((k) => `unitWarm4x:${k}`).sort());
    const live = v.batch('soldier').mesh;
    for (const r of reps) {
      expect(r.isInstancedMesh).toBe(true);
      expect(r.material).toBe(live.material);
      expect(r.castShadow).toBe(true);
      expect(r.instanceColor).not.toBeNull();
      expect(r.geometry.getAttribute('instanceStride')).toBeDefined();
      // Its own geometry: the live batches' shared geometry keeps its own stride attribute.
      expect(r.geometry).not.toBe(live.geometry);
    }
  });
});
