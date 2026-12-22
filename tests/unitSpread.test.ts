import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { LoadedSoldier } from '../src/render/units/assetLoader';
import { UnitViews } from '../src/render/unitViews';
import { UnitArt } from '../src/render/units/unitArt';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { clipsJson } from './fixtures/unitAssets';

/**
 * Units stage 12, Variant A (`?unitspread=on`): moving L2 squads re-place their men one frame in
 * three; between, the kept soldiers shift with the squad. Levels 0 and 1 are untouched (identical
 * rows); at L2 every soldier stays close to where the full path puts him.
 */

function soldierAsset(): LoadedSoldier {
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  return {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [9, 3], clips: clipsJson(), variants: { rifle: 1, leader: 4, gunner: 2 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
}

const DEF = { id: 'infantry', kind: 'infantry', memberCount: 8, maxHp: 80, setupSeconds: 0, packSeconds: 0 };

function make(spread: boolean, far: boolean, speed = 1, turnAt = -1, haltAt = -1) {
  const us = [1, 2, 3].map((id) => ({
    id, def: DEF, owner: 0, hp: 80, moving: true, speedNow: 2, targetId: null, moraleState: 'normal', heading: 0, turret: 0,
    vseed: id * 7, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x: id * 30, z: 0 }, prev: { x: id * 30, z: 0 }, y: 0,
  }) as unknown as Unit);
  const byId = new Map(us.map((u) => [u.id, u]));
  const w = {
    aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
    tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
  } as unknown as World & { time: number; tick: number };
  const v = new UnitViews(w, () => 0);
  v.art = new UnitArt(v.group, '');
  v.art.attach([soldierAsset()]);
  v.art.spread = spread;
  v.stampsOn = false;
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 8000);
  // Far: soldiers at level 2 (ppm under 3); near: level 0/1.
  if (far) cam.position.set(60, 700, 900); else cam.position.set(60, 30, 40);
  cam.lookAt(60, 0, 0); cam.updateMatrixWorld();
  const frame = (f: number) => {
    if (f % 3 === 0) {
      w.tick++; w.time += 0.05;
      for (const u of us) {
        u.prev = { ...u.pos };
        const halted = haltAt >= 0 && f >= haltAt;
        const turned = turnAt >= 0 && f >= turnAt;
        u.moving = !halted; u.speedNow = halted ? 0 : 2 * speed;
        if (turned) u.heading = Math.PI / 2;
        if (!halted) u.pos = turned ? { x: u.pos.x + 0.03 * speed, z: u.pos.z + 0.12 * speed } : { x: u.pos.x + 0.12 * speed, z: u.pos.z + 0.03 * speed };
      }
    }
    v.art!.setView(cam, far ? 0.3 : 6, far ? 1100 : 50);
    v.sync((f % 3) / 3, 1 / 60, cam, 0, false);
  };
  const places = (): number[][] => {
    const art = v.art as unknown as { soldierList: { layers: { count: number; arrays: Float32Array[] }[] }[] };
    const out: number[][] = [];
    for (const s of art.soldierList) for (const [li, l] of s.layers.entries()) for (let i = 0; i < l.count; i++) out.push([li, ...l.arrays[0].slice(i * 4, i * 4 + 3)]);
    return out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[3] - b[3]);
  };
  return { v, frame, places };
}

describe('Variant A: spread L2 squads (units stage 12)', () => {
  it('levels 0 and 1: nothing changes (rows identical with the switch on and off)', () => {
    const a = make(true, false);
    const b = make(false, false);
    for (let f = 0; f < 120; f++) { a.frame(f); b.frame(f); }
    expect(a.places().every((p) => p[0] < 2)).toBe(true);
    expect(a.places()).toEqual(b.places());
  });

  it('level 2: every soldier within 0.25 m of the full path, frame after frame', () => {
    const a = make(true, true);
    const b = make(false, true);
    let worst = 0;
    for (let f = 0; f < 180; f++) {
      a.frame(f); b.frame(f);
      if (f < 30) continue;
      const pa = a.places();
      const pb = b.places();
      expect(pa.length).toBe(pb.length);
      expect(pa.every((p) => p[0] === 2)).toBe(true);
      // Each soldier against the nearest one of the full path (slot order differs between the two runs).
      for (const p of pa) worst = Math.max(worst, Math.min(...pb.map((q) => Math.hypot(p[1] - q[1], p[3] - q[3]))));
      if (process.env.SPREAD_DEBUG && f % 10 === 0) console.log(f, worst.toFixed(3), pa.slice(0, 3).map((p) => p.map((x) => x.toFixed(2)).join(',')).join(' | '), '||', pb.slice(0, 3).map((p) => p.map((x) => x.toFixed(2)).join(',')).join(' | '));
    }
    expect(worst).toBeLessThan(0.25);
  });

  it('level 2, march with a 90 degree turn and a halt, 1x and 8x: no man jumps more than 0.15 m beyond the largest step of the full path', () => {
    // Largest frame-to-frame move of any drawn man (each against the nearest man of the frame before).
    const steps = (r: ReturnType<typeof make>): number => {
      let prev: number[][] | null = null;
      let worst = 0;
      for (let f = 0; f < 240; f++) {
        r.frame(f);
        const p = r.places();
        if (prev && f > 30) for (const a of p) worst = Math.max(worst, Math.min(...prev.map((b) => Math.hypot(a[1] - b[1], a[3] - b[3]))));
        prev = p;
      }
      return worst;
    };
    for (const speed of [1, 8]) {
      const on = steps(make(true, true, speed, 90, 170));
      const off = steps(make(false, true, speed, 90, 170));
      if (process.env.SPREAD_DEBUG) console.log(`speed ${speed}: largest step on ${on.toFixed(3)} m, off ${off.toFixed(3)} m`);
      expect(on - off).toBeLessThan(0.15);
    }
  });
});
