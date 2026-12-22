import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { UnitViews } from '../src/render/unitViews';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * Units stage 12: interpolateFacing skips a frame whose inputs repeat (same tick, alpha, sim heading
 * and turret). With the sim lagging (alpha clamped, no new tick) and dt > 0: a tank's facing is the
 * same function of those inputs (nothing to converge), while a crewed gun's rate-capped traverse
 * keeps turning frame by frame until it reaches the target.
 */

const TANK = { id: 'medium_tank', kind: 'vehicle', memberCount: 0, maxHp: 300, setupSeconds: 0, packSeconds: 0 };
const GUN = { id: 'at_gun', kind: 'gun', memberCount: 4, maxHp: 80, setupSeconds: 2, packSeconds: 2 };

function unit(id: number, def: typeof TANK, x: number): Unit {
  return {
    id, def, owner: 0, hp: def.maxHp, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0, turret: 0,
    vseed: id, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x, z: 0 }, prev: { x, z: 0 }, y: 0,
  } as unknown as Unit;
}

describe('interpolateFacing under a lagging sim (units stage 12)', () => {
  it('tank: facing holds the lerp of its inputs; gun crew: traverse keeps converging with dt > 0', () => {
    const tank = unit(1, TANK, 0);
    const gun = unit(2, GUN, 20);
    const us = [tank, gun];
    const byId = new Map(us.map((u) => [u.id, u]));
    const w = {
      aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
      tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
    } as unknown as World & { time: number; tick: number };
    const v = new UnitViews(w, () => 0);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    cam.position.set(10, 60, 60); cam.lookAt(10, 0, 0); cam.updateMatrixWorld();
    for (let f = 0; f < 10; f++) v.sync(0.5, 1 / 60, cam, 0, false);
    // One sim tick turns both to 1.2 rad, then the sim stalls: alpha sits at 1 for 40 frames.
    w.tick++;
    tank.heading = 1.2; tank.turret = 1.2; gun.heading = 1.2; gun.turret = 1.2;
    const gunH: number[] = [];
    for (let f = 0; f < 40; f++) {
      v.sync(1, 1 / 60, cam, 0, false);
      expect(v.views.get(1)!.heading).toBeCloseTo(1.2, 9);
      gunH.push(v.views.get(2)!.heading);
    }
    // The gun turned on every lagging frame until it arrived (no frame skipped while short of it).
    for (let i = 1; i < gunH.length; i++) {
      if (gunH[i - 1] < 1.2 - 1e-9) expect(gunH[i]).toBeGreaterThan(gunH[i - 1]);
    }
    expect(gunH[0]).toBeLessThan(1.2);
  });
});
