import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { TankArt } from '../src/render/units/tankArt';
import { UnitViews, VEHICLE_SHADOW_OFF, VEHICLE_SHADOW_ON } from '../src/render/unitViews';
import type { World } from '../src/sim/world';

/**
 * Units stage 12: vehicles and wrecks stop casting shadows at the far zooms (under VEHICLE_SHADOW_OFF
 * px/m), come back over VEHICLE_SHADOW_ON (hysteresis: a zoom resting between does not flicker),
 * and TankArt's casters are all off below / exactly as before above (level 0 casts through its
 * proxy, never itself).
 */

function fakeTank(): TankArt {
  // A TankArt's shadow switch over three live levels, a proxy and two wreck levels (no asset needed).
  const g = new THREE.Group();
  const layer = () => new InstanceLayer(g, new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), new THREE.MeshDepthMaterial(), [], 4);
  const live = [layer(), layer(), layer()];
  const proxy = layer().castOnlyShadows();
  const wrecks = [layer(), layer()];
  live[0].shadow = false;
  const t = Object.create(TankArt.prototype) as TankArt;
  Object.assign(t, { live, proxy, wreckLayers: wrecks });
  return t;
}
const casters = (t: TankArt): boolean[] => {
  const o = t as unknown as { live: InstanceLayer[]; proxy: InstanceLayer; wreckLayers: InstanceLayer[] };
  return [...o.live, o.proxy, ...o.wreckLayers].map((l) => l.mesh.castShadow);
};

describe('vehicle shadows at far zoom (units stage 12)', () => {
  it('TankArt: all casters off when switched off; back exactly as before (level 0 through its proxy)', () => {
    const t = fakeTank();
    const before = casters(t);
    expect(before).toEqual([false, true, true, true, true, true]);
    t.shadows = false;
    expect(casters(t).every((c) => !c)).toBe(true);
    t.shadows = true;
    expect(casters(t)).toEqual(before);
  });

  it('thresholds from the A/B stills: off under 1.1 px/m, on over 1.4 (2.0 still showed 870 px convoy shadows)', () => {
    expect(VEHICLE_SHADOW_OFF).toBe(1.1);
    expect(VEHICLE_SHADOW_ON).toBe(1.4);
  });

  it('UnitViews: off under the low threshold, on over the high one, unchanged in between (no flicker)', () => {
    const w = { aliveUnits: [], units: new Map(), factions: [], visibleTo: [], tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0 }, unitAlive: () => null } as unknown as World;
    const v = new UnitViews(w, () => 0);
    const seen: boolean[] = [];
    v.art = { setVehicleShadows: (on: boolean) => seen.push(on) } as unknown as UnitViews['art'];
    const mid = (VEHICLE_SHADOW_OFF + VEHICLE_SHADOW_ON) / 2;
    for (const ppm of [5, mid, VEHICLE_SHADOW_OFF - 0.01, mid, mid, VEHICLE_SHADOW_ON + 0.01, mid]) v.vehicleShadowsAt(ppm);
    expect(seen).toEqual([true, true, false, false, false, true, true]);
  });
});
