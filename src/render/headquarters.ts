import * as THREE from 'three';
import { GLSL_NOISE } from './glslNoise';
import { GeoBuilder, trs } from './instancing';

/**
 * The headquarters of a capital: a stone government palace of the 1900s, 22 m along its front and 16 m
 * deep. Front +z: a portico of six columns over a flight of steps, a wing with its own roof at each end,
 * a clock tower with a copper dome in the middle, the side's banners between the columns and sandbagged
 * posts before the door. One geometry and one draw call per capital, about 1,700 triangles; ashlar
 * courses and window bars are drawn by the material, not modelled.
 */

const C = {
  stone: new THREE.Color('#cdc2a8'),
  pale: new THREE.Color('#ddd4be'),
  base: new THREE.Color('#8f887a'),
  frame: new THREE.Color('#e4dcc9'),
  glass: new THREE.Color('#262d33'),
  door: new THREE.Color('#3f2c1e'),
  slate: new THREE.Color('#4a4f54'),
  copper: new THREE.Color('#6f9481'),
  copperDark: new THREE.Color('#5a7b6b'),
  iron: new THREE.Color('#3a3732'),
  clock: new THREE.Color('#efe9d8'),
  sand: new THREE.Color('#a4946c'),
};
/** `tint` channel: what the material draws on a face (0 plain, 1 ashlar, 2 window panes). */
const PLAIN = 0, ASHLAR = 1, PANES = 2;

/** Height (m) of the flag's hoist above the ground. */
export const HQ_FLAG_Y = 29.5;

export function headquartersGeometry(color: THREE.Color): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const QUAD = new THREE.PlaneGeometry(1, 1).toNonIndexed();
  const COLUMN = new THREE.CylinderGeometry(0.4, 0.48, 1, 8, 1, true).toNonIndexed();
  const DISC = new THREE.CircleGeometry(1, 14).toNonIndexed();
  const DOME = new THREE.SphereGeometry(1, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();
  /** Hipped roof: `top` = share of the eaves' plan left at its flat top. */
  const roofs = new Map<number, THREE.BufferGeometry>();
  const hip = (top: number): THREE.BufferGeometry => {
    let g = roofs.get(top);
    if (!g) roofs.set(top, (g = new THREE.CylinderGeometry(Math.SQRT1_2 * top, Math.SQRT1_2, 1, 4, 1, false).rotateY(Math.PI / 4).toNonIndexed()));
    g.computeVertexNormals();
    return g;
  };
  const box = (w: number, h: number, d: number, x: number, y0: number, z: number, c: THREE.Color, mode = PLAIN): void => {
    b.add(BOX, trs(x, y0 + h / 2, z, 0, 0, 0, w, h, d), c, mode);
  };
  const roof = (w: number, h: number, d: number, x: number, y0: number, z: number, c: THREE.Color, top: number): void => {
    b.add(hip(top), trs(x, y0 + h / 2, z, 0, 0, 0, w, h, d), c, PLAIN);
  };
  /** A flat panel on a wall: its middle at (x, y, z), facing `yaw`. */
  const panel = (g: THREE.BufferGeometry, w: number, h: number, x: number, y: number, z: number, yaw: number, c: THREE.Color, mode = PLAIN): void => {
    b.add(g, trs(x, y, z, 0, yaw, 0, w, h, 1), c, mode);
  };
  /** A row of `n` windows centred at `u` along a wall whose plane is `off` from the axis. */
  const windows = (n: number, step: number, u: number, off: number, y: number, h: number, yaw: number): void => {
    const [nx, nz] = [Math.sin(yaw), Math.cos(yaw)];
    for (let i = 0; i < n; i++) {
      const s = u + (i - (n - 1) / 2) * step;
      const at = (d: number): [number, number] => [nx * (off + d) + nz * s, nz * (off + d) - nx * s];
      const [fx, fz] = at(0.03), [gx, gz] = at(0.06), [lx, lz] = at(0.14);
      panel(QUAD, 1.62, h + 0.5, fx, y, fz, yaw, C.frame);
      panel(QUAD, 1.12, h, gx, y, gz, yaw, C.glass, PANES);
      b.add(BOX, trs(lx, y + h / 2 + 0.36, lz, 0, yaw, 0, 1.9, 0.2, 0.3), C.pale, PLAIN);
      b.add(BOX, trs(lx, y - h / 2 - 0.26, lz, 0, yaw, 0, 1.7, 0.16, 0.3), C.pale, PLAIN);
    }
  };
  const [F, R, B, L] = [0, Math.PI / 2, Math.PI, -Math.PI / 2];

  // Foundation, the main range and the two end wings.
  box(23.4, 2, 15.2, 0, -0.8, -0.6, C.base, ASHLAR);
  box(20, 9.6, 12, 0, 1.2, -1, C.stone, ASHLAR);
  for (const s of [-1, 1]) {
    box(5.4, 10.2, 14.2, s * 8.5, 1.2, -0.6, C.stone, ASHLAR);
    box(5.7, 0.35, 14.5, s * 8.5, 5.6, -0.6, C.pale);
    box(6.1, 0.55, 14.9, s * 8.5, 11.2, -0.6, C.pale);
    roof(6.0, 3.4, 14.6, s * 8.5, 11.75, -0.6, C.slate, 0.42);
    windows(2, 2.4, s * 8.5, 6.5, 3.5, 2.3, F);
    windows(2, 2.4, s * 8.5, 6.5, 8.1, 2.6, F);
    windows(2, 2.4, -s * 8.5, 7.7, 3.5, 2.3, B);
    windows(2, 2.4, -s * 8.5, 7.7, 8.1, 2.6, B);
    windows(5, 2.6, s > 0 ? 0.6 : -0.6, 11.2, 3.5, 2.3, s > 0 ? R : L);
    windows(5, 2.6, s > 0 ? 0.6 : -0.6, 11.2, 8.1, 2.6, s > 0 ? R : L);
    // Chimney stacks behind the ridge.
    box(1.5, 3.2, 0.9, s * 4.2, 12.4, -4.4, C.base, ASHLAR);
  }
  box(11.6, 0.35, 12.3, 0, 5.6, -1, C.pale);
  box(11.6, 0.5, 12.8, 0, 10.8, -1, C.pale);
  roof(11.6, 2.6, 12.4, 0, 11.3, -1, C.slate, 0.5);
  windows(4, 2.6, 0, 7, 3.5, 2.3, B);
  windows(4, 2.6, 0, 7, 8.1, 2.6, B);
  windows(4, 2.4, 0, 5, 8.1, 2.6, F);

  // Portico: steps, six columns, entablature and pediment, the door behind them.
  for (let i = 0; i < 4; i++) box(11.4 - i * 0.5, 0.3, 4.6 - i * 0.7, 0, i * 0.3, 6.9 - i * 0.35, C.pale);
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 1.86;
    b.add(COLUMN, trs(x, 4.9, 7.5, 0, 0, 0, 1, 7.2, 1), C.pale, PLAIN);
    box(1.15, 0.3, 1.15, x, 1.2, 7.5, C.pale);
    box(1.15, 0.35, 1.15, x, 8.4, 7.5, C.pale);
  }
  box(11.2, 1.0, 3.6, 0, 8.75, 6.5, C.pale);
  box(11.7, 0.25, 4.0, 0, 9.75, 6.6, C.pale);
  const gable = new THREE.BufferGeometry();
  const [gw, gh, zf, zb] = [5.9, 2.0, 8.5, 2.5];
  gable.setAttribute('position', new THREE.Float32BufferAttribute([
    -gw, 0, zf, gw, 0, zf, 0, gh, zf,
    gw, 0, zf, gw, 0, zb, 0, gh, zb, gw, 0, zf, 0, gh, zb, 0, gh, zf,
    -gw, 0, zb, -gw, 0, zf, 0, gh, zf, -gw, 0, zb, 0, gh, zf, 0, gh, zb,
  ], 3));
  gable.computeVertexNormals();
  b.add(gable, trs(0, 10, 0), C.pale, PLAIN);
  panel(DISC, 0.62, 0.62, 0, 10.75, 8.55, F, C.copperDark);
  panel(QUAD, 2.6, 4.6, 0, 3.6, 5.05, F, C.frame);
  panel(QUAD, 2.0, 4.0, 0, 3.4, 5.1, F, C.door);
  for (const s of [-1, 1]) {
    windows(1, 1, s * 3.7, 5, 3.6, 2.6, F);
    // The side's banners hang between the outer columns.
    panel(QUAD, 1.15, 5.4, s * 3.72, 5.5, 7.62, F, color);
    panel(QUAD, 1.15, 5.4, s * 3.72, 5.5, 7.6, B, color);
  }

  // Clock tower: square shaft, belfry with louvres, copper dome and lantern.
  box(5.4, 6.4, 5.4, 0, 11.6, -1, C.stone, ASHLAR);
  box(5.9, 0.4, 5.9, 0, 17.6, -1, C.pale);
  box(4.6, 3.4, 4.6, 0, 18, -1, C.stone, ASHLAR);
  box(5.2, 0.4, 5.2, 0, 21.4, -1, C.pale);
  for (const yaw of [F, R, B, L]) {
    const [nx, nz] = [Math.sin(yaw), Math.cos(yaw)];
    panel(DISC, 1.45, 1.45, nx * 2.73, 15.6, -1 + nz * 2.73, yaw, C.iron);
    panel(DISC, 1.25, 1.25, nx * 2.76, 15.6, -1 + nz * 2.76, yaw, C.clock);
    b.add(QUAD, trs(nx * 2.8, 16.05, -1 + nz * 2.8, 0, yaw, 0, 0.14, 1.0, 1), C.iron, PLAIN);
    b.add(QUAD, trs(nx * 2.8 + nz * 0.3, 15.6, -1 + nz * 2.8 - nx * 0.3, 0, yaw, 0, 0.7, 0.16, 1), C.iron, PLAIN);
    for (const u of [-0.95, 0.95]) panel(QUAD, 1.0, 2.3, nx * 2.33 + nz * u, 19.6, -1 + nz * 2.33 - nx * u, yaw, C.glass, PANES);
  }
  b.add(DOME, trs(0, 21.8, -1, 0, 0, 0, 2.45, 2.7, 2.45), C.copper, PLAIN);
  b.add(COLUMN, trs(0, 24.9, -1, 0, 0, 0, 1.2, 1.2, 1.2), C.copperDark, PLAIN);
  b.add(COLUMN, trs(0, 28.3, -1, 0, 0, 0, 0.3, 6.6, 0.3), C.iron, PLAIN);

  // Two sandbagged posts before the steps.
  for (const s of [-1, 1]) {
    for (let r = 0; r < 3; r++) {
      for (let k = 0; k < 5 - (r === 2 ? 1 : 0); k++) {
        const a = (k + r * 0.5 - 2) * 0.62;
        b.add(BOX, trs(s * 8.2 + Math.sin(a) * 1.7, 0.2 + r * 0.32, 8.6 + Math.cos(a) * 1.5, 0, a, 0, 0.95, 0.3, 0.46), C.sand, PLAIN);
      }
    }
  }
  for (const g of [BOX, QUAD, COLUMN, DISC, DOME, gable, ...roofs.values()]) g.dispose();
  return b.build();
}

/** Vertex colours, with stone courses and window bars drawn per fragment on the faces that ask for them (`tint`). */
export function headquartersMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tint;\nvarying float vMode;\nvarying vec3 vP;\nvarying vec3 vN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMode = tint;\nvP = position;\nvN = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vMode;\nvarying vec3 vP;\nvarying vec3 vN;\n${GLSL_NOISE}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        vec2 hq = vec2(abs(vN.x) > 0.5 ? vP.z : vP.x, vP.y);
        float hqPx = length(fwidth(hq));
        // Soot under the cornices and damp at the foot: broad, seen from any height.
        diffuseColor.rgb *= 0.88 + 0.24 * vnoise(hq * vec2(0.5, 0.22) + 3.0);
        if (vMode > 1.5) {
          vec2 bar = abs(fract(vec2(hq.x / 0.56 + 0.5, hq.y / 0.62)) - 0.5);
          float k = 1.0 - smoothstep(0.08, 0.25, hqPx);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.43, 0.36), step(0.42, max(bar.x, bar.y)) * k * 0.8);
        } else if (vMode > 0.5) {
          float row = floor(hq.y / 0.6);
          vec2 cell = vec2(hq.x / 1.25 + 0.5 * mod(row, 2.0), hq.y / 0.6);
          vec2 f = abs(fract(cell) - 0.5);
          float k = 1.0 - smoothstep(0.05, 0.22, hqPx);
          diffuseColor.rgb *= 1.0 + (hash12(floor(cell) + 7.0) - 0.5) * 0.2 * k;
          diffuseColor.rgb *= 1.0 - 0.3 * k * max(smoothstep(0.455, 0.49, f.x), smoothstep(0.42, 0.48, f.y));
        }`);
  };
  m.customProgramCacheKey = () => 'headquarters';
  return m;
}
