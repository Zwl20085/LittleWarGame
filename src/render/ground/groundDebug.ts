import * as THREE from 'three';
import { GROUND_FAR_MPP, LAYER as L } from './groundShaderLib';
import { FAR_BODY, FAR_BODY_V1, GROUND_NORMAL } from './groundShader';

/**
 * Ground cost attribution (perceptual's GPU split): each flag drops one term of the ground
 * program, nothing else, for timing only. Applied to the finished program text after
 * onBeforeCompile and only when a flag or a far-path override is set, so the normal program is
 * byte-identical to the one without this module. Select with `?gdbg=FLAG[,FLAG]` or
 * `terrainView.setGroundDebug([...])` (groundMaterial.setDebug); each change recompiles once.
 */
export const GROUND_DEBUG_FLAGS = [
  'ONE_LAYER', 'NO_DETAIL', 'NO_NORMAL', 'NO_SCAR', 'NO_PLAN', 'NO_OVERLAY', 'UNLIT', 'NO_SHADOW',
  // Scar bisect (perceptual item 4: where the 0.49 ms at mid goes): the coarse probe only (no taps
  // after it), no fine level / tile-slot lookup, no scar shading after the tap.
  'SCAR_PROBE_ONLY', 'SCAR_NO_FINE', 'NO_SCAR_SHADE',
  // Escape: the far path's earlier colour (before the per-field match became the default).
  'FAR_MATCH_OFF',
  // A/B (timing): the far grass mask as before the base-share fix (mottle off on any rock pair).
  'FAR_PREV_MASK',
] as const;
export type GroundDebugFlag = (typeof GROUND_DEBUG_FLAGS)[number];

export interface GroundDebug {
  readonly flags: readonly GroundDebugFlag[];
  /** Far-path threshold (metres per pixel) in place of GROUND_FAR_MPP; null = the shipped one. */
  readonly farMpp: number | null;
}

export const NO_GROUND_DEBUG: GroundDebug = { flags: [], farMpp: null };

/** One edit: every occurrence of `find` becomes `repl`; `need` = it must occur (else the flag is stale). */
interface Edit { readonly find: string | RegExp; readonly repl: string; readonly need: boolean }

const FAR_BASE_MASK_TEXT = `  int fmLo = fmPair - (fmPair / 16) * 16, fmHi = fmPair / 16;
  float fmEdge = 0.04 + mpp * 0.12;
  float fmK = fmLo == fmHi ? 1.0 : smoothstep(-fmEdge, fmEdge, (planL.a - 0.5) * 2.0 + (nA - 0.5) * 0.3);
  float fmBase = fmLo == PLAN_BASE ? fmK : fmHi == PLAN_BASE ? 1.0 - fmK : 0.0;
  float farGrass = clamp(farMeadow + farCrop, 0.0, 1.0) * fmBase;`;
const FAR_ROCK_MASK = `  if ((fmPair - (fmPair / 16) * 16) == ${L.rock} || (fmPair / 16) == ${L.rock}) farMeadow = 0.0;
  float farGrass = clamp(farMeadow + farCrop, 0.0, 1.0);`;

const OVERLAY_TAPS = /vec4 ov = texture2D\(uOverlay, ouv\) \* 0\.32[\s\S]*?\) \* 0\.17;/g;

/** Lights with the shadow lookups compiled out (the `receiveShadow` uniform branch made constant). */
const LIGHTS_NO_SHADOW = THREE.ShaderChunk.lights_fragment_begin.split('( directLight.visible && receiveShadow )').join('( directLight.visible && false )');

const EDITS: Record<GroundDebugFlag, readonly Edit[]> = {
  // Only the strongest layer is sampled (the second keeps its mean colour, as when it is weak).
  ONE_LAYER: [{ find: 'if (w2 > 0.15 * w1) sampleLayer(i2', repl: 'if (false) sampleLayer(i2', need: true }],
  // The albedo array taps: fine detail and the large rotated sample (sampleLayer).
  NO_DETAIL: [
    { find: 'vec3 a = textureGrad(uGAlb, uv, gx * b, gy * b).rgb;', repl: 'vec3 a = mean;', need: true },
    { find: 'vec3 a2 = textureGrad(uGAlb, vec3(qr * sc, float(i)), gx * 0.137, gy * 0.137).rgb;', repl: 'vec3 a2 = mean;', need: true },
  ],
  // The normal array tap (flat, mid height) and the detail tilt of the shading normal.
  NO_NORMAL: [
    { find: 'vec3 nh = textureGrad(uGNor, uv, gx * b, gy * b).rgb;', repl: 'vec3 nh = vec3(0.5);', need: true },
    { find: GROUND_NORMAL, repl: '', need: true },
  ],
  // scarNear (probe + up to six taps) and the far path's one coarse tap.
  NO_SCAR: [{ find: 'if (uScarOn > 0.5) {\n  if (farG)', repl: 'if (false) {\n  if (farG)', need: true }],
  // The static plan reads (ground body; winter's snow pass too): the stand-in texel, base ground, no field.
  NO_PLAN: [
    { find: 'vec4 planL = textureLod(uPlan, wp * uPlanXf.xy, 0.0);', repl: 'vec4 planL = vec4(1.0, 0.0, 1.0, 1.0);', need: true },
    { find: 'vec4 planN = texelFetch(uPlan, clamp(ivec2(wp / uPlanXf.z), ivec2(0), textureSize(uPlan, 0) - 1), 0);', repl: 'vec4 planN = planL;', need: true },
    { find: 'texelFetch(uPlan, clamp(ivec2(p / uPlanXf.z), ivec2(0), textureSize(uPlan, 0) - 1), 0)', repl: 'vec4(1.0, 0.0, 1.0, 1.0)', need: false },
  ],
  // The five territory-wash taps (terrainMaterial FRAG_OVERLAY): no wash.
  NO_OVERLAY: [{ find: OVERLAY_TAPS, repl: 'vec4 ov = vec4(0.0);', need: true }],
  // No lighting (and so no shadow lookups either): the albedo is the output.
  UNLIT: [
    { find: '#include <lights_fragment_begin>', repl: '', need: true },
    { find: '#include <lights_fragment_maps>', repl: '', need: true },
    { find: '#include <lights_fragment_end>', repl: '', need: true },
    { find: '#include <opaque_fragment>', repl: 'outgoingLight = diffuseColor.rgb;\n\t#include <opaque_fragment>', need: true },
  ],
  // Lit as normal, without the shadow-map lookups (as receiveShadow = false, but compiled out).
  NO_SHADOW: [{ find: '#include <lights_fragment_begin>', repl: LIGHTS_NO_SHADOW, need: false }],
  // Scar bisect.
  SCAR_PROBE_ONLY: [{ find: '  if (probe.g + probe.b + probe.a < 0.002 && abs(probe.r - SCAR_FLAT) < 0.004) return s;', repl: '  return vec4(probe.r, probe.gba);', need: true }],
  SCAR_NO_FINE: [{ find: '  if (fk > 0.0) {\n    vec2 tile = floor(wp / uScarFXf.y);', repl: '  if (false) {\n    vec2 tile = floor(wp / uScarFXf.y);', need: true }],
  NO_SCAR_SHADE: [{ find: 'if (uScarOn > 0.5) {\n  // Floor: no scar shading', repl: 'if (false) {\n  // Floor: no scar shading', need: true }],
  // Escape: the far path's earlier colour (FAR_BODY_V1) instead of the per-field match (default).
  FAR_MATCH_OFF: [{ find: FAR_BODY, repl: FAR_BODY_V1, need: true }],
  // (need false: FAR_MATCH_OFF, applied first in the all-flags case, swaps the body out.)
  FAR_PREV_MASK: [{ find: FAR_BASE_MASK_TEXT, repl: FAR_ROCK_MASK, need: false }],
};

/** Parse `?gdbg=NO_SCAR,UNLIT` (unknown names are reported, not applied). */
export function groundDebugFromSearch(search: string): { flags: GroundDebugFlag[]; unknown: string[] } {
  const raw = new URLSearchParams(search).get('gdbg') ?? '';
  const flags: GroundDebugFlag[] = [];
  const unknown: string[] = [];
  for (const s of raw.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) {
    const name = s.replace(/^GROUND_DBG_/, '');
    if ((GROUND_DEBUG_FLAGS as readonly string[]).includes(name)) flags.push(name as GroundDebugFlag);
    else unknown.push(s);
  }
  return { flags, unknown };
}

/** A stable cache-key suffix ('' for no debug). */
export function groundDebugKey(d: GroundDebug): string {
  const f = GROUND_DEBUG_FLAGS.filter((x) => d.flags.includes(x));
  return f.length === 0 && d.farMpp === null ? '' : `-gdbg:${f.join('+')}${d.farMpp === null ? '' : `@${d.farMpp}`}`;
}

/** Apply the flags to a fragment program (as onBeforeCompile left it). Throws if a needed target is gone. */
export function applyGroundDebug(fs: string, d: GroundDebug): string {
  if (d.flags.length === 0 && d.farMpp === null) return fs;
  let out = fs;
  // UNLIT before NO_SHADOW: with UNLIT there are no lights left to strip.
  for (const flag of GROUND_DEBUG_FLAGS.filter((x) => d.flags.includes(x)).sort((a, b) => (a === 'UNLIT' ? -1 : b === 'UNLIT' ? 1 : 0))) {
    for (const e of EDITS[flag]) {
      const hit = typeof e.find === 'string' ? out.includes(e.find) : new RegExp(e.find.source).test(out);
      if (!hit) {
        if (e.need) throw new Error(`ground debug ${flag}: target not found (${String(e.find).slice(0, 60)})`);
        continue;
      }
      out = typeof e.find === 'string' ? out.split(e.find).join(e.repl) : out.replace(e.find, e.repl);
    }
  }
  if (d.farMpp !== null) {
    const from = `bool farG = mpp >= ${GROUND_FAR_MPP.toFixed(2)};`;
    if (!out.includes(from)) throw new Error('ground debug farMpp: far-path test not found');
    const v = Number.isInteger(d.farMpp) ? d.farMpp.toFixed(1) : String(d.farMpp);
    out = out.split(from).join(`bool farG = mpp >= ${v};`);
  }
  const defs = [...d.flags.map((f) => `#define GROUND_DBG_${f}`), ...(d.farMpp === null ? [] : [`#define GROUND_DBG_FAR_MPP ${d.farMpp}`])].join('\n');
  return out.replace('#include <common>', `${defs}\n#include <common>`);
}
