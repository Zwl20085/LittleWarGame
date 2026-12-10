import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LEVEL1_MATCH, VEG_COLOR_GLSL, newVegUniforms, vegMaterial } from '../src/render/vegetation/vegMaterial';

describe('stage 9: derived level 1, tone per crown kind', () => {
  it('pine pads (part 3.4) skip the spruce/fir blue-green tint and have their own level-1 match', () => {
    expect(VEG_COLOR_GLSL).toMatch(/part > 3\.3 \? vec3\(1\.0\) : vec3\(0\.55, 0\.74, 0\.78\)/);
    expect(LEVEL1_MATCH.pine.length).toBe(3);
    const tex = new THREE.Texture();
    const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: 1, thresholds: [11, 2.6] }, true);
    const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(sh.fragmentShader).toContain(`part > 3.3 ? vec3(${LEVEL1_MATCH.pine.map((v) => v.toFixed(2)).join(', ')})`);
  });

  it('the derived broadleaf level 1 (fuller crown) is lifted more than stage 8d', () => {
    for (const v of LEVEL1_MATCH.broadleaf) expect(v).toBeGreaterThan(1.28);
  });
});
