import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { LoadedSoldier } from '../src/render/units/assetLoader';
import { UnitArt } from '../src/render/units/unitArt';
import { UnitViews } from '../src/render/unitViews';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { clipsJson } from './fixtures/unitAssets';

/**
 * Capture pin for paused A/B pairs (scripts/perceptual-freeze.mjs, `units.setAnimTime`): after the
 * pin every drawn soldier whose current clip loops shows the same phase (uTime - t0 = t) with the
 * blend from his previous clip over, whatever the page's clock history; releasing it (null) leaves
 * live clocks alone.
 */

function soldierAsset(): LoadedSoldier {
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  return {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [9, 3], clips: clipsJson(), variants: { rifle: 1, leader: 4, gunner: 2 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
}

const SQUAD = { id: 'infantry', kind: 'infantry', memberCount: 8, maxHp: 80, setupSeconds: 0, packSeconds: 0 };

function page(frames: number) {
  const u = {
    id: 2, def: SQUAD, owner: 0, hp: 80, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0.4, turret: 0.4,
    vseed: 14, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x: 50, z: 20 }, prev: { x: 50, z: 20 }, y: 0,
  } as unknown as Unit;
  const w = {
    aliveUnits: [u], units: new Map([[2, u]]), factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
    tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: () => u,
  } as unknown as World & { time: number; tick: number };
  const v = new UnitViews(w, () => 0);
  v.art = new UnitArt(v.group, '');
  v.art.attach([soldierAsset()]);
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
  cam.position.set(50, 40, 60); cam.lookAt(50, 0, 20); cam.updateMatrixWorld();
  const run = (n: number, dt: number) => { for (let i = 0; i < n; i++) { w.time += dt; w.tick++; v.art!.setView(cam, 2.2, 50); v.sync(0.5, dt, cam, 0, false); } };
  run(frames, 1 / 60);
  const s = (v.art as unknown as { soldierList: { clock: { uTime: { value: number } }; layers: { count: number; arrays: Float32Array[] }[] }[] }).soldierList[0];
  /** Per drawn soldier: [looped?, uTime - t0, uTime - switch time]. */
  const clocks = (): number[][] => {
    const out: number[][] = [];
    const now = s.clock.uTime.value;
    for (const l of s.layers) for (let i = 0; i < l.count; i++) {
      const a = l.arrays[1]; const c = l.arrays[3];
      out.push([a[i * 4 + 1] > 0 ? 1 : 0, now - a[i * 4 + 2], now - c[i * 4]]);
    }
    return out;
  };
  return { v, run, clocks };
}

describe('units capture pin (setAnimTime)', () => {
  it('two pages with different clock histories show the same loop phase once pinned (paused)', () => {
    const p1 = page(30);
    const p2 = page(97);
    for (const p of [p1, p2]) { p.v.setAnimTime(0.75); p.run(2, 0); }
    const c1 = p1.clocks();
    const c2 = p2.clocks();
    expect(c1.length).toBe(8);
    expect(c2.length).toBe(8);
    for (const c of [...c1, ...c2]) {
      expect(c[0]).toBe(1);
      expect(c[1]).toBeCloseTo(0.75, 4);
      expect(c[2]).toBeGreaterThan(1);
    }
  });

  it('released (null): clocks run live again', () => {
    const p = page(30);
    p.v.setAnimTime(0.75); p.run(2, 0);
    p.v.setAnimTime(null); p.run(40, 1 / 60);
    // Live idle clocks were started during the first 30 frames' walk-in, not 0.75 s before now.
    expect(p.clocks().some((c) => Math.abs(c[1] - 0.75) > 0.01)).toBe(true);
  });
});
