import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import { UnitWarmUp } from '../src/render/units/warmUp';

const ATTRS = [{ name: 'aA', size: 4 }];

function layer(parent: THREE.Object3D, depth: boolean, shadow = true): InstanceLayer {
  return new InstanceLayer(parent, new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), depth ? new THREE.MeshDepthMaterial() : null, ATTRS, 8, shadow);
}

describe('unit warm-up (stage 8)', () => {
  it('warm mesh: the layer geometry and materials, one zero-scale instance, casting when it has a depth material', () => {
    const g = new THREE.Group();
    const l = layer(g, true, false);
    const m = l.warmMesh();
    expect(m.geometry).toBe(l.geometry);
    expect(m.material).toBe(l.mesh.material);
    expect(m.customDepthMaterial).toBe(l.mesh.customDepthMaterial);
    expect(m.count).toBe(1);
    expect(m.castShadow).toBe(true);
    expect(m.frustumCulled).toBe(false);
    const e = new THREE.Matrix4();
    m.getMatrixAt(0, e);
    for (let i = 0; i < 15; i++) expect(e.elements[i]).toBe(0);
    expect(layer(g, false).warmMesh().castShadow).toBe(false);
    // The layer itself is untouched.
    expect(l.count).toBe(0);
    expect(l.mesh.castShadow).toBe(false);
  });

  it('probes the render target, compiles every stand-in asynchronously into it (both fire-light variants), then draws them once and removes them', async () => {
    const parent = new THREE.Group();
    const layers = [layer(parent, true), layer(parent, false), layer(parent, true)];
    const pool = new THREE.Group();
    pool.visible = false;
    const rt = new THREE.WebGLRenderTarget(4, 4);
    let bound: THREE.WebGLRenderTarget | null = null;
    const compiled: { group: THREE.Object3D; target: THREE.WebGLRenderTarget | null; pool: boolean }[] = [];
    let release: () => void = () => undefined;
    const ready = new Promise<void>((res) => { release = res; });
    const renderer = {
      shadowMap: { type: THREE.PCFSoftShadowMap },
      getRenderTarget: () => bound,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { bound = t; },
      compileAsync: (g: THREE.Object3D) => { compiled.push({ group: g, target: bound, pool: pool.visible }); return ready; },
    } as unknown as THREE.WebGLRenderer;
    const host = { renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), firePool: pool };
    const w = new UnitWarmUp(parent, layers);
    expect(w.standIns).toEqual({ draw: 3, depth: 2 });
    const before = parent.children.length;
    // Probe: added, nothing compiled until it has been drawn (records the scene's target).
    expect(w.step(host)).toBeNull();
    expect(parent.children.length).toBe(before + 1);
    expect(compiled.length).toBe(0);
    const probe = parent.children[before] as THREE.Mesh;
    bound = rt;
    probe.onBeforeRender(renderer, host.scene, host.camera, probe.geometry, probe.material as THREE.Material, null as unknown as THREE.Group);
    bound = null;
    // Compile, a batch per frame: into the recorded target, pool as it is, then flipped; target
    // and pool restored after each batch, stand-ins back in their groups.
    expect(w.step(host)).toBeNull();
    expect(parent.children.length).toBe(before);
    for (let i = 0; i < 2; i++) expect(w.step(host)).toBeNull();
    expect(compiled.map((c) => c.target)).toEqual([rt, rt]);
    expect(compiled.map((c) => c.pool)).toEqual([false, true]);
    expect(bound).toBeNull();
    expect(pool.visible).toBe(false);
    expect(w.standIns).toEqual({ draw: 3, depth: 2 });
    // Depth materials carry the colour map and the shadow side, as the shadow pass sets them.
    expect((layers[0].warmMesh().customDepthMaterial as THREE.Material).side).toBe(THREE.BackSide);
    // Waiting for the programs: nothing drawn.
    expect(w.step(host)).toBeNull();
    expect(parent.children.length).toBe(before);
    release();
    await new Promise((res) => setTimeout(res, 0));
    // Draw frame: the stand-ins are in the scene for one frame.
    const after = w.step(host);
    expect(after).not.toBeNull();
    expect(parent.children.length).toBe(before + 1);
    after!();
    // Then removed for good.
    expect(w.step(host)).toBeNull();
    expect(parent.children.length).toBe(before);
    expect(w.done).toBe(true);
    expect(w.step(host)).toBeNull();
  });
});
