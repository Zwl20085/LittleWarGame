import { describe, expect, it } from 'vitest';
import { allLoaded, collectMaterials, ShaderWarm, WARM_CHECK_EVERY, WARM_TIMEOUT_MS, warmFromSearch } from '../src/render/perceptual/shaderWarm';

describe('warmFromSearch', () => {
  it('is on by default and off with ?warm=off', () => {
    expect(warmFromSearch('')).toBe(true);
    expect(warmFromSearch('?quick&seed=7')).toBe(true);
    expect(warmFromSearch('?warm=off')).toBe(false);
    expect(warmFromSearch('?quick&warm=off&x=1')).toBe(false);
    expect(warmFromSearch('?warm=on')).toBe(true);
  });
});

describe('collectMaterials', () => {
  const mesh = (material: unknown, children: unknown[] = []): unknown => ({ isMesh: true, material, children });
  const group = (children: unknown[]): unknown => ({ children });
  it('collects each material once, through arrays and hidden subtrees', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const c = { id: 'c' };
    const root = group([mesh(a), group([mesh([b, a]), mesh(c, [mesh(b)])])]);
    const found = collectMaterials([root as never]);
    expect(found.size).toBe(3);
    expect([...found].map((m) => (m as { id: string }).id).sort()).toEqual(['a', 'b', 'c']);
  });
  it('ignores objects without a material and null roots', () => {
    expect(collectMaterials([group([group([])]) as never, null]).size).toBe(0);
  });
});

describe('allLoaded', () => {
  it('waits for every present loader to load or fail', () => {
    expect(allLoaded([])).toBe(true);
    expect(allLoaded([null, undefined])).toBe(true);
    expect(allLoaded([{ loaded: true }, { failed: true }])).toBe(true);
    expect(allLoaded([{ loaded: true }, { loaded: false }])).toBe(false);
    expect(allLoaded([{}])).toBe(false);
  });
});

describe('allLoaded with string failures', () => {
  it('treats a truthy failed (an error message) as settled', () => {
    expect(allLoaded([{ loaded: false, failed: 'HTTP 404' }])).toBe(true);
    expect(allLoaded([{ loaded: false, failed: '' }])).toBe(false);
  });
});

describe('ShaderWarm.due', () => {
  it('checks every WARM_CHECK_EVERY-th call and builds the loader list only then', () => {
    const w = new ShaderWarm(true);
    let built = 0;
    const loaders = (): { loaded: boolean }[] => { built++; return [{ loaded: true }]; };
    const results = Array.from({ length: WARM_CHECK_EVERY * 2 }, (_, i) => w.due(i, loaders));
    expect(built).toBe(2);
    expect(results.filter(Boolean).length).toBe(2);
  });
  it('runs after the timeout even if a loader never settles', () => {
    const w = new ShaderWarm(true);
    const never = (): { loaded: boolean }[] => [{ loaded: false }];
    let fired = -1;
    for (let k = 0; k < 10000 && fired < 0; k++) if (w.due(k * 16, never)) fired = k * 16;
    expect(fired).toBeGreaterThanOrEqual(WARM_TIMEOUT_MS);
    expect(fired).toBeLessThan(WARM_TIMEOUT_MS + WARM_CHECK_EVERY * 16 + 1);
  });
  it('never fires when disabled', () => {
    const w = new ShaderWarm(false);
    expect(Array.from({ length: 100 }, (_, i) => w.due(i * 1000, () => [])).some(Boolean)).toBe(false);
  });
});

describe('warm registry', () => {
  it('collects registered representative objects lazily, one call per warm, replacing by name', async () => {
    const { registerWarm, unregisterWarm, warmObjects, warmRegistryNames } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    let calls = 0;
    registerWarm('test-a', () => { calls++; return [new THREE.Mesh()]; });
    registerWarm('test-b', () => [new THREE.Mesh(), new THREE.Mesh()]);
    registerWarm('test-a', () => { calls++; return [new THREE.Mesh(), new THREE.Mesh(), new THREE.Mesh()]; });
    expect(calls).toBe(0);
    expect(warmRegistryNames()).toEqual(expect.arrayContaining(['test-a', 'test-b']));
    const objs = warmObjects();
    expect(calls).toBe(1);
    expect(objs.length).toBe(5);
    unregisterWarm('test-a');
    unregisterWarm('test-b');
    expect(warmRegistryNames()).not.toContain('test-a');
  });
  it('skips a factory that throws instead of failing the warm', async () => {
    const { registerWarm, unregisterWarm, warmObjects } = await import('../src/render/perceptual/shaderWarm');
    registerWarm('test-bad', () => { throw new Error('asset not loaded'); });
    expect(warmObjects()).toEqual([]);
    unregisterWarm('test-bad');
  });
});

describe('withShown (second compile pass with the fire-light pool shown)', () => {
  it('shows the objects only inside fn and restores their visibility', async () => {
    const { withShown } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    const a = new THREE.Group(); a.visible = false;
    const b = new THREE.Group(); b.visible = true;
    const seen = withShown([a, b], () => [a.visible, b.visible]);
    expect(seen).toEqual([true, true]);
    expect(a.visible).toBe(false);
    expect(b.visible).toBe(true);
  });
  it('restores visibility when fn throws', async () => {
    const { withShown } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    const a = new THREE.Group(); a.visible = false;
    expect(() => withShown([a], () => { throw new Error('x'); })).toThrow('x');
    expect(a.visible).toBe(false);
  });
});

describe('withCastersShown (warm shadow pass reaches hidden casters)', () => {
  it('shows hidden casters and their hidden ancestors, unculls casters, restores everything', async () => {
    const { withCastersShown } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    const scene = new THREE.Scene();
    const lod = new THREE.Group(); lod.visible = false; scene.add(lod);
    const caster = new THREE.Mesh(); caster.castShadow = true; caster.visible = false; lod.add(caster);
    const plain = new THREE.Mesh(); plain.visible = false; scene.add(plain);
    const seen = withCastersShown(scene, () => [lod.visible, caster.visible, caster.frustumCulled, plain.visible]);
    expect(seen).toEqual([true, true, false, false]);
    expect([lod.visible, caster.visible, caster.frustumCulled, plain.visible]).toEqual([false, false, true, false]);
  });
});

describe('withAllDrawable (warm draws every object once: every program x vertex layout x pass)', () => {
  it('shows hidden objects and ancestors, unculls everything, gives empty instanced meshes one instance, restores all', async () => {
    const { withAllDrawable } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    const scene = new THREE.Scene();
    const lod = new THREE.Group(); lod.visible = false; scene.add(lod);
    const plain = new THREE.Mesh(); plain.visible = false; lod.add(plain);
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 8); inst.count = 0; scene.add(inst);
    const light = new THREE.PointLight(); light.visible = false; scene.add(light);
    const seen = withAllDrawable(scene, () => [lod.visible, plain.visible, plain.frustumCulled, inst.count, inst.frustumCulled, light.visible]);
    expect(seen).toEqual([true, true, false, 1, false, false]);
    expect([lod.visible, plain.visible, plain.frustumCulled, inst.count, inst.frustumCulled, light.visible]).toEqual([false, false, true, 0, true, false]);
  });
  it('restores when fn throws', async () => {
    const { withAllDrawable } = await import('../src/render/perceptual/shaderWarm');
    const THREE = await import('three');
    const scene = new THREE.Scene();
    const m = new THREE.Mesh(); m.visible = false; scene.add(m);
    expect(() => withAllDrawable(scene, () => { throw new Error('x'); })).toThrow('x');
    expect(m.visible).toBe(false);
  });
});

describe('variant passes (owners cycle their program variants while the warm draws)', () => {
  it('calls each registered pass with a draw function; a throwing pass is skipped', async () => {
    const { registerWarmVariants, unregisterWarm, runWarmVariants } = await import('../src/render/perceptual/shaderWarm');
    let drawn = 0;
    const states: string[] = [];
    registerWarmVariants('test-ground', (draw) => { for (const v of ['far', 'lite', 'full']) { states.push(v); draw(); } });
    registerWarmVariants('test-bad', () => { throw new Error('not ready'); });
    const n = runWarmVariants(() => { drawn++; });
    expect(states).toEqual(['far', 'lite', 'full']);
    expect(drawn).toBe(3);
    expect(n).toBe(1);
    unregisterWarm('test-ground'); unregisterWarm('test-bad');
    expect(runWarmVariants(() => { drawn++; })).toBe(0);
  });
});

describe('crossing variant passes (e.g. shadows off x winter snow tiers)', () => {
  it('a cross pass runs every other pass inside its own state, besides its plain draw', async () => {
    const { registerWarmVariants, unregisterWarm, runWarmVariants } = await import('../src/render/perceptual/shaderWarm');
    const log: string[] = [];
    let state = 'on';
    registerWarmVariants('t-shadows-off', (draw) => { state = 'off'; draw(); state = 'on'; }, { cross: true });
    registerWarmVariants('t-snow', (draw) => { for (const v of ['far', 'full']) { log.push(`${v}/${state}`); draw(); } });
    const draws: string[] = [];
    runWarmVariants(() => { draws.push(state); });
    unregisterWarm('t-shadows-off'); unregisterWarm('t-snow');
    // snow alone (shadows on), shadows off alone, and snow inside shadows off.
    expect(log).toEqual(expect.arrayContaining(['far/on', 'full/on', 'far/off', 'full/off']));
    expect(draws.filter((s) => s === 'off').length).toBe(3);
  });
});

describe('governor gate with the warm disabled', () => {
  it('a disabled warm is complete at once, so the gate never blocks a step', async () => {
    const { ShaderWarm } = await import('../src/render/perceptual/shaderWarm');
    const { QualityGovernor } = await import('../src/render/quality');
    const warm = new ShaderWarm(false);
    expect(warm.complete).toBe(true);
    const q = new QualityGovernor(); q.setMode('auto');
    let stepped: number | null = null;
    for (let i = 0; i < 2500 && stepped === null; i++) stepped = q.update(0.04, () => warm.complete);
    expect(stepped).toBe(1);
  });
});
