import { ICE_GLSL, ICE_GLSL_PARS, ICE_SNOW_RGB } from './iceLook';
import { WATER_SCREEN_PARS } from './waterScreen';

/**
 * The 5.0 river surface shader. One transparent sheet, no extra pass: colour and transparency
 * from the water depth over the drawn bed (premultiplied: the bed shows through the shallows),
 * ripples from a tileable slope texture advected along the river's flow (two cross-faded phases
 * per scale), sky reflection with Fresnel (the scene's hemisphere light: it follows the light
 * preset and the hour), a GGX sun glint shadowed by the sun's shadow map, darker reflections of
 * the banks near the shore, foam along the waterline, over fords and in trails behind bridge
 * piers. `uIce` turns it into winter ice. Built-in light, shadow and fog uniforms come from
 * three.js (`lights: true`, `fog: true`).
 *
 * Vertex data (waterMesh.ts): aFlow = downstream direction x speed (m/s); aInfo = (depth over the
 * drawn bed (m), ford 0/1, distance to the bank (m), pier foam 0..1).
 */

export const WATER_VERT = /* glsl */ `
attribute vec2 aFlow;
attribute vec4 aInfo;
varying vec3 vW;
varying vec2 vFlow;
varying vec4 vInfo;
varying vec3 vViewPos;
#include <common>
#include <fog_pars_vertex>
#include <shadowmap_pars_vertex>
void main() {
  vFlow = aFlow;
  vInfo = aInfo;
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vW = worldPosition.xyz;
  vec4 mvPosition = viewMatrix * worldPosition;
  vViewPos = mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);
  #include <shadowmap_vertex>
  #include <fog_vertex>
}`;

export const WATER_FRAG = /* glsl */ `
uniform float uTime;
uniform sampler2D uRipple;
uniform float uMap;
uniform float uIce;
uniform float uDetail;
uniform float uReflect;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFordCol;
uniform vec3 uFoam;
uniform vec3 uBank;
uniform vec3 uAbsorb;
// Debris of destroyed bridges in the river: (x, z, radius, 1) each; foam rings and trails.
uniform vec4 uDebris[8];
uniform int uDebrisN;
varying vec3 vW;
varying vec2 vFlow;
varying vec4 vInfo;
#include <common>
#include <packing>
#include <fog_pars_fragment>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
${WATER_SCREEN_PARS}
${ICE_GLSL_PARS}

// Metres per texture repeat of the two ripple scales.
const float BIG = 11.0;
const float SMALL = 3.1;
// Seconds per flow phase (the ripples travel speed x CYCLE before the phase fades out).
const float CYCLE = 1.7;

vec2 slopeAt(vec2 uv) { return texture2D(uRipple, uv).rg * 2.0 - 1.0; }

void main() {
  float depth = vInfo.x;
  float ford = vInfo.y;
  float shoreD = vInfo.z;
  float pier = vInfo.w;
  vec2 p = vW.xz;
  float mpp = length(fwidth(p));
  float detail = (1.0 - smoothstep(0.9, 4.0, mpp)) * uDetail;
  float edge = smoothstep(0.0, 0.1, depth);
  if (uMap > 0.5) {
    float hatch = smoothstep(0.35, 0.0, abs(fract((vW.x - vW.z) / 5.0) - 0.5) - 0.25);
    vec3 deepMap = mix(vec3(0.05, 0.22, 0.55), vec3(0.02, 0.10, 0.35), hatch);
    vec3 fordMap = vec3(0.45, 0.72, 0.85) * (0.85 + 0.15 * step(0.5, fract(vW.x / 3.0) + fract(vW.z / 3.0) - 0.5));
    float a = 0.92 * smoothstep(0.0, 0.2, depth);
    gl_FragColor = vec4(mix(deepMap, fordMap, clamp(ford, 0.0, 1.0)), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb *= a;
    return;
  }
  // Flow-map ripples: two copies advected over a bounded phase and cross-faded, so the pattern
  // never shears where the flow turns. A slow noise offsets the phase (no global pulsing).
  float speed = length(vFlow);
  vec2 fdir = speed > 1e-4 ? vFlow / speed : vec2(1.0, 0.0);
  float jitter = texture2D(uRipple, p * 0.013).a;
  float t = uTime / CYCLE + jitter;
  float ph0 = fract(t);
  float ph1 = fract(t + 0.5);
  float w0 = 1.0 - abs(1.0 - 2.0 * ph0);
  vec2 o0 = vFlow * ph0 * CYCLE;
  vec2 o1 = vFlow * ph1 * CYCLE + vec2(0.37, 0.61) * BIG;
  vec2 s = (slopeAt((p - o0) / BIG) * w0 + slopeAt((p - o1) / BIG) * (1.0 - w0)) * 0.65;
  if (uDetail > 0.75) {
    mat2 r = mat2(0.8, 0.6, -0.6, 0.8);
    vec2 q = r * p;
    vec2 g0 = slopeAt((q - r * o0 * 1.3) / SMALL);
    vec2 g1 = slopeAt((q - r * o1 * 1.3) / SMALL + 0.5);
    // Slopes sampled in the rotated frame q = r p turn back with the transpose.
    s += transpose(r) * (g0 * w0 + g1 * (1.0 - w0)) * 0.35;
  }
  float rough = 0.22 + 0.25 * ford;
  vec3 N = normalize(vec3(-s.x * rough * detail, 1.0, -s.y * rough * detail));
  vec3 V = isOrthographic ? normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2])) : normalize(cameraPosition - vW);
  float NdV = max(dot(N, V), 0.02);

  // Light: the sun (first directional light: the shadow caster), the fill and the sky.
  vec3 sunDir = vec3(0.0, 1.0, 0.0);
  vec3 sunCol = vec3(0.0);
  vec3 fill = vec3(0.0);
  #if NUM_DIR_LIGHTS > 0
    sunDir = inverseTransformDirection(directionalLights[0].direction, viewMatrix);
    sunCol = directionalLights[0].color;
  #endif
  #if NUM_DIR_LIGHTS > 1
    fill = directionalLights[1].color * max(inverseTransformDirection(directionalLights[1].direction, viewMatrix).y, 0.0);
  #endif
  float shadow = 1.0;
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    DirectionalLightShadow ds = directionalLightShadows[0];
    shadow = getShadow(directionalShadowMap[0], ds.shadowMapSize, ds.shadowIntensity, ds.shadowBias, ds.shadowRadius, vDirectionalShadowCoord[0]);
  #endif
  vec3 skyCol = vec3(0.8, 0.85, 0.9);
  #if NUM_HEMI_LIGHTS > 0
    skyCol = hemisphereLights[0].skyColor;
  #endif
  vec3 irr = sunCol * max(sunDir.y, 0.0) * shadow + skyCol + fill;

  // Ice (winter, iceLook.ts): grey-white to blue-grey ice, a soft snow lip over it at the bank,
  // dusted with the bank's snow, dark clear ice in the fast middle of wide rivers, long pressure
  // cracks, lakes snowed over with wind-swept patches; procedural, nothing repeats.
  if (uIce > 0.5) {
${ICE_GLSL}
    vec3 ice = mix(iceCol, ${ICE_SNOW_RGB}, iceCover) * iceShade;
    vec3 col = ice * irr * RECIPROCAL_PI;
    // Open water in a lead: a faint, even sky sheen (a sun glint drew a soft view-dependent smear).
    col += skyCol * 0.04 * lead;
    float a = smoothstep(0.0, 0.06, depth);
    gl_FragColor = vec4(col, a);
  } else {
    // Screen path (scene copy present): the water's thickness along the view ray from the
    // copied depth, the bed refracted by the ripples and absorbed per colour, exact soft edges.
    vec2 suv = gl_FragCoord.xy / uRes;
    float surfZ = -vViewPos.z;
    float thick = depth;
    vec3 bed = vec3(0.0);
    if (uScreen > 0.5) {
      vec3 Nv = (viewMatrix * vec4(N, 0.0)).xyz;
      float uvPerM = projectionMatrix[1][1] * 0.5 / (isOrthographic ? 1.0 : surfZ);
      float t0 = max(sceneViewZ(suv) - surfZ, 0.0);
      vec2 ruv = suv + Nv.xy * min(t0, 2.0) * 0.35 * uvPerM * detail;
      float tr = sceneViewZ(ruv) - surfZ;
      // Never refract something in front of the water (a bank, a pier) into it.
      if (tr < 0.0) { ruv = suv; tr = t0; }
      thick = max(tr, 0.0);
      bed = texture2D(tSceneColor, ruv).rgb * exp(-thick * uAbsorb);
      edge = smoothstep(0.0, 0.12, t0);
    }
    // Body: turbid river water, greener in the shallows; light falls off into the depth.
    float T = exp(-max(thick, 0.0) * (uScreen > 0.5 ? 1.7 : 1.35));
    vec3 body = mix(uDeep, uShallow, T);
    // Broad light and dark reaches (77 m noise already read for the ripple phase); over a ford the
    // same noise lays gravel bars between slightly deeper channels.
    body *= 0.86 + 0.28 * jitter;
    body = mix(body, uFordCol, ford * (0.45 + 0.3 * smoothstep(0.2, 0.8, jitter)));
    // A pale, silty shelf along the banks, then a thin dark line under the bank itself.
    body = mix(body, uShallow, (1.0 - smoothstep(2.0, 11.0, shoreD + (jitter - 0.5) * 5.0)) * 0.5 * (1.0 - clamp(ford, 0.0, 1.0)));
    body = mix(body, uBank, (1.0 - smoothstep(0.5, 2.5, shoreD)) * 0.25);
    vec3 col = body * irr * RECIPROCAL_PI;
    // Sky reflection (brighter toward the horizon), darkened by the banks near the shore.
    vec3 R = reflect(-V, N);
    float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
    vec3 sky = skyCol * RECIPROCAL_PI * mix(1.7, 0.9, sqrt(max(R.y, 0.0))) * uReflect;
    if (uScreen > 1.5) {
      // Banks, trees and bridges the reflected ray passes behind.
      vec3 Nv = normalize((viewMatrix * vec4(N, 0.0)).xyz);
      vec3 Iv = isOrthographic ? vec3(0.0, 0.0, -1.0) : normalize(vViewPos);
      vec4 hit = reflectScene(vViewPos, reflect(Iv, Nv));
      sky = mix(sky, hit.rgb * uReflect * 0.8, hit.a);
    } else {
      float bankK = 1.0 - smoothstep(2.0, 18.0, shoreD);
      sky = mix(sky, uBank * irr * RECIPROCAL_PI, bankK * 0.7);
    }
    vec3 refl = sky * F;
    // Sun glint: GGX lobe on the rippled normal.
    vec3 H = normalize(sunDir + V);
    float NdH = max(dot(N, H), 0.0);
    float a2 = mix(0.012, 0.06, 1.0 - detail);
    float dd = NdH * NdH * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * dd * dd);
    float Fh = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
    vec3 spec = sunCol * shadow * min(D * Fh / (4.0 * NdV), 30.0) * max(sunDir.y, 0.0) * mix(0.25, 1.0, detail);
    // Foam: a broken line at the waterline, speckle over fords, trails behind piers.
    float fn = texture2D(uRipple, (p - vFlow * uTime * 0.6) / 5.3).b;
    float line = (1.0 - smoothstep(0.03, 0.35, depth)) * smoothstep(0.0, 0.03, depth);
    float foam = line * smoothstep(0.45, 0.9, fn) * 0.45;
    // From afar one repeat of the foam texture is a few pixels and its blobs drew a grid of dots:
    // the speckle gives way to its mean, a little stronger where the noise shoals the ford.
    // Nearer by, one lookup alone repeated the same few blobs in rows all over the ford: a second one, turned and of another
    // size, and the slow noise break the rows up.
    float fs = 0.5 * (fn + texture2D(uRipple, mat2(0.8, 0.6, -0.6, 0.8) * (p - vFlow * uTime * 0.45) / 3.7 + 0.21).b) + (jitter - 0.5) * 0.15;
    float speckle = mix(smoothstep(0.47, 0.68, fs), 0.05 + 0.1 * jitter, smoothstep(0.12, 0.4, mpp));
    foam = max(foam, ford * speckle * 0.7);
    // Foam blobs drifting downstream at two scales (no stretched lookups: they drew chevrons).
    float drift = texture2D(uRipple, (p - vFlow * uTime) / 6.3).b * 0.6 + texture2D(uRipple, (p - vFlow * uTime * 1.3) / 2.1 + 0.37).b * 0.4;
    if (pier > 0.01) foam = max(foam, pier * pier * smoothstep(0.5, 0.85, drift) * 0.45);
    for (int i = 0; i < 8; i++) {
      if (i >= uDebrisN) break;
      vec4 d = uDebris[i];
      vec2 rel = p - d.xy;
      float along = dot(rel, fdir);
      float across = abs(dot(rel, vec2(-fdir.y, fdir.x)));
      float ring = 1.0 - smoothstep(d.z * 0.6, d.z + 2.5, length(rel));
      float trail = along > 0.0 ? (1.0 - smoothstep(0.0, 18.0, along)) * (1.0 - smoothstep(d.z * 0.5, d.z + 1.5 + along * 0.15, across)) : 0.0;
      float k = max(ring, trail * 0.8);
      if (k > 0.0) foam = max(foam, k * smoothstep(0.45, 0.85, drift + 0.25 * ring) * 0.65);
    }
    foam *= mix(0.6, 1.0, detail);
    vec3 foamCol = uFoam * irr * RECIPROCAL_PI;
    // Premultiplied: the bed shows through with the transmitted share (the screen path draws
    // the refracted bed itself and is opaque but for the soft edge).
    float a = 1.0 - T * (1.0 - F);
    col = col * (1.0 - T) + refl + spec;
    if (uScreen > 0.5) {
      col += bed * (1.0 - F);
      a = 1.0;
    }
    col = mix(col, foamCol, foam);
    a = max(a, foam);
    col *= edge;
    a *= edge;
    gl_FragColor = vec4(col, a);
  }
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * gl_FragColor.a, fogFactor);
  #endif
  // Tone mapping and output encoding work on straight colour; the blend is premultiplied.
  float alpha = max(gl_FragColor.a, 1e-4);
  gl_FragColor.rgb /= alpha;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= alpha;
}`;
