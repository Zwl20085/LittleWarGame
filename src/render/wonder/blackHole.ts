import * as THREE from 'three';
import { GLSL_NOISE } from '../glslNoise';

/** Radius of the dark disc, and of the square the light is drawn on (m). */
const DARK_M = 23;
const REACH_M = 84;

/**
 * What hangs in the ring: a dark ball, the light bent round it, and a thin burning disc across it. One square that faces the
 * camera; the picture on it is worked out per pixel (no steps through space), so it costs its own area once.
 */
export function blackHole(at: THREE.Vector3, groundM: number): THREE.Mesh {
  const uTime = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime, uGroundM: { value: groundM } },
    vertexShader: /* glsl */ `
varying vec2 vP;
varying float vWorldY;
void main() {
  vP = position.xy * ${(REACH_M / DARK_M).toFixed(3)};
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 w = modelMatrix[3].xyz + (right * position.x + up * position.y) * ${REACH_M.toFixed(1)};
  vWorldY = w.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: /* glsl */ `
uniform float uTime;
uniform float uGroundM;
varying vec2 vP;
varying float vWorldY;
${GLSL_NOISE}
// Gas on its orbit: streaks along the way it goes, the inner ones faster. t: where on the orbit (0..1, closed), r: how far out.
float gas(float t, float r) {
  float turn = uTime * 0.05 / (r * sqrt(r));
  float a = (t + turn) * 6.2831853;
  vec2 c = vec2(cos(a), sin(a));
  float s = vnoise(c * 1.6 + vec2(r * 6.0, r * 2.0)) * 0.55 + vnoise(c * 3.7 + vec2(-r * 13.0, r * 4.0)) * 0.45;
  // (where the streaks are finer than a pixel, their mean)
  return mix(0.35 + 2.1 * s * s, 0.9, clamp(fwidth(r) * 9.0, 0.0, 1.0));
}
void main() {
  // It leans a little.
  vec2 p = mat2(0.978, 0.208, -0.208, 0.978) * vP;
  float r = length(p);
  float ang = atan(p.y, p.x) / 6.2831853;
  // Light from behind the ball, bent over and under it into a ring.
  float over = 0.72 + 0.28 * smoothstep(-0.6, 0.6, p.y / max(r, 0.01));
  float outer = mix(1.62, 1.95, over);
  float halo = smoothstep(1.02, 1.13, r) * (1.0 - smoothstep(1.2, outer, r)) * gas(ang, r) * 1.15 * over;
  float rim = (r - 1.045) / 0.028;
  float thin = exp(-rim * rim) * 1.5;
  // The disc, nearly from its edge: its near half passes before the ball.
  vec2 q = vec2(p.x, p.y / 0.135);
  float dr = length(q);
  float disc = smoothstep(1.25, 1.55, dr) * pow(clamp(1.0 - (dr - 1.4) / 2.05, 0.0, 1.0), 1.6) * gas(atan(q.y, q.x) / 6.2831853, dr * 0.6) * 2.1;
  float near = max(1.0 - smoothstep(-0.03, 0.05, p.y), smoothstep(0.96, 1.05, r));
  disc *= near;
  // The side that comes towards us burns brighter.
  float swing = 1.0 - 0.34 * p.x / max(1.0, abs(p.x) + 0.6);
  float light = (halo + thin * step(1.0, r + 0.03) + disc) * swing;
  float haze = 0.16 * exp(-max(0.0, r - 1.0) * 1.35) * smoothstep(0.98, 1.1, r);
  float edge = (1.0 - smoothstep(${((REACH_M / DARK_M) * 0.8).toFixed(3)}, ${(REACH_M / DARK_M).toFixed(3)}, r)) * smoothstep(uGroundM + 1.0, uGroundM + 14.0, vWorldY);
  vec3 hot = mix(vec3(1.0, 0.36, 0.08), vec3(1.0, 0.76, 0.46), smoothstep(0.3, 1.9, light));
  vec3 c = (hot * light * 0.62 + vec3(1.0, 0.55, 0.26) * haze) * edge;
  // Round the ball the daylight itself is swallowed, so that the ring of fire stands out against the land.
  float off = max(0.0, r - 1.0) / 0.75;
  float dark = max(1.0 - smoothstep(0.985, 1.015, r), 0.62 * exp(-off * off));
  dark = max(dark, min(0.8, disc * 0.9)) * edge;
  gl_FragColor = vec4(c, dark);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.name = 'wonderLight';
  mesh.renderOrder = 4; // (after water, decals and rings, which leave no depth: those behind it must not show through)
  mesh.position.copy(at);
  mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), REACH_M * 1.42);
  mesh.onBeforeRender = () => { uTime.value = (performance.now() / 1000) % 3600; };
  return mesh;
}
