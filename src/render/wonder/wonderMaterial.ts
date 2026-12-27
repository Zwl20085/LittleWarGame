import * as THREE from 'three';
import { Rng } from '../../sim/rng';

const SIZE = 256;

/** Tiling value noise: `cells` to the tile. */
function tiled(rng: Rng, cells: number): (u: number, v: number) => number {
  const g = Array.from({ length: cells * cells }, () => rng.next());
  return (u, v) => {
    const [x, y] = [u * cells, v * cells];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [a, b] = [x - i, y - j];
    const [s, t] = [a * a * (3 - 2 * a), b * b * (3 - 2 * b)];
    const at = (p: number, q: number): number => g[(((j + q) % cells) + cells) % cells * cells + (((i + p) % cells) + cells) % cells];
    return (at(0, 0) * (1 - s) + at(1, 0) * s) * (1 - t) + (at(0, 1) * (1 - s) + at(1, 1) * s) * t;
  };
}

/**
 * One tile of weathering, made at load: r stains and mottling, g grain and pits, b cracks (dark = 0), a the seams between cast
 * slabs with their tie holes. Read in three directions by the wonder's material, large and small.
 */
function weatherTexture(): THREE.DataTexture {
  const rng = new Rng(0x57a1);
  const octaves = (first: number, n: number): ((u: number, v: number) => number) => {
    const o = Array.from({ length: n }, (_, k) => tiled(rng, first << k));
    return (u, v) => o.reduce((s, f, k) => s + f(u, v) / (2 << k), 0) / (1 - 1 / (1 << n));
  };
  const stain = octaves(3, 5);
  const grain = octaves(24, 3);
  const pit = tiled(rng, 40);
  const [bendA, bendB] = [octaves(4, 4), octaves(4, 4)];
  // Cracks run between the cells of a scatter of points, bent by noise.
  const n = 7;
  const seeds = Array.from({ length: n * n }, (_, k) => [((k % n) + rng.range(0.1, 0.9)) / n, (Math.floor(k / n) + rng.range(0.1, 0.9)) / n]);
  const some = octaves(2, 3);
  const data = new Uint8Array(SIZE * SIZE * 4);
  const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
    const [u, v] = [i / SIZE, j / SIZE];
    const [x, y] = [u + (bendA(u, v) - 0.5) * 0.16, v + (bendB(u, v) - 0.5) * 0.16];
    let [d1, d2] = [9, 9];
    for (const [sx, sy] of seeds) {
      const dx = Math.abs(x - sx - Math.round(x - sx));
      const dy = Math.abs(y - sy - Math.round(y - sy));
      const d = Math.hypot(dx, dy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    const crack = 1 - (1 - smooth(0.002, 0.012, d2 - d1)) * smooth(0.42, 0.58, some(u, v));
    // Three courses of slabs to the tile, each shifted against the one below.
    const row = Math.floor(v * 3);
    const along = (u * 2 + row * 0.33) % 1;
    const up = (v * 3) % 1;
    const edge = Math.min(Math.min(along, 1 - along) / 2, Math.min(up, 1 - up) / 3);
    const hole = Math.min(...[[0.2, 0.25], [0.8, 0.25], [0.2, 0.75], [0.8, 0.75]].map(([a, b]) => Math.hypot((along - a) / 2, (up - b) / 3)));
    const seam = smooth(0.003, 0.009, edge) * (0.45 + 0.55 * smooth(0.005, 0.009, hole));
    const pits = 1 - 0.7 * smooth(0.72, 0.86, pit(u, v));
    data.set([stain(u, v) * 255, Math.min(1, grain(u, v) * pits * 1.1) * 255, crack * 255, seam * 255], (j * SIZE + i) * 4);
  }
  const t = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/**
 * The stuff of the wonders: weathering laid over the vertex colours from three sides, in the wonder's own axes, with relief made
 * from the same texture. aSurf = (casting seams, cracks and pits, rust and stains, light from the wonder itself).
 */
export function wonderMaterial(glow: THREE.Color): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, shadowSide: THREE.DoubleSide });
  const weather = { value: weatherTexture() };
  mat.addEventListener('dispose', () => weather.value.dispose());
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWeather = weather;
    shader.uniforms.uGlow = { value: glow };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aSurf;\nvarying vec4 vSurf;\nvarying vec3 vOwn;\nvarying vec3 vOwnN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = aSurf; vOwn = position; vOwnN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
uniform sampler2D uWeather;
uniform vec3 uGlow;
varying vec4 vSurf;
varying vec3 vOwn;
varying vec3 vOwnN;
vec4 weather(vec3 p, vec3 w) {
  return texture2D(uWeather, p.zy) * w.x + texture2D(uWeather, p.xz) * w.y + texture2D(uWeather, p.xy) * w.z;
}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
vec3 tw = pow(abs(normalize(vOwnN)), vec3(6.0));
tw /= tw.x + tw.y + tw.z;
vec4 big = weather(vOwn / 42.0, tw);
vec4 small = weather(vOwn / 9.0, tw);
// Water has run down the walls.
float wall = 1.0 - tw.y;
float run = mix(0.5, texture2D(uWeather, vec2((vOwn.x + vOwn.z) / 31.0, vOwn.y / 260.0)).r, wall);
float crackK = mix(1.0, big.b * (0.45 + 0.55 * small.b), vSurf.y);
float seamK = vSurf.x > 0.0 ? mix(1.0, weather(vOwn / 66.0, tw).a, vSurf.x) : 1.0;
float lum = (0.62 + 0.76 * big.r) * mix(1.0, 0.48 + 1.04 * small.g, 0.25 + 0.4 * vSurf.y) * (0.6 + 0.8 * run);
diffuseColor.rgb *= lum * (0.42 + 0.58 * crackK) * (0.68 + 0.32 * seamK);
float rust = vSurf.z * smoothstep(0.46, 0.7, big.r * 0.55 + run * 0.45 + (small.r - 0.5) * 0.35);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.085, 0.035) * (0.5 + small.g), rust * 0.85);
float reliefM = 0.9 * big.r + 0.7 * small.g * (0.1 + vSurf.y) + 0.8 * crackK + 0.45 * small.b * vSurf.y + 0.4 * seamK;`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
{
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dFdx(reliefM) * r1 + dFdy(reliefM) * r2);
  normal = normalize(abs(det) * normal - grad * 0.55);
}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uGlow * vSurf.w * (0.35 + 0.65 * small.g) * crackK;');
  };
  return mat;
}
