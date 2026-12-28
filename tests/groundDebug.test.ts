import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { groundMaterial, lambertTintAt, makePlanUniforms } from '../src/render/ground/groundMaterial';
import { makeGroundTextureUniforms } from '../src/render/ground/groundTextures';
import { GROUND_DEBUG_FLAGS, groundDebugFromSearch, type GroundDebugFlag } from '../src/render/ground/groundDebug';
import { FAR_BODY, GROUND_NORMAL, LAMBERT_GLOSS } from '../src/render/ground/groundShader';
import type { SnowVariant } from '../src/render/ground/groundSnowShader';

/**
 * Ground cost attribution flags (groundDebug.ts). With no flag the program must be the shipped one
 * byte for byte; each flag must apply in every program (summer; winter far / lite / full) and
 * remove only its term. Hashes re-pinned 2026-12-09 for the per-field far colour (FAR_BODY) and the
 * 0.45 far threshold (earlier pins: 086807b7..., 690394d8..., 13edcc81..., 0b2477fe...), and again
 * 2026-12-09 for the far grass base-share mask (before: 82e3e106..., d51f0474...,
 * ccd73fbf..., ca51dc41...; Lambert 91605c0d..., e868e7ee..., 7864254d..., 6308b104...).
 * Re-pinned for the capitals' avenues and ring roads (6.0: FRAG_TOWN paves a road of a capital 12 m wide; before: c741e5a5...,
 * 23b57c19..., b8bb79e1..., 615ea53b...; Lambert 7be75fc3..., 3178191b..., c3936ed4..., be775248...).
 * Re-pinned for the four ring roads (6.0: FRAG_TOWN keeps the suburbs between them green; before: 3864dd43..., bca01d7d...,
 * 9e68e26e..., cc67d2e4...; Lambert 4ad2066d..., d7074602..., 7486404f..., 0ce8d9d5...).
 * Re-pinned for the livelier map colours (after 6.0: meadow mottle factors, FRAG_TOWN lawns and worn lanes; before: cac3c70e...,
 * 35dec531..., 0fef8e95..., 159026ef...; Lambert 86c6a167..., dbba7bdc..., 702c52ec..., 978b5caf...).
 * Re-pinned for the mountain sides (crags over both paths, vnoiseD in the shared library; before: 176bd40c..., 6a4ddcee..., 95b7f079...,
 * 66dbad9c...; Lambert 73cdbec3..., 67add944..., 8b656ff9..., 8dc0c081...).
 * Re-pinned for the finer ground (grass blades, flowers in summer, calmer roads, farm lanes, garden plots and crossings;
 * before: 6fab7835..., f831b85b..., fecddde0..., f94f8673...; Lambert 3ae1e21f...).
 */

const PROGRAMS: readonly { name: string; winter: boolean; variant: SnowVariant; hash: string }[] = [
  { name: 'summer', winter: false, variant: 'full', hash: '6505b55248e5f4a1c268f86954298aa32772955624a0c358af7b48e1340ed12f' },
  { name: 'winter-far', winter: true, variant: 'far', hash: '21e88dff0ad1b70853988dedefa4e587611f9a1c3ea10dc5cb6f230bc1be0166' },
  { name: 'winter-lite', winter: true, variant: 'lite', hash: '42fd4dcb2bc752f7107c9f66e4f96ddb1c9410a9493696928e7b2a0b0d37b07a' },
  { name: 'winter-full', winter: true, variant: 'full', hash: 'f7d001bd6351a6afc54dccdbc726f26ce37876d7a71c77d296127ce7b4783ef8' },
];

function make(winter: boolean, variant: SnowVariant) {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const scar = new Proxy({}, { get: () => ({ value: null }), ownKeys: () => [], getOwnPropertyDescriptor: () => undefined });
  const m = groundMaterial({ overlay: tex, width: 100, depth: 100, road: null, overlayRes: new THREE.Vector2(1, 1), textures: makeGroundTextureUniforms(), scar: scar as never, plan: makePlanUniforms(), winter });
  m.setSnowVariant(variant);
  return m;
}

function program(m: ReturnType<typeof make>): { vs: string; fs: string; key: string } {
  const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
  m.material.onBeforeCompile(sh as never, null as never);
  return { vs: sh.vertexShader, fs: sh.fragmentShader, key: m.material.customProgramCacheKey() };
}

const hashOf = (p: { vs: string; fs: string; key: string }): string => createHash('sha256').update(`${p.vs}\n----\n${p.fs}\n----\n${p.key}`).digest('hex');

/** Lines the flag may remove (each removed line must contain one of these). */
const NORMAL_LINES = new Set(GROUND_NORMAL.split('\n').map((l) => l.trim()).filter(Boolean));
const FAR_BODY_LINES = new Set(FAR_BODY.split('\n'));
const REMOVES: Record<GroundDebugFlag, (line: string) => boolean> = {
  ONE_LAYER: (l) => l.includes('sampleLayer(i2'),
  NO_DETAIL: (l) => l.includes('textureGrad(uGAlb'),
  NO_NORMAL: (l) => l.includes('textureGrad(uGNor') || NORMAL_LINES.has(l.trim()),
  NO_SCAR: (l) => l.trim() === 'if (uScarOn > 0.5) {',
  NO_PLAN: (l) => l.includes('uPlan'),
  NO_OVERLAY: (l) => l.includes('uOverlay'),
  UNLIT: (l) => l.includes('lights_fragment'),
  NO_SHADOW: (l) => l.includes('lights_fragment_begin'),
  SCAR_PROBE_ONLY: (l) => l.includes('probe.g + probe.b + probe.a < 0.002'),
  SCAR_NO_FINE: (l) => l.trim() === 'if (fk > 0.0) {',
  NO_SCAR_SHADE: (l) => l.trim() === 'if (uScarOn > 0.5) {',
  // The escape swaps the far body back: every removed line is one of the matched body's own.
  FAR_MATCH_OFF: (l) => FAR_BODY_LINES.has(l),
  FAR_PREV_MASK: (l) => FAR_BODY_LINES.has(l),
};
/** Texture reads that must be gone with the flag. */
const GONE: Record<GroundDebugFlag, readonly string[]> = {
  ONE_LAYER: ['if (w2 > 0.15 * w1) sampleLayer(i2'],
  NO_DETAIL: ['textureGrad(uGAlb'],
  NO_NORMAL: ['textureGrad(uGNor', GROUND_NORMAL],
  NO_SCAR: ['if (uScarOn > 0.5) {\n  if (farG)'],
  NO_PLAN: ['textureLod(uPlan', 'texelFetch(uPlan'],
  NO_OVERLAY: ['texture2D(uOverlay'],
  UNLIT: ['#include <lights_fragment_begin>', '#include <lights_fragment_end>'],
  NO_SHADOW: ['#include <lights_fragment_begin>', 'receiveShadow )'],
  SCAR_PROBE_ONLY: ['probe.g + probe.b + probe.a < 0.002'],
  SCAR_NO_FINE: ['  if (fk > 0.0) {\n    vec2 tile'],
  NO_SCAR_SHADE: ['if (uScarOn > 0.5) {\n  // Floor: no scar shading'],
  FAR_MATCH_OFF: ['float farMeadow = 1.0;'],
  FAR_PREV_MASK: ['* fmBase;'],
};

/** Lines of `a` not matched in `b` (multiset difference). */
function removedLines(a: string, b: string): string[] {
  const left = new Map<string, number>();
  for (const l of b.split('\n')) left.set(l, (left.get(l) ?? 0) + 1);
  const out: string[] = [];
  for (const l of a.split('\n')) {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else out.push(l);
  }
  return out;
}

const balanced = (s: string): boolean => {
  let p = 0, c = 0;
  for (const ch of s.replace(/\/\/.*$/gm, '')) {
    if (ch === '(') p++; else if (ch === ')') p--; else if (ch === '{') c++; else if (ch === '}') c--;
    if (p < 0 || c < 0) return false;
  }
  return p === 0 && c === 0;
};

describe('ground debug flags', () => {
  it('no flag: every program is the shipped one, byte for byte (also after flags are set and cleared)', () => {
    for (const P of PROGRAMS) {
      const m = make(P.winter, P.variant);
      expect(hashOf(program(m)), P.name).toBe(P.hash);
      m.setDebug(['UNLIT', 'NO_SCAR']);
      m.setFarMpp(0.3);
      expect(hashOf(program(m))).not.toBe(P.hash);
      m.setDebug([]);
      m.setFarMpp(null);
      expect(hashOf(program(m)), `${P.name} cleared`).toBe(P.hash);
    }
  }, 60000);

  it('each flag applies in every program, removes only its own lines and keeps the source balanced', () => {
    for (const P of PROGRAMS) {
      const base = program(make(P.winter, P.variant));
      for (const flag of GROUND_DEBUG_FLAGS) {
        const m = make(P.winter, P.variant);
        m.setDebug([flag]);
        const p = program(m);
        const at = `${P.name} ${flag}`;
        expect(p.vs, at).toBe(base.vs);
        expect(p.key, at).not.toBe(base.key);
        expect(p.fs, at).toContain(`#define GROUND_DBG_${flag}`);
        for (const g of GONE[flag]) expect(p.fs.includes(g), `${at}: ${g.slice(0, 40)} still there`).toBe(false);
        const removed = removedLines(base.fs, p.fs).filter((l) => l.trim() !== '');
        expect(removed.length, at).toBeGreaterThan(0);
        for (const l of removed) expect(REMOVES[flag](l), `${at} removed an unrelated line: ${l.trim()}`).toBe(true);
        expect(balanced(p.fs), at).toBe(true);
      }
      // All flags at once still apply (UNLIT first, NO_SHADOW then has nothing to strip).
      const all = make(P.winter, P.variant);
      all.setDebug([...GROUND_DEBUG_FLAGS]);
      expect(balanced(program(all).fs), `${P.name} all`).toBe(true);
    }
  }, 60000);

  it('far-path override: replaces only the threshold; rejects nonsense', () => {
    const m = make(false, 'full');
    const base = program(m);
    expect(base.fs).toContain('bool farG = mpp >= 0.45;');
    m.setFarMpp(0.3);
    const p = program(m);
    expect(p.fs).toContain('bool farG = mpp >= 0.3;');
    expect(removedLines(base.fs, p.fs)).toEqual(['bool farG = mpp >= 0.45;']);
    m.setFarMpp(2);
    expect(program(m).fs).toContain('bool farG = mpp >= 2.0;');
    expect(() => m.setFarMpp(-1)).toThrow();
    expect(() => m.setFarMpp(Number.NaN)).toThrow();
  });

  it('?gdbg= parses names with or without the GROUND_DBG_ prefix and reports unknown ones', () => {
    expect(groundDebugFromSearch('?gdbg=no_scar,GROUND_DBG_UNLIT,bogus')).toEqual({ flags: ['NO_SCAR', 'UNLIT'], unknown: ['BOGUS'] });
    expect(groundDebugFromSearch('?x=1')).toEqual({ flags: [], unknown: [] });
  });

  it('scar bisect flags cut where they say: after the probe, the fine lookup, the shading after the tap', () => {
    const m = make(false, 'full');
    m.setDebug(['SCAR_PROBE_ONLY']);
    expect(program(m).fs).toContain('  return vec4(probe.r, probe.gba);');
    m.setDebug(['SCAR_NO_FINE']);
    expect(program(m).fs).toContain('  if (false) {\n    vec2 tile = floor(wp / uScarFXf.y);');
    m.setDebug(['NO_SCAR_SHADE']);
    const fs = program(m).fs;
    expect(fs).toContain('if (false) {\n  // Floor: no scar shading');
    // The scar taps in the prologue are untouched by NO_SCAR_SHADE.
    expect(fs).toContain('if (uScarOn > 0.5) {\n  if (farG)');
    expect(balanced(fs)).toBe(true);
  });

  it('Lambert (the default lighting): the same ground program on the Lambert path, own cache key; PBR program untouched', () => {
    for (const P of PROGRAMS) {
      const m = make(P.winter, P.variant);
      const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader };
      m.lambert.onBeforeCompile(sh as never, null as never);
      const key = m.lambert.customProgramCacheKey();
      expect(key).toBe(`${m.material.customProgramCacheKey()}-lambert-gloss`);
      // The glossy spots keep a highlight: our direct-light function replaces Lambert's, after its definition.
      const fs = sh.fragmentShader;
      expect(fs).toContain(`#include <lights_lambert_pars_fragment>\n${LAMBERT_GLOSS}`);
      expect(fs.indexOf('#define RE_Direct RE_Direct_GroundGloss')).toBeGreaterThan(fs.indexOf('#include <lights_lambert_pars_fragment>'));
      expect(fs.indexOf('#define RE_Direct RE_Direct_GroundGloss')).toBeLessThan(fs.indexOf('#include <lights_fragment_begin>'));
      expect(sh.fragmentShader).toContain('diffuseColor.rgb *= uLambertTint;\n#include <lights_lambert_fragment>');
      // Parity tint at noon by default (lambertTintAt; the renderer then follows the day phase).
      expect((sh.uniforms as Record<string, { value: number }>).uLambertTint.value).toBe(lambertTintAt(P.winter ? 'winter' : 'summer', 0.5));
      // The default Lambert program text, pinned (2026-12-09): a change must be deliberate.
      const lh = createHash('sha256').update(`${sh.vertexShader}\n----\n${sh.fragmentShader}\n----\n${key}`).digest('hex');
      lambertHashes[P.name] = lh;
      if (LAMBERT_HASHES[P.name]) expect(lh, `${P.name} lambert`).toBe(LAMBERT_HASHES[P.name]);
      m.setLambertTint(0.95);
      expect((sh.uniforms as Record<string, { value: number }>).uLambertTint.value).toBe(0.95);
      expect(() => m.setLambertTint(0)).toThrow();
      expect(sh.fragmentShader).toContain('#include <shadowmap_pars_fragment>');
      expect(sh.fragmentShader).toContain(GROUND_NORMAL);
      expect(sh.fragmentShader).toContain('bool farG = mpp >= 0.45;');
      expect(balanced(sh.fragmentShader)).toBe(true);
      // The PBR program is still the shipped one.
      expect(hashOf(program(m)), P.name).toBe(P.hash);
    }
    // eslint-disable-next-line no-console
    console.info(`LAMBERT_HASHES ${JSON.stringify(lambertHashes)}`);
    expect(Object.keys(LAMBERT_HASHES).sort()).toEqual(PROGRAMS.map((p) => p.name).sort());
  });
});

const lambertHashes: Record<string, string> = {};
/** sha256 of the default (Lambert) ground programs: vertex, fragment and cache key. */
const LAMBERT_HASHES: Record<string, string> = {
  summer: '706a3c7f7055072e2b7f12f2b7a3ab3a29f01eca7525bf6a923d892aaaef30ab',
  'winter-far': '2c63996f365df26492b64f5d6216d5c8588c90787aaf44634815005c8c448f59',
  'winter-lite': '213b4207e69c7057206c00da2b476aa79292907cd5981357fb40ee525e5bc77b',
  'winter-full': 'e4ce8f7ecf6e8ddda546d6dbcc7ae8f8770b661edd7e09dfa0f298030e06e558',
};
