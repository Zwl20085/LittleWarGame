import type * as THREE from 'three';

/**
 * The painted surface of the models that are built in code (aircraft, ships): plate seams, weathering and paint patterns worked out from
 * the place on the model, so no texture is loaded and nothing is drawn twice. Every fine line fades out before it gets thinner than a
 * pixel. Adds to whatever the material already does.
 */
export type SurfaceKind = 'aircraft' | 'ship' | 'fitting';

const COMMON = `
varying vec3 vSurfP;
varying vec3 vSurfN;
float sfHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float sfNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sfHash(i), sfHash(i + vec2(1.0, 0.0)), f.x), mix(sfHash(i + vec2(0.0, 1.0)), sfHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// A seam every 1.0 of v, w wide (same unit): 1 on it, 0 off it, gone where a pixel is wider than the gap can show.
float sfLine(float v, float w) {
  float px = fwidth(v);
  float d = abs(fract(v + 0.5) - 0.5);
  return (1.0 - smoothstep(w, w + px * 1.5, d)) * (1.0 - smoothstep(0.12, 0.35, px));
}
`;

const BODY: Record<SurfaceKind, string> = {
  // Paint in two tones from above, a pale belly, panel seams, oil and exhaust drawn out along the airflow.
  aircraft: `
  float lum = dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1));
  float sat = max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b) - min(min(diffuseColor.r, diffuseColor.g), diffuseColor.b);
  float paintK = smoothstep(0.03, 0.06, lum) * (1.0 - smoothstep(0.12, 0.22, sat));
  float up = smoothstep(-0.35, 0.1, vSurfN.y);
  float blot = smoothstep(0.44, 0.54, sfNoise(p.xz * 0.42 + 7.0) * 0.7 + sfNoise(p.xz * 1.1) * 0.3);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * mix(vec3(1.75, 1.6, 1.25), vec3(0.95, 1.05, 1.0), blot), paintK * up);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.40, 0.42), paintK * (1.0 - up) * 0.75);
  float flat_ = step(0.55, abs(vSurfN.y));
  float seams = max(sfLine(p.x / 0.85, 0.008), mix(sfLine(p.y / 0.5 + 0.25, 0.012), sfLine(p.z / 0.95 + 0.3, 0.007), flat_));
  diffuseColor.rgb *= 1.0 - 0.2 * seams * paintK;
  float streak = sfNoise(vec2(p.x * 0.35, p.z * 5.0 + p.y * 3.0));
  diffuseColor.rgb *= 0.86 + 0.24 * streak;
  roughnessFactor = clamp(roughnessFactor + (streak - 0.5) * 0.3, 0.3, 1.0);`,
  // Strakes and butts of the plating, rust run down from the deck, a dirty waterline; planks where the deck is wood.
  ship: `
  float top = step(0.7, vSurfN.y);
  float wood = top * step(diffuseColor.b * 1.45, diffuseColor.r) * step(0.12, diffuseColor.r);
  float strake = floor(p.y / 1.15);
  float seams = max(sfLine(p.y / 1.15, 0.03), sfLine(p.x / 5.2 + 0.5 * mod(strake, 2.0), 0.008)) * (1.0 - top);
  float plank = floor(p.z / 0.42);
  float tone = sfHash(vec2(plank, floor(p.x / 6.0 + sfHash(vec2(plank, 3.0)))));
  float grain = max(sfLine(p.z / 0.42, 0.07), 0.0);
  float fine = 1.0 - smoothstep(0.25, 0.8, fwidth(p.z / 0.42));
  diffuseColor.rgb *= mix(1.0, (0.84 + 0.3 * tone * fine + 0.15 * (1.0 - fine)) * (1.0 - 0.4 * grain), wood);
  diffuseColor.rgb *= 1.0 - 0.26 * seams;
  float side = 1.0 - top;
  float run = smoothstep(0.62, 0.9, sfNoise(vec2(p.x * 1.6, p.y * 0.16 + p.z))) * side;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.075, 0.035), run * 0.42);
  float wet = side * (1.0 - smoothstep(0.4, 2.2, p.y));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.06, 0.05), wet * (0.25 + 0.35 * sfNoise(p.xy * vec2(0.9, 2.0))));
  float broad = sfNoise(p.xz * 0.35 + p.y * 0.2);
  diffuseColor.rgb *= 0.86 + 0.26 * broad;`,
  // What stands on a deck or on the shore (turrets, coast guns, the pier): no height above the water to go by, so only worn paint.
  fitting: `
  float broad = sfNoise(p.xz * 0.8 + p.y * 0.4);
  float streak = sfNoise(vec2(p.x * 2.2 + p.z * 1.7, p.y * 0.35));
  diffuseColor.rgb *= 0.84 + 0.2 * broad + 0.12 * streak;`,
};

/** Give `m` the surface; its own shader patch (if any) runs first. */
export function hardwareSurface<T extends THREE.MeshStandardMaterial>(m: T, kind: SurfaceKind): T {
  const before = m.onBeforeCompile;
  const key = m.customProgramCacheKey();
  m.onBeforeCompile = (shader, renderer) => {
    before.call(m, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSurfP;\nvarying vec3 vSurfN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurfP = position;\nvSurfN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${COMMON}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n{\n  vec3 p = vSurfP;${BODY[kind]}\n}`);
  };
  m.customProgramCacheKey = () => `${key}-surface-${kind}`;
  return m;
}
