import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newVegUniforms, vegMaterial } from '../src/render/vegetation/vegMaterial';

describe('winter twig haze (stage 8): no grey discs', () => {
  it('the winter program fades the haze where the hull is seen edge-on and darkens it', () => {
    const tex = new THREE.Texture();
    for (const low of [false, true]) {
      const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(2), { level: low ? 1 : 0, thresholds: [11, 2.6] }, low);
      const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
      m.onBeforeCompile(sh as never, undefined as never);
      expect(sh.fragmentShader).toContain('seatFacing');
    }
  });
});

describe('stage 8d: level 1 matched to level 0, wider level-0 swap band', () => {
  it('the per-plant switch band is about 20 % and the shader uses the same constant', async () => {
    const { FADE_BAND, FADE_BAND_FAR, bandOf, fadeAt } = await import('../src/render/vegetation/lod');
    const { VEG_FADE_GLSL } = await import('../src/render/vegetation/vegMaterial');
    expect(FADE_BAND).toBeCloseTo(0.2, 5);
    expect(bandOf(0)).toBe(FADE_BAND);
    expect(bandOf(1)).toBe(FADE_BAND_FAR);
    expect(VEG_FADE_GLSL).toContain(`i < 0.5 ? ${FADE_BAND.toFixed(2)} : ${FADE_BAND_FAR.toFixed(2)}`);
    // Level 0 of an edge tree fades across 8.8..13.2 px/m (11 ± 20 %).
    expect(fadeAt('tree', 0, 8.9)).toBeGreaterThan(0);
    expect(fadeAt('tree', 0, 8.9)).toBeLessThan(0.05);
    expect(fadeAt('tree', 0, 13.1)).toBeGreaterThan(0.95);
  });

  it('the level-1 programs carry the tone match toward level 0, level 0 does not', async () => {
    const { LEVEL1_MATCH } = await import('../src/render/vegetation/vegMaterial');
    // Broadleaf level 1 brighter toward level 0; conifer level 1 bluer at about the same value.
    for (const v of LEVEL1_MATCH.broadleaf) expect(v).toBeGreaterThan(1);
    expect(LEVEL1_MATCH.conifer[2]).toBeGreaterThan(LEVEL1_MATCH.conifer[1]);
    const lum = 0.2126 * LEVEL1_MATCH.conifer[0] + 0.7152 * LEVEL1_MATCH.conifer[1] + 0.0722 * LEVEL1_MATCH.conifer[2];
    expect(Math.abs(lum - 1)).toBeLessThan(0.05);
    const tex = new THREE.Texture();
    const src = (low: boolean): string => {
      const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: low ? 1 : 0, thresholds: [11, 2.6] }, low);
      const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
      m.onBeforeCompile(sh as never, undefined as never);
      return sh.fragmentShader;
    };
    expect(src(true)).toMatch(/#define VEG_LOW[\s\S]*vegLevelMatch/);
    expect(src(true)).toContain('VEG_LOW');
  });
});

describe('stage 8d: winter keeps the narrow level-0 band (twig crowns cost)', () => {
  it('bandOf and levelSpan take the level-0 band; winter programs use 0.12 at both swaps', async () => {
    const { FADE_BAND_FAR, bandOf, levelSpan, winterBand0 } = await import('../src/render/vegetation/lod');
    expect(winterBand0(2)).toBe(FADE_BAND_FAR);
    expect(winterBand0(0)).toBeCloseTo(0.2, 5);
    expect(bandOf(0, FADE_BAND_FAR)).toBe(FADE_BAND_FAR);
    // At 9.0 px/m an edge cell draws level 0 with the wide band, not with the narrow one.
    expect(levelSpan('tree', 9.0, 9.0, 1)[0]).toBe(0);
    expect(levelSpan('tree', 9.0, 9.0, 1, undefined, FADE_BAND_FAR)[0]).toBe(1);
    const tex = new THREE.Texture();
    const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(2), { level: 0, thresholds: [11, 2.6] }, false);
    const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(sh.vertexShader).toContain(`i < 0.5 ? ${FADE_BAND_FAR.toFixed(2)} : ${FADE_BAND_FAR.toFixed(2)}`);
  });
});
