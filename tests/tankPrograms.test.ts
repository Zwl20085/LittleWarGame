import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { TankAsset } from '../src/render/units/manifest';
import { LIFT_GLSL, LIFT_UNIFORM, NOISE_GLSL, PAINT_GLSL, PAINT_VARYING, PAINT_VERTEX, newTankClock, tankMaterials } from '../src/render/units/tankMaterial';
import { newVatClock, vatMaterials } from '../src/render/units/vatMaterial';
import { parseAsset, parseIndex } from '../src/render/units/manifest';
import { tankMaterials as bakedTankMaterials } from './fixtures/tankMaterialBaked';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * Units stage 12: vehicle and gun materials share their programs. The per-asset rig numbers are
 * uniforms, so the patched GLSL of two assets with the same rig features is string-equal and the
 * program cache key carries only what changes the code (upgrade parts, gun trails, wreck, depth).
 */

type Rig = TankAsset['rig'];

function asset(id: string, rig: Partial<Rig>): TankAsset {
  const base: Rig = {
    turretPivot: [0.1, 0], gunPivot: [0.5, 1.6], link: 0.15, trackDir: 1, bobY: 0.9, recoil: 0.3,
    trail: null, upgrades: false, muzzle: null,
  };
  return { id, rig: { ...base, ...rig } } as unknown as TankAsset;
}

const ASSETS = [
  asset('medium_tank', { upgrades: true }),
  asset('light_tank', { turretPivot: [0.3, 0], gunPivot: [0.9, 1.2], bobY: 0.7, link: 0.12, trackDir: -1, upgrades: true }),
  asset('heavy_tank', { turretPivot: [-0.2, 0], recoil: 0.45, upgrades: true }),
  asset('supply_truck', { bobY: 0.6 }),
  asset('staff_post', { bobY: 0.2 }),
  asset('mg', { trail: [0.1, 0.2, 0.4] }),
  asset('at_gun', { trail: [-0.4, 0.3, 0.6] }),
  asset('mortar', { trail: [0.0, 0.25, 0.5] }),
  asset('howitzer', { trail: [-0.9, 0.35, 0.7], recoil: 0.6 }),
];

const maps = { albedo: new THREE.Texture(), normal: new THREE.Texture(), orm: new THREE.Texture() };

interface Compiled { key: string; vertex: string; fragment: string; uniforms: Record<string, { value: unknown }> }

function compile(m: THREE.Material, lib: 'standard' | 'depth'): Compiled {
  const src = THREE.ShaderLib[lib];
  const shader = { vertexShader: src.vertexShader, fragmentShader: src.fragmentShader, uniforms: THREE.UniformsUtils.clone(src.uniforms) } as unknown as THREE.WebGLProgramParametersWithUniforms;
  m.onBeforeCompile(shader, undefined as unknown as THREE.WebGLRenderer);
  return { key: m.customProgramCacheKey(), vertex: shader.vertexShader, fragment: shader.fragmentShader, uniforms: shader.uniforms as Compiled['uniforms'] };
}

function all(wreck: boolean): { color: Compiled; depth: Compiled }[] {
  return ASSETS.map((a) => {
    const m = tankMaterials(a, maps, new THREE.Texture(), wreck, newTankClock(4));
    return { color: compile(m.color, 'standard'), depth: compile(m.depth, 'depth') };
  });
}

describe('vehicle programs shared across assets (units stage 12)', () => {
  it('nine assets: one live program per rig feature set (upgrades: tanks; none: truck, staff post; trails: guns), one wreck program', () => {
    const live = all(false);
    const wreck = all(true);
    expect(new Set(live.map((c) => c.color.key)).size).toBe(3);
    expect(new Set(live.map((c) => c.depth.key)).size).toBe(3);
    expect(new Set(wreck.map((c) => c.color.key)).size).toBe(1);
    expect(new Set(wreck.map((c) => c.depth.key)).size).toBe(1);
  });

  it('equal keys mean equal shader text; the rig numbers differ only in the uniforms', () => {
    for (const wreck of [false, true]) {
      const cs = all(wreck);
      for (const kind of ['color', 'depth'] as const) {
        const byKey = new Map<string, Compiled>();
        for (const c of cs) {
          const first = byKey.get(c[kind].key);
          if (!first) { byKey.set(c[kind].key, c[kind]); continue; }
          expect(c[kind].vertex).toBe(first.vertex);
          expect(c[kind].fragment).toBe(first.fragment);
        }
      }
    }
    const [medium, light] = all(false);
    expect(medium.color.key).toBe(light.color.key);
    expect((medium.color.uniforms.uRigA.value as THREE.Vector4).toArray()).toEqual([0.1, 0.5, 1.6, 0.3]);
    expect((light.color.uniforms.uRigA.value as THREE.Vector4).toArray()).toEqual([0.3, 0.9, 1.2, 0.3]);
    expect((light.depth.uniforms.uRigB.value as THREE.Vector4).x).toBeCloseTo(0.7);
    // Track scroll (trackDir / link) is a uniform too.
    expect((light.color.uniforms.uRigB.value as THREE.Vector4).y).toBeCloseTo(-1 / 0.12);
  });

  it('soldier VAT levels and proxies share one program per fps; bounds and shrink are uniforms', () => {
    const tex = new THREE.Texture();
    const clock = newVatClock(3, 0.4);
    const src = (min: number, fps: number) => ({ pos: tex, nrm: tex, min: [min, 0, -1] as [number, number, number], max: [1, 2, 1] as [number, number, number], fps });
    const mats = [
      vatMaterials('rifleman-0', src(-1, 24), tex, tex, clock),
      vatMaterials('rifleman-1', src(-0.9, 24), tex, tex, clock),
      vatMaterials('rifleman-proxy', src(-0.9, 24), tex, tex, clock, 0.05),
      vatMaterials('other-0', src(-1.2, 30), tex, tex, clock),
    ];
    const color = mats.map((m) => compile(m.color, 'standard'));
    const depth = mats.map((m) => compile(m.depth, 'depth'));
    expect(new Set(color.map((c) => c.key)).size).toBe(2);
    expect(new Set(depth.map((c) => c.key)).size).toBe(2);
    for (const cs of [color, depth]) {
      for (const i of [1, 2]) {
        expect(cs[i].key).toBe(cs[0].key);
        expect(cs[i].vertex).toBe(cs[0].vertex);
        expect(cs[i].fragment).toBe(cs[0].fragment);
      }
      expect(cs[3].vertex).not.toBe(cs[0].vertex);
    }
    expect(depth[2].uniforms.uShrink.value).toBe(0.05);
  });

  it('per real asset: the new code with its uniform values written in is the old baked code, character for character', () => {
    const dir = 'public/assets/units';
    const tanks = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'manifest.json')
      .map((f) => parseAsset(JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))))
      .filter((a): a is TankAsset => a.kind !== 'soldier');
    // Every vehicle and gun the manifest lists (ten: the troop truck too).
    const listed = parseIndex(JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'))).assets.filter((id) => id !== 'rifleman');
    expect(tanks.map((a) => a.id).sort()).toEqual([...listed].sort());
    const f4 = (x: number) => x.toFixed(4);
    for (const a of tanks) {
      const r = a.rig;
      const [hx, hz, spread] = r.trail ?? [0, 0, 0];
      // The uniforms, as the old code printed them (toFixed(4); the track scroll toFixed(5)).
      const bake = (src: string) => src
        .replace('uniform vec4 uRigA;\nuniform vec4 uRigB;\nuniform float uRigSpread;\n', '')
        .replaceAll('uRigA.yz', `vec2(${f4(r.gunPivot[0])}, ${f4(r.gunPivot[1])})`)
        .replaceAll('uRigA.x', f4(r.turretPivot[0])).replaceAll('uRigA.w', f4(r.recoil))
        .replaceAll('uRigB.x', f4(r.bobY)).replaceAll('uRigB.y', (r.trackDir / r.link).toFixed(5))
        .replaceAll('uRigB.z', f4(hx)).replaceAll('uRigB.w', f4(hz)).replaceAll('uRigSpread', f4(spread));
      for (const wreck of [false, true]) {
        const now = tankMaterials(a, maps, new THREE.Texture(), wreck, newTankClock(4));
        const was = bakedTankMaterials(a, maps, new THREE.Texture(), wreck, newTankClock(4));
        for (const [n, w, lib] of [[now.color, was.color, 'standard'], [now.depth, was.depth, 'depth']] as const) {
          const cn = compile(n, lib);
          const cw = compile(w, lib);
          // 6.3: live vehicles also add the two-tone paint (PAINT_GLSL and what it reads).
          const unpaint = (src: string) => (wreck ? src : src.replace(NOISE_GLSL, '').replace(PAINT_GLSL, '').replace(PAINT_VERTEX, '').replace(`${PAINT_VARYING}\n${LIFT_UNIFORM}`, LIFT_UNIFORM).replace(PAINT_VARYING, ''));
          expect(unpaint(bake(cn.vertex)), `${a.id} ${wreck ? 'wreck' : 'live'} ${lib} vertex`).toBe(cw.vertex);
          // 5.1: live vehicles add the mid-zoom lift (tankMaterial.ts LIFT_GLSL); otherwise unchanged.
          const unlift = (src: string) => (wreck ? src : src.replace(LIFT_GLSL, '#include <emissivemap_fragment>').replace(`\n${LIFT_UNIFORM}`, '\n'));
          expect(unlift(unpaint(cn.fragment)), `${a.id} ${wreck ? 'wreck' : 'live'} ${lib} fragment`).toBe(cw.fragment);
          if (!wreck) {
            // Per-material uniforms: this asset's own values, in this material's own uniform objects.
            expect((cn.uniforms.uRigA.value as THREE.Vector4).toArray()).toEqual([r.turretPivot[0], r.gunPivot[0], r.gunPivot[1], r.recoil]);
          }
        }
      }
    }
  });

  it('two assets sharing a program keep their own uniform objects', () => {
    const [medium, light] = ASSETS;
    const m = tankMaterials(medium, maps, new THREE.Texture(), false, newTankClock(4));
    const l = tankMaterials(light, maps, new THREE.Texture(), false, newTankClock(4));
    expect(m.color).not.toBe(l.color);
    const cm = compile(m.color, 'standard');
    const cl = compile(l.color, 'standard');
    expect(cm.key).toBe(cl.key);
    expect(cm.uniforms.uRigA).not.toBe(cl.uniforms.uRigA);
    expect((cm.uniforms.uRigA.value as THREE.Vector4).x).not.toBe((cl.uniforms.uRigA.value as THREE.Vector4).x);
  });
});
