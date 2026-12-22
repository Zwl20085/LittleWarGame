import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { loadUnitAssets, type LoadedAsset, type LoadedSoldier, type LoadedTank, type LoaderDeps } from '../src/render/units/assetLoader';
import { hullTop, KNEEL, RIDERS, SEAT } from '../src/render/units/deckSpots';
import { SOLDIER_SCALE, VEHICLE_SCALE } from '../src/render/unitModels';
import { UnitArt } from '../src/render/units/unitArt';
import { placeMatrix } from '../src/render/units/vatMaterial';
import { UnitViews } from '../src/render/unitViews';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { clipsJson } from './fixtures/unitAssets';

/**
 * Units stage 12, Tank Desant on the LOADED tank: the shipped tank GLBs go through the renderer's own
 * loader (loadUnitAssets: GLTFLoader, rigTankGeometry) into a TankArt, the squad rides it through
 * UnitViews, and each drawn rider, taken back into the drawn hull's model frame (the inverse of the
 * tank instance's own matrix), sits behind the turret, inside the hull outline, on the hull's top
 * surface under his footprint, not sunk into it and not floating. Also checks hullExtents.
 *
 * 5.1 renderfix (deliberate change, Lead brief): at most RIDERS = 4 drawn (was 5), seated along the deck
 * sides facing outward, the kneel clip lowered SEAT.dropM so the hip rests on the deck and the front
 * leg hangs over the side (deckSpots.ts SEAT). The instance origin is therefore SEAT.dropM (x the
 * figure's scale) under the deck, and the posed checks test a seated man, not a kneeling one.
 */

/** Model units (hull) per metre of the soldier clip: riders are drawn SOLDIER_SCALE x the hull boost, the hull VEHICLE_SCALE x it. */
const CLIP_TO_MODEL = SOLDIER_SCALE / VEHICLE_SCALE;

const DIR = 'public/assets/units/';

async function meshes(url: string, names: readonly string[]): Promise<THREE.BufferGeometry[]> {
  const buf = readFileSync(url);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new GLTFLoader().parseAsync(ab, '');
  const found = new Map<string, THREE.BufferGeometry>();
  gltf.scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) found.set(m.name, m.geometry); });
  return names.map((n) => { const g = found.get(n); if (!g) throw new Error(`${url}: no mesh ${n}`); return g; });
}

const DEPS: LoaderDeps = {
  fetch: async (u) => {
    const b = readFileSync(u);
    return { ok: true, status: 200, json: async () => JSON.parse(b.toString('utf8')), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
  },
  meshes,
  texture: async () => new THREE.Texture(),
};

function soldierStub(): LoadedSoldier {
  const geo = (): THREE.BufferGeometry => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)); return b; };
  const lv = () => ({ geometry: geo(), pos: new THREE.DataTexture(), nrm: new THREE.DataTexture() });
  return {
    asset: { kind: 'soldier', id: 'rifleman', units: ['infantry', 'motor_inf'], glb: '', vat: '', atlas: '', dirt: '', bounds: { min: [0, 0, 0], max: [1, 2, 1] }, fps: 20, frames: 100, lods: [], lodPpm: [9, 3], clips: clipsJson(), variants: { rifle: 1, leader: 4, gunner: 2 } },
    lods: [lv(), lv(), lv()], atlas: new THREE.Texture(), dirt: new THREE.Texture(),
  } as unknown as LoadedSoldier;
}

const SQUAD = { id: 'motor_inf', kind: 'infantry', memberCount: 8, maxHp: 80, setupSeconds: 0, packSeconds: 0 };

function unit(id: number, def: { id: string; kind: string; memberCount: number; maxHp: number }, extra: Record<string, unknown> = {}): Unit {
  return {
    id, def, owner: 0, hp: def.maxHp, moving: false, speedNow: 0, targetId: null, moraleState: 'normal', heading: 0.4, turret: 0.4,
    vseed: id * 7, lastFiredAt: -100, behavior: 'move', buildTargetId: null, setup: 'packed', setupTimer: 0, upg: 0, mounted: false,
    ridingTankId: null, rail: null, fixed: false, pos: { x: 50, z: 20 }, prev: { x: 50, z: 20 }, y: 0, ...extra,
  } as unknown as Unit;
}

let loaded: LoadedAsset[] | null = null;
async function assets(): Promise<LoadedAsset[]> {
  loaded ??= await loadUnitAssets({}, DIR, DEPS);
  return loaded;
}

import { FADE_S } from '../src/render/units/animClips';

interface SoldierLayer { count: number; arrays: Float32Array[] }
interface SoldierArtLike { layers: SoldierLayer[]; loaded: LoadedSoldier; clock: { uTime: { value: number }; uSinkS: { value: number }; uSinkM: { value: number } } }

/**
 * CPU copy of the VAT vertex shader (vatMaterial: vatFrame, vatSample, vatPose, the sink, the kit
 * mask, placeMatrix): instance i of level li posed at the clock's uTime, its visible vertices' world
 * AABB [lo, hi] (each a world point), or null if every vertex is masked out.
 */
function posedWorld(s: SoldierArtLike, li: number, i: number, boost: number): THREE.Vector3[] {
  const a = s.loaded.asset as unknown as { fps: number; bounds: { min: number[]; max: number[] } };
  const lv = s.loaded.lods[li] as unknown as { geometry: THREE.BufferGeometry; pos: THREE.DataTexture };
  const img = lv.pos.image as unknown as { width: number; data: Uint16Array };
  const vid = lv.geometry.getAttribute('aVid');
  const kitOf = lv.geometry.getAttribute('aVariant');
  const [P, A, B, C, , V] = s.layers[li].arrays;
  const u = s.clock.uTime.value;
  const mn = a.bounds.min;
  const step = a.bounds.max.map((x, j) => (x - mn[j]) / 65535);
  const o = i * 4;
  const frameOf = (c: Float32Array): number => {
    const n = Math.abs(c[o + 1]);
    const f = (u - c[o + 2]) * c[o + 3] * a.fps;
    return c[o + 1] > 0 ? ((f % n) + n) % n : Math.min(Math.max(f, 0), n - 1);
  };
  const sample = (c: Float32Array, col: number): number[] => {
    const n = Math.abs(c[o + 1]);
    const lf = frameOf(c);
    const f0 = Math.floor(lf);
    const f1 = c[o + 1] > 0 ? (f0 + 1) % n : Math.min(f0 + 1, n - 1);
    const k = lf - f0;
    const r0 = Math.round(c[o] + f0);
    const r1 = Math.round(c[o] + f1);
    return [0, 1, 2].map((j) => mn[j] + ((1 - k) * img.data[(r0 * img.width + col) * 4 + j] + k * img.data[(r1 * img.width + col) * 4 + j]) * step[j]);
  };
  const w = Math.min(Math.max((u - C[o]) / FADE_S, 0), 1);
  const sink = Math.min(Math.max((u - C[o + 2]) / s.clock.uSinkS.value, 0), 1) * s.clock.uSinkM.value;
  const te = new Float32Array(16);
  // The shader's 5.1 mid-zoom soldier boost (vatMaterial unitBoost: placeMatrix(iPlace, iVar.zw * unitBoost)).
  placeMatrix(P[o], P[o + 1], P[o + 2], P[o + 3], V[o + 2] * boost, V[o + 3] * boost, te);
  const M = new THREE.Matrix4().fromArray(te);
  const out: THREE.Vector3[] = [];
  for (let v = 0; v < vid.count; v++) {
    if ((Math.round(kitOf.getX(v)) & Math.round(C[o + 1])) === 0) continue;
    const col = Math.round(vid.getX(v));
    let p = sample(A, col);
    if (w < 0.999) { const pb = sample(B, col); p = p.map((x, j) => pb[j] + (x - pb[j]) * w); }
    p[1] -= sink;
    out.push(new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(M));
  }
  return out;
}

describe('Tank Desant on the loaded tank geometry (units stage 12)', () => {
  for (const type of ['light_tank', 'medium_tank', 'heavy_tank']) {
    it(`${type}: riders kneel on the drawn hull's deck, behind the turret, within 5 cm of its top`, async () => {
      const all = await assets();
      const tankAsset = all.find((a) => a.asset.kind === 'tank' && a.asset.id === type) as LoadedTank | undefined;
      expect(tankAsset, `${type} loaded`).toBeDefined();
      const tank = unit(1, { id: type, kind: 'vehicle', memberCount: 0, maxHp: 300 });
      const squad = unit(2, SQUAD, { ridingTankId: 1 });
      const us = [tank, squad];
      const byId = new Map(us.map((u) => [u.id, u]));
      const w = {
        aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
        tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
      } as unknown as World & { time: number; tick: number };
      const v = new UnitViews(w, () => 0);
      v.art = new UnitArt(v.group, '');
      const rifleman = all.find((x) => x.asset.kind === 'soldier' && x.asset.id === 'rifleman') as LoadedSoldier | undefined;
      expect(rifleman, 'rifleman loaded').toBeDefined();
      v.art.attach([rifleman ?? soldierStub(), tankAsset!]);
      const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
      cam.position.set(50, 40, 60); cam.lookAt(50, 0, 20); cam.updateMatrixWorld();
      for (let i = 0; i < 10; i++) { w.time += 1 / 60; v.art.setView(cam, 2.2, 50); v.sync(0.5, 1 / 60, cam, 0, false); }

      const art = v.art as unknown as {
        tankFor(t: string): { live: { count: number; matrices: Float32Array }[]; loaded: LoadedTank; hullExtents: [number, number] };
        soldierList: SoldierArtLike[];
        soldierScaleAt(x: number, y: number, z: number): number;
      };
      const t = art.tankFor(type);
      // The drawn tank instance (the only one) and its matrix.
      const layer = t.live.find((l) => l.count > 0);
      expect(layer, 'tank drawn').toBeDefined();
      const m = layer!.matrices.subarray(0, 16);
      const inv = new THREE.Matrix4().fromArray(m).invert();
      const g = t.loaded.lods[0];
      const pos = g.getAttribute('position').array;
      const part = g.getAttribute('aPart').array;
      const upg = g.getAttribute('aUpg').array;
      const index = g.index ? g.index.array : null;
      let turretRear = Infinity;
      let hx = 0;
      let hz = 0;
      for (let k = 0; k < part.length; k++) {
        if (part[k] === 1) turretRear = Math.min(turretRear, pos[k * 3]);
        if (part[k] === 0 && upg[k] <= 0.5) { hx = Math.max(hx, Math.abs(pos[k * 3])); hz = Math.max(hz, Math.abs(pos[k * 3 + 2])); }
      }
      expect(t.hullExtents[0]).toBeCloseTo(hx, 4);
      expect(t.hullExtents[1]).toBeCloseTo(hz, 4);

      const riders: number[][] = [];
      for (const s of art.soldierList) for (const l of s.layers) for (let i = 0; i < l.count; i++) riders.push([...l.arrays[0].slice(i * 4, i * 4 + 3)]);
      expect(riders.length).toBe(RIDERS);
      expect(RIDERS).toBe(4);
      // Seated: the origin is the clip's drop (x the figure's scale in hull model units) under his deck spot.
      const drop = SEAT.dropM * CLIP_TO_MODEL;
      for (const r of riders) {
        const p = new THREE.Vector3(r[0], r[1], r[2]).applyMatrix4(inv);
        let top = -Infinity;
        for (const [ex, ez] of KNEEL) top = Math.max(top, hullTop(pos, index, part, upg, p.x + ex, p.z + ez));
        const label = `${type} rider at model (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}), hull top ${top.toFixed(2)}`;
        expect(p.x, label).toBeLessThan(turretRear);
        expect(Math.abs(p.z), label).toBeLessThan(hz);
        expect(p.y + drop - top, label).toBeGreaterThan(-0.05);
        expect(p.y + drop - top, label).toBeLessThan(0.05);
      }
      // Spread along both sides of the deck, not a clump: two each side, every pair >= 0.6 model apart.
      const local = riders.map((r) => new THREE.Vector3(r[0], r[1], r[2]).applyMatrix4(inv));
      expect(local.filter((q) => q.z > 0.3).length).toBe(2);
      expect(local.filter((q) => q.z < -0.3).length).toBe(2);
      for (let a = 0; a < local.length; a++) for (let b = 0; b < a; b++) expect(Math.hypot(local[a].x - local[b].x, local[a].z - local[b].z)).toBeGreaterThan(0.6);

      // The POSED riders (VAT frame x instance transform x the shader's boost, as the shader draws them),
      // not just their origins: seated on the deck edge, the front leg over the side.
      const s0 = art.soldierList[0];
      let n = 0;
      for (const [li, l] of s0.layers.entries()) for (let i = 0; i < l.count; i++) {
        const P0 = s0.layers[li].arrays[0];
        const boost = art.soldierScaleAt(P0[i * 4], P0[i * 4 + 1], P0[i * 4 + 2]);
        const local = posedWorld(s0, li, i, boost).map((q) => q.applyMatrix4(inv));
        expect(local.length).toBeGreaterThan(50);
        const lo = Math.min(...local.map((q) => q.y));
        const hi = Math.max(...local.map((q) => q.y));
        // His own deck point: under his instance origin (the spot he was placed on).
        const P = s0.layers[li].arrays[0];
        const org = new THREE.Vector3(P[i * 4], P[i * 4 + 1], P[i * 4 + 2]).applyMatrix4(inv);
        let deck = -Infinity;
        for (const [ex, ez] of KNEEL) deck = Math.max(deck, hullTop(pos, index, part, upg, org.x + ex, org.z + ez));
        const label = `${type} rider ${li}/${i}: posed y ${lo.toFixed(2)}..${hi.toFixed(2)} (model), origin y ${org.y.toFixed(2)}, deck ${deck.toFixed(2)}`;
        // Drawn in proportion to the hull (riderScale x the shader boost = the hull's own boost): the
        // whole kneel clip, 1.31 m x CLIP_TO_MODEL = 2.17 model, is still a full-size man.
        expect(hi - lo, label).toBeGreaterThan(1.31 * CLIP_TO_MODEL * 0.9);
        // Seated, not kneeling: above the deck only the torso and head, (1.24 - dropM) m of the clip
        // (1.36 model), against 2.05 model for the man kneeling on the deck.
        expect(hi - deck, label).toBeGreaterThan((1.24 - SEAT.dropM) * CLIP_TO_MODEL - 0.1);
        expect(hi - deck, label).toBeLessThan((1.24 - SEAT.dropM) * CLIP_TO_MODEL + 0.1);
        // Not sunk: nothing lower than the drop (+ the clip's 0.07 m boot toe) under the deck.
        expect(lo, label).toBeGreaterThan(deck - (SEAT.dropM + 0.1) * CLIP_TO_MODEL);
        // The front leg hangs over the side: points under the deck outside the hull outline (|z| > hz),
        // and the body sits on the deck: points over the hull outline at deck height (the seat).
        expect(local.some((q) => q.y < deck - 0.3 && Math.abs(q.z) > hz), `${label}: no leg over the side`).toBe(true);
        expect(local.some((q) => Math.abs(q.y - deck) < 0.15 && Math.abs(q.z) < hz), `${label}: no seat on the deck`).toBe(true);
        n++;
      }
      expect(n).toBe(RIDERS);
    }, 30000);
  }
  it('4.x riders (no soldier art) on an art hull kneel on its deck, not at the 4.x deck height', async () => {
    // A fresh load: the shared one's tank geometry already belongs to another test's live layers.
    const all = await loadUnitAssets({}, DIR, DEPS);
    const tankAsset = all.find((a) => a.asset.kind === 'tank' && a.asset.id === 'medium_tank') as LoadedTank;
    const tank = unit(1, { id: 'medium_tank', kind: 'vehicle', memberCount: 0, maxHp: 300 });
    const squad = unit(2, SQUAD, { ridingTankId: 1 });
    const us = [tank, squad];
    const byId = new Map(us.map((u) => [u.id, u]));
    const w = {
      aliveUnits: us, units: byId, factions: [{ color: '#aa4444', alive: true }], visibleTo: [new Set()],
      tick: 0, time: 0, terrain: { groundAt: () => 0, heightAt: () => 0, buildingH: () => 0, bridges: [] }, unitAlive: (id: number) => byId.get(id) ?? null,
    } as unknown as World & { time: number; tick: number };
    const v = new UnitViews(w, () => 0);
    v.art = new UnitArt(v.group, '');
    v.art.attach([tankAsset]);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    cam.position.set(50, 40, 60); cam.lookAt(50, 0, 20); cam.updateMatrixWorld();
    for (let i = 0; i < 10; i++) { w.time += 1 / 60; v.art.setView(cam, 2.2, 50); v.sync(0.5, 1 / 60, cam, 0, false); }
    const t = (v.art as unknown as { tankFor(x: string): { live: { count: number; matrices: Float32Array }[]; deck: Float32Array } }).tankFor('medium_tank');
    const layer = t.live.find((l) => l.count > 0)!;
    const inv = new THREE.Matrix4().fromArray(layer.matrices.subarray(0, 16)).invert();
    const b = (v as unknown as { batches: Map<string, { mesh: THREE.InstancedMesh }> }).batches.get('soldierKneel');
    // 5.1 renderfix: RIDERS (4) drawn, was 5. The 4.x kneeling model is not seated (no drop).
    expect(b?.mesh.count).toBe(RIDERS);
    const deckY = Array.from({ length: RIDERS }, (_, k) => t.deck[k * 3 + 1]);
    for (let i = 0; i < RIDERS; i++) {
      const m = new THREE.Matrix4().fromArray(b!.mesh.instanceMatrix.array as Float32Array, i * 16);
      const p = new THREE.Vector3().setFromMatrixPosition(m).applyMatrix4(inv);
      expect(Math.min(...deckY.map((y) => Math.abs(p.y - y))), `4.x rider ${i} at model y ${p.y.toFixed(2)}`).toBeLessThan(0.05);
    }
  }, 30000);
});
