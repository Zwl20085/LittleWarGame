import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { LoadedSoldier } from '../src/render/units/assetLoader';
import { UnitViews } from '../src/render/unitViews';
import { UnitArt } from '../src/render/units/unitArt';
import { CONSTANT_UNIT_KEYS, STAMP_UNIT_KEYS } from '../src/render/units/unitStamp';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { clipsJson } from './fixtures/unitAssets';

/** A soldier asset over dummy geometry and textures, with the real clip table (units: infantry). */
function soldierAsset(): LoadedSoldier {
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  return {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [9, 3], clips: clipsJson(), variants: { rifle: 1, leader: 4, gunner: 2 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
}

const DEF = { id: 'infantry', kind: 'infantry', memberCount: 6, maxHp: 60, setupSeconds: 0, packSeconds: 0 };

function unit(id: number, x: number, z: number): Unit {
  return {
    id, def: DEF, owner: id % 2, hp: 60, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0.3, turret: 0.3,
    vseed: id * 7, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x, z }, prev: { x, z },
  } as unknown as Unit;
}

function world(units: Unit[]): World & { time: number; tick: number } {
  const byId = new Map(units.map((u) => [u.id, u]));
  return {
    aliveUnits: units, units: byId, factions: [{ color: '#aa4444', alive: true }, { color: '#4444aa', alive: true }], visibleTo: [new Set<number>(), new Set<number>()],
    shown(this: unknown, f: number, u: Unit): boolean { return u.owner === f || (this as unknown as World).visibleTo[f].has(u.id); }, // (World.shown without a pact)
    tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
  } as unknown as World & { time: number; tick: number };
}

/** Sorted rows of every soldier layer and the blob layer of a UnitViews' art. */
function rows(v: UnitViews): string {
  const art = v.art as unknown as { soldierList: { layers: { count: number; arrays: Float32Array[] }[] }[] };
  const out: string[] = [];
  for (const s of art.soldierList) for (const l of s.layers) for (let i = 0; i < l.count; i++) out.push(l.arrays.map((a) => { const k = a.length / Math.max(1, (a.length / (l.arrays[0].length / 4)) * 0 + 1); void k; return ''; }).join(''));
  for (const s of art.soldierList) for (const [li, l] of s.layers.entries()) {
    const sizes = [4, 4, 4, 4, 3, 4];
    for (let i = 0; i < l.count; i++) out.push(`${li}:` + l.arrays.map((a, j) => [...a.slice(i * sizes[j], (i + 1) * sizes[j])].map((x) => x.toFixed(4)).join(',')).join('|'));
  }
  const b = (v as unknown as { blobs: { rows(): Float32Array } }).blobs.rows();
  for (let i = 0; i < b.length; i += 16) out.push('b:' + [...b.slice(i, i + 16)].map((x) => x.toFixed(4)).join(','));
  return out.filter((r) => r !== '').sort().join('\n');
}

function camera(ppmScale: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
  c.position.set(60, 120 / ppmScale, 140 / ppmScale);
  c.lookAt(60, 0, 0);
  c.updateMatrixWorld();
  return c;
}

describe('unit stamps: skipping unchanged units changes nothing drawn (stage 12)', () => {
  it('golden: 240 frames of marching, halting, a pause, a casualty, firing and a zoom across a level, stamps on == stamps off', () => {
    const make = (on: boolean) => {
      const us = [unit(1, 0, 0), unit(2, 30, 10), unit(3, 60, -5), unit(4, 90, 15), unit(5, 120, 0)];
      const w = world(us);
      const v = new UnitViews(w, () => 0);
      v.stampsOn = on;
      v.art = new UnitArt(v.group, '');
      v.art.attach([soldierAsset()]);
      return { us, w, v };
    };
    const A = make(true);
    const B = make(false);
    let skipped = 0;
    for (let frame = 0; frame < 240; frame++) {
      const paused = frame >= 100 && frame < 140;
      const dt = paused ? 0 : 1 / 60;
      const zoom = frame < 180 ? 1 : 3;
      for (const S of [A, B]) {
        const { us, w, v } = S;
        if (!paused) { w.time += dt; if (frame % 3 === 0) w.tick++; }
        // Unit 1 marches until frame 60, then halts; unit 3 fires from frame 150; unit 4 loses men at 160.
        const u1 = us[0];
        u1.prev = { ...u1.pos } as Unit['prev'];
        if (frame < 60 && !paused) { u1.pos = { x: u1.pos.x + 0.05, z: u1.pos.z } as Unit['pos']; u1.moving = true; u1.speedNow = 3; } else if (!paused) { u1.moving = false; u1.speedNow = 0; }
        if (frame === 150) us[2].lastFiredAt = w.time;
        if (frame === 160) us[3].hp = 30;
        const cam = camera(zoom);
        v.art!.setView(cam, 2.2 * zoom, 150 / zoom);
        v.sync(paused ? 1 : 0.5, dt, cam, 0, false);
      }
      const ra = rows(A.v); const rb = rows(B.v);
      if (ra !== rb) {
        const xa = ra.split('\n'); const xb = rb.split('\n');
        const onlyA = xa.filter((r) => !xb.includes(r)).slice(0, 3); const onlyB = xb.filter((r) => !xa.includes(r)).slice(0, 3);
        throw new Error(`frame ${frame}: rows ${xa.length} vs ${xb.length}\nA only ${onlyA.join('\n')}\nB only ${onlyB.join('\n')}`);
      }
      skipped += [...A.v.views.values()].filter((x) => x.keptOk).length;
    }
    // The comparison is not vacuous: once their men stood in their slots, units were skipped
    // (195 unit-frames of 1200 here: squads take ~2 s to walk their men in from the spawn snap).
    expect(skipped).toBeGreaterThan(150);
  });
});

describe('unit stamps cover every unit field the drawing reads (stage 12)', () => {
  it('drawing squads records only stamped or constant Unit fields', () => {
    const us = [unit(1, 0, 0), unit(2, 30, 10)];
    const w = world(us);
    const read = new Set<string>();
    const proxied = us.map((u) => new Proxy(u, { get(t, k, r) { if (typeof k === 'string') read.add(k); return Reflect.get(t, k, r); } }));
    (w as unknown as { aliveUnits: Unit[] }).aliveUnits = proxied;
    const v = new UnitViews(w, () => 0);
    v.art = new UnitArt(v.group, '');
    v.art.attach([soldierAsset()]);
    for (let f = 0; f < 5; f++) { us[0].moving = f < 3; us[0].speedNow = f < 3 ? 2 : 0; const cam = camera(1); v.art.setView(cam, 2.2, 150); v.sync(0.5, 1 / 60, cam, 0, false); }
    const known = new Set<string>([...STAMP_UNIT_KEYS, ...CONSTANT_UNIT_KEYS]);
    const unknown = [...read].filter((k) => !known.has(k));
    expect(unknown).toEqual([]);
  });
});

describe('unit stamps: kept blobs and camera moves (stage 12)', () => {
  function setup() {
    const us = [unit(1, 60, 0)];
    const w = world(us);
    const v = new UnitViews(w, () => 0);
    v.art = new UnitArt(v.group, '');
    v.art.attach([soldierAsset()]);
    const blobs = (v as unknown as { blobs: { count: number } }).blobs;
    const run = (cam: THREE.PerspectiveCamera, ppm = 2.2, fog = false) => { v.art!.setView(cam, ppm, 150); v.sync(0.5, 1 / 60, cam, 0, fog); };
    // Long enough for the men to walk in from the spawn snap and settle (they walk at the squad's pace).
    for (let i = 0; i < 1500; i++) run(camera(1));
    return { us, w, v, blobs, run, view: () => v.views.get(1)! };
  }

  it('a still unit keeps its blobs and is skipped; a casualty, leaving the view, fog and a level change all redraw it', () => {
    const s = setup();
    expect(s.view().keptOk).toBe(true);
    expect(s.view().blobSlots?.length).toBe(6);
    expect(s.blobs.count).toBe(6);
    // Casualty: redrawn, five blobs.
    s.us[0].hp = 50;
    s.run(camera(1));
    expect(s.view().keptOk).toBe(false);
    expect(s.blobs.count).toBe(5);
    for (let i = 0; i < 1500; i++) s.run(camera(1));
    expect(s.view().keptOk).toBe(true);
    // Fog: hidden from player 0, its blobs leave with it.
    s.run(camera(1), 2.2, true);
    expect(s.view().keptOk).toBe(false);
    expect(s.blobs.count).toBe(0);
    for (let i = 0; i < 1500; i++) s.run(camera(1));
    // Off screen: the camera looks away.
    const away = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    away.position.set(60, 120, 140); away.lookAt(60, 0, 900); away.updateMatrixWorld();
    s.run(away);
    expect(s.blobs.count).toBe(0);
    // Back in view and skippable again; then it dies (gone from the world): its kept blobs go.
    for (let i = 0; i < 1500; i++) s.run(camera(1));
    expect(s.view().keptOk).toBe(true);
    (s.w as unknown as { aliveUnits: Unit[] }).aliveUnits = [];
    s.run(camera(1));
    expect(s.blobs.count).toBe(0);
    expect(s.v.views.size).toBe(0);
  });

  it('a pan that keeps every level still skips; a zoom across a level boundary redraws', () => {
    const s = setup();
    expect(s.view().keptOk).toBe(true);
    const pan = camera(1);
    pan.position.x += 3; pan.updateMatrixWorld();
    s.run(pan);
    expect(s.view().keptOk).toBe(true);
    s.run(camera(1), 12);
    expect(s.view().keptOk).toBe(false);
  });

  it('a still squad first seen while the game is paused (dt 0, as right after a fast-forward) becomes skippable', () => {
    const us = [unit(1, 60, 0)];
    const w = world(us);
    const v = new UnitViews(w, () => 0);
    v.art = new UnitArt(v.group, '');
    v.art.attach([soldierAsset()]);
    const cam = camera(1);
    for (let i = 0; i < 30; i++) { v.art.setView(cam, 2.2, 150); v.sync(0.5, 0, cam, 0, false); }
    const vw = v.views.get(1)!;
    expect({ settled: vw.settled, drawn: vw.drawn, still: vw.still, stamp: vw.stamp ? 'set' : null, kept: v.art.allKept(1) }).toEqual({ settled: true, drawn: true, still: 3600, stamp: 'set', kept: true });
    expect(vw.keptOk).toBe(true);
  });

  it('a squad paused in mid-march (not settled) is skipped while dt is 0, and draws the same as stamps off', () => {
    const make = (on: boolean) => {
      const us = [unit(1, 60, 0)];
      const w = world(us);
      const v = new UnitViews(w, () => 0);
      v.art = new UnitArt(v.group, '');
      v.art.attach([soldierAsset()]);
      v.stampsOn = on;
      return { us, w, v };
    };
    const a = make(true);
    const b = make(false);
    const cam = camera(1);
    const frame = (s: ReturnType<typeof make>, dt: number) => { s.v.art!.setView(cam, 2.2, 150); s.v.sync(0.5, dt, cam, 0, false); };
    for (const s of [a, b]) {
      for (let i = 0; i < 200; i++) frame(s, 1 / 60);
      // March off, then pause with the men still walking into their slots.
      s.us[0].moving = true; s.us[0].speedNow = 2;
      for (let i = 0; i < 12; i++) {
        if (i % 3 === 0) { s.w.tick++; s.us[0].prev = { ...s.us[0].pos }; s.us[0].pos = { x: s.us[0].pos.x + 0.1, z: s.us[0].pos.z }; }
        frame(s, 1 / 60);
      }
    }
    for (let i = 0; i < 30; i++) { frame(a, 0); frame(b, 0); }
    expect(a.v.views.get(1)!.settled).toBe(false);
    expect(a.v.views.get(1)!.keptOk).toBe(true);
    expect(rows(a.v)).toBe(rows(b.v));
  });

  it('with the squad gate closed, squads are neither stamped nor skipped and draw the same as stamps off', () => {
    const make = (mode: 'gateOff' | 'off') => {
      const us = [unit(1, 60, 0), unit(2, 90, 10)];
      const w = world(us);
      const v = new UnitViews(w, () => 0);
      v.art = new UnitArt(v.group, '');
      v.art.attach([soldierAsset()]);
      if (mode === 'off') v.stampsOn = false;
      else (v as unknown as { gate: { active: boolean; frame(): void } }).gate = { active: false, frame() {} };
      return { us, w, v };
    };
    const a = make('gateOff');
    const b = make('off');
    const cam = camera(1);
    for (let i = 0; i < 300; i++) {
      for (const s of [a, b]) { s.v.art!.setView(cam, 2.2, 150); s.v.sync(0.5, 1 / 60, cam, 0, false); }
      if (i === 150) for (const s of [a, b]) s.us[0].hp = 50;
    }
    expect(a.v.views.get(1)!.keptOk).toBe(false);
    expect(a.v.views.get(2)!.keptOk).toBe(false);
    expect(rows(a.v)).toBe(rows(b.v));
  });
});
