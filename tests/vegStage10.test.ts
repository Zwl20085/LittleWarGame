import { beforeAll, describe, expect, it } from 'vitest';
import { VEG_FADE_GLSL, newVegUniforms } from '../src/render/vegetation/vegMaterial';

describe('stage 10: forced mesh level for the swap measures', () => {
  it('uniform defaults to off; the fade picks the forced level for mesh levels only', () => {
    expect(newVegUniforms(0).uVegForce.value).toBe(-1);
    expect(VEG_FADE_GLSL).toContain('uniform float uVegForce;');
    expect(VEG_FADE_GLSL).toMatch(/uVegForce > -0\.5 && level < 1\.5/);
  });

  describe('VegetationArt.debugForceLevel', () => {
    let Art: typeof import('../src/render/vegetation/vegetationArt').VegetationArt;
    beforeAll(async () => {
      (globalThis as { location?: { search: string } }).location ??= { search: '' };
      Art = (await import('../src/render/vegetation/vegetationArt')).VegetationArt;
    });
    it('sets and clears the force', () => {
      const v = new Art({ width: 100, depth: 100, maxHeight: 10, groundAt: () => 0, heightAt: () => 0, trees: [], towns: [] }, () => 0, { showOld: () => undefined });
      v.debugForceLevel(1);
      expect(v.uniforms.uVegForce.value).toBe(1);
      v.debugForceLevel(null);
      expect(v.uniforms.uVegForce.value).toBe(-1);
    });
  });
});

describe('stage 10: forced level reaches the CPU level span', () => {
  it('widens a mesh span to hold the forced level; off or far-only spans are unchanged', async () => {
    const { forceSpan } = await import('../src/render/vegetation/lod');
    expect(forceSpan([0, 0], -1)).toEqual([0, 0]);
    expect(forceSpan([0, 0], 1)).toEqual([0, 1]);
    expect(forceSpan([1, 2], 0)).toEqual([0, 2]);
    expect(forceSpan([0, 1], 1)).toEqual([0, 1]);
    expect(forceSpan([2, 2], 0)).toEqual([2, 2]);
  });
});

describe('stage 10: per-species level-1 shrub gain (hold 2 tone table)', () => {
  it('hedgerow-measured gain x1.08 for both hedges, in leaf only, one program for every gain', async () => {
    const THREE = await import('three');
    const { SHRUB_GAIN, vegMaterial } = await import('../src/render/vegetation/vegMaterial');
    expect(SHRUB_GAIN).toEqual({ hedge_a: 1.08, hedge_b: 1.08 });
    const tex = new THREE.Texture();
    const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: 1, thresholds: [5, 2] }, true, undefined, 1.25);
    const sh = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(sh.uniforms.uVegGain.value).toBe(1.25);
    expect(sh.fragmentShader).toContain('* (vegWinter() ? 1.0 : uVegGain), vegTexel.a);');
    expect(sh.fragmentShader).toMatch(/^uniform float uVegGain;$/m);
    const plain = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: 1, thresholds: [5, 2] }, true);
    expect(m.customProgramCacheKey()).toBe(`${plain.customProgramCacheKey()}-gain10`);
    expect(vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: 1, thresholds: [5, 2] }, true, undefined, 0.92).customProgramCacheKey()).toBe(m.customProgramCacheKey());
  });
});

describe('stage 10: captures pin the wind clock (perceptual: crowns differed across loads)', () => {
  it('two instances with different warm-up frames agree once pinned; pinned frames hold; null resumes without a jump', async () => {
    (globalThis as { location?: { search: string } }).location ??= { search: '' };
    const THREE = await import('three');
    const { VegetationArt } = await import('../src/render/vegetation/vegetationArt');
    const make = (): InstanceType<typeof VegetationArt> => new VegetationArt({ width: 100, depth: 100, maxHeight: 10, groundAt: () => 0, heightAt: () => 0, trees: [], towns: [] } as never, () => 0, { showOld: () => undefined });
    const cam = new THREE.PerspectiveCamera(40, 1, 1, 1000);
    cam.position.set(50, 60, 90);
    cam.lookAt(50, 0, 50);
    cam.updateMatrixWorld(true);
    const a = make(), b = make();
    for (let i = 0; i < 37; i++) a.frame([], cam, 10, 80, 1 / 60);
    for (let i = 0; i < 5; i++) b.frame([], cam, 10, 80, 0.2);
    expect(a.uniforms.uTime.value).not.toBe(b.uniforms.uTime.value);
    a.setWindTime(0);
    b.setWindTime(0);
    for (let i = 0; i < 3; i++) { a.frame([], cam, 10, 80, 1 / 60); b.frame([], cam, 10, 80, 0.05); }
    expect(a.uniforms.uTime.value).toBe(0);
    expect(b.uniforms.uTime.value).toBe(0);
    // Real-time play again: accumulation resumes from the pinned value, no jump.
    a.setWindTime(12.5);
    a.setWindTime(null);
    expect(a.uniforms.uTime.value).toBe(12.5);
    a.frame([], cam, 10, 80, 0.25);
    expect(a.uniforms.uTime.value).toBeCloseTo(12.75, 10);
  });
});

describe('stage 10: VegetationArt.ready (capture harnesses await it)', () => {
  it('stays pending until load() has finished, then resolves (also on the 4.x fallback)', async () => {
    (globalThis as { location?: { search: string } }).location ??= { search: '' };
    const { VegetationArt } = await import('../src/render/vegetation/vegetationArt');
    const v = new VegetationArt({ width: 100, depth: 100, maxHeight: 10, groundAt: () => 0, heightAt: () => 0, trees: [], towns: [] } as never, () => 0, { showOld: () => undefined });
    let done = false;
    void v.ready.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    expect(v.loaded).toBe(false);
    // No asset server in the test: every fetch fails, the art keeps the 4.x vegetation and is final.
    await v.load({} as never, () => undefined);
    await v.ready;
    expect(done).toBe(true);
    expect(v.loaded).toBe(true);
  });
});
