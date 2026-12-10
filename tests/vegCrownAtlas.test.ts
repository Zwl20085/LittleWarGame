import { describe, expect, it } from 'vitest';
import { IMPOSTOR } from '../src/render/vegetation/impostor';
import { CROWN_PROJ_GLSL, crownFrame, crownUv } from '../src/render/vegetation/crownAtlas';

// Stage 10: the level-1 crown takes level 0's look from the impostor atlas, projected from the frame
// the impostor bake rendered for the eye's azimuth (impostor.ts camera: azimuth a, elevation e, y up).
describe('crown atlas projection (stage 10)', () => {
  const F = IMPOSTOR.frames;
  it('picks the frame of the eye azimuth in the tree frame (as the billboards do)', () => {
    expect(crownFrame(1, 0, F)).toBe(0);
    expect(crownFrame(0, 1, F)).toBe(F / 4);
    expect(crownFrame(-1, 0, F)).toBe(F / 2);
    expect(crownFrame(0, -1, F)).toBe((3 * F) / 4);
    expect(crownFrame(Math.cos(0.3), Math.sin(0.3), F)).toBe(0);
  });

  it('maps the frame centre to the middle and the frame edges to 0 / 1', () => {
    const size = 10, centreY = 6;
    const [u, v] = crownUv([0, centreY, 0], 0, F, size, centreY, IMPOSTOR.elevation);
    expect(u).toBeCloseTo(0.5, 6);
    expect(v).toBeCloseTo(0.5, 6);
    // Frame 0 looks from +x: +z is to the bake camera's left, so it lands at u < 0.5.
    const [ul] = crownUv([0, centreY, 5], 0, F, size, centreY, IMPOSTOR.elevation);
    expect(ul).toBeCloseTo(0, 6);
    // Straight up along the frame's up axis by half the frame: v = 1.
    const e = IMPOSTOR.elevation;
    const up: [number, number, number] = [-Math.sin(e) * 5, centreY + Math.cos(e) * 5, 0];
    expect(crownUv(up, 0, F, size, centreY, e)[1]).toBeCloseTo(1, 6);
  });

  it('the shader carries the same projection', () => {
    expect(CROWN_PROJ_GLSL).toContain('vec2 crownUv(');
    expect(CROWN_PROJ_GLSL).toContain('float crownFrame(');
  });
});

describe('crown atlas runtime switch (stage 10 A/B in one page)', () => {
  it('shared uniforms carry an on switch, default on, read by the fragment gate', async () => {
    const THREE = await import('three');
    const { newCrownShared, newCrownSpecies } = await import('../src/render/vegetation/crownAtlas');
    const { newVegUniforms, vegMaterial } = await import('../src/render/vegetation/vegMaterial');
    const shared = newCrownShared();
    expect(shared.uCrownOn.value).toBe(1);
    const tex = new THREE.Texture();
    const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0), { level: 1, thresholds: [11, 2.6] }, true, { shared, species: newCrownSpecies(0) });
    const sh = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(sh.fragmentShader).toContain('uniform float uCrownOn;');
    expect(sh.fragmentShader).toContain('bool crownOn = vPart > 1.5 && uCrownOn > 0.5;');
    expect(sh.uniforms.uCrownOn).toBe(shared.uCrownOn);
    // Per-species tone gain in leaf (birch, hold 1 tone table).
    const { CROWN_GAIN } = await import('../src/render/vegetation/crownAtlas');
    expect(CROWN_GAIN.birch).toBe(1.09);
    expect(newCrownSpecies(2, 1.09).uCrownGain.value).toBe(1.09);
    expect(newCrownSpecies(0).uCrownGain.value).toBe(1);
    expect(sh.fragmentShader).toContain('if (!vegWinter()) vegC *= uCrownGain;');
    // Lead (summer pairs): tone and shadow side from level 0's baked normals; ragged broadleaf outline.
    expect(shared.uImpNormal.value).toBe(null);
    expect(sh.uniforms.uImpNormal).toBe(shared.uImpNormal);
    expect(sh.fragmentShader).toMatch(/if \(crownOn\) \{ vec3 cn = texture2D\(uImpNormal, vCrownUv\)/);
    expect(sh.vertexShader).toContain('transformed = cc + (transformed - cc) * CROWN_INFLATE;');
    expect(sh.fragmentShader).toContain('if (vPart < 3.0) { if (crownT.a < CROWN_LEAF_CUT) discard; vegTexel.a = 1.0; }');
    // Winter program (seat edit appends after the same anchor): no #define swallows its declarations.
    const w = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(2), { level: 1, thresholds: [11, 2.6] }, true, { shared, species: newCrownSpecies(0) });
    const ws = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    w.onBeforeCompile(ws as never, undefined as never);
    for (const line of ws.fragmentShader.split(/\r?\n/)) if (line.startsWith('#define')) expect(line).not.toMatch(/;/);
    // ...nor a // comment (02:05 build: the seat varyings landed behind the crown comment; winter level 1 vanished).
    for (const line of [...ws.fragmentShader.split(/\r?\n/), ...ws.vertexShader.split(/\r?\n/)]) if (/^\s*\/\//.test(line)) expect(line).not.toMatch(/varying|uniform/);
    expect(ws.fragmentShader).toMatch(/^\s*varying float vVegSnow;/m);
    expect(ws.fragmentShader).toContain('const float CROWN_LEAF_CUT = 0.500;');
    // Lead (winter pairs, 2nd read): smooth pale haze by alpha-to-coverage + opaque baked branch lines.
    expect(ws.fragmentShader).toContain('vegTexel.a = crownT.a * CROWN_HAZE * smoothstep(0.15, 0.6, abs(dot(normalize(vNormal), normalize(vViewPosition))));');
    expect(ws.fragmentShader).toContain('const float CROWN_HAZE = 0.650;');
    expect(ws.fragmentShader).toContain('crownT.rgb = mix(crownT.rgb, VEG_SNOW * 0.8, uCrownTwigLight);');
    // Opaque atlas texels are dropped in winter (the mesh draws the limbs); birch keeps its own pale twigs.
    expect(ws.fragmentShader).toContain('} else discard; // opaque atlas texels');
    const { CROWN_TWIG_LIGHT } = await import('../src/render/vegetation/crownAtlas');
    expect(CROWN_TWIG_LIGHT.birch).toBe(-0.15);
    expect(newCrownSpecies(0).uCrownTwigLight.value).toBe(0.4);
    expect(ws.fragmentShader).not.toContain('vegHashF(floor(vCrownUv');
    expect(sh.fragmentShader).not.toContain('CROWN_TWIG_CUT');
    expect(sh.vertexShader).toContain('!(uSeason > 1.5 && uSeason < 2.5)');
  });
});
