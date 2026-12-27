import * as THREE from 'three';
import type { Building, BuildingKind, Terrain } from '../sim/terrain';
import { GeoBuilder, trs } from './instancing';
import { PAL } from './palette';
import { buildingFrame, fallbackTiles, releaseFallbackTiles, tileKey, townPropRecords, townTrees, type Frame } from './townProps';
import { LegacyMask, mergeRecorded } from './buildings/legacyMask';
import { buildingArtEnabled } from './buildings/manifest';

/** Kinds the 5.0 authored buildings can take over (their 4.x drawing is recorded to be hidden). */
export const AUTHORED_KINDS: ReadonlySet<BuildingKind> = new Set<BuildingKind>(['house', 'block', 'factory', 'tower', 'church', 'barn']);

const BOX = new THREE.BoxGeometry(1, 1, 1);

/**
 * Unit gable roof with eaves and a ridge cap: ridge along x, spans z in [-.5, .5], height 1.
 * Vertex colours: tiles 1, ridge cap darker (multiplied by the instance colour).
 */
function gableRoofGeo(): THREE.BufferGeometry {
  const v = [
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 1, 0, -0.5, 1, 0,
    0.5, 0, 0.5, -0.5, 0, 0.5, -0.5, 1, 0, 0.5, 1, 0,
    -0.5, 0, 0.5, -0.5, 0, -0.5, -0.5, 1, 0,
    0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 1, 0,
  ];
  const idx = [0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6, 8, 10, 9, 11, 13, 12];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const b = new GeoBuilder();
  b.add(g, new THREE.Matrix4(), new THREE.Color(1, 1, 1));
  // Ridge cap and the gable-end barge boards (thin, slightly proud of the roof planes).
  b.add(BOX, trs(0, 0.985, 0, 0, 0, 0, 1.02, 0.06, 0.07), new THREE.Color(0.62, 0.6, 0.58));
  return b.build();
}

/**
 * Wall material with storey/window bands computed from instance-scaled object coordinates,
 * so windows keep a real size on any footprint or height (2.1: reveals, sills, two-tone glass,
 * a darker plinth and a door in the middle bay of each long face). `factory` = tall
 * industrial glazing with mullions on 4.5 m storeys, a loading door instead of a house door.
 */
function windowedWallMaterial(factory: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.95 });
  const storey = factory ? 4.5 : 3.2;
  const bay = factory ? 3.6 : 2.8;
  const winLo = factory ? 0.22 : 0.38;
  const winHi = factory ? 0.86 : 0.78;
  const winW = factory ? 0.38 : 0.2;
  const doorW = factory ? 1.6 : 0.62;
  const doorH = factory ? 3.4 : 2.3;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMet;\nvarying vec3 vSc;\nvarying float vSide;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vSc = sc;
        vMet = (position + vec3(0.5, 0.0, 0.5)) * sc;
        vSide = abs(normal.y) > 0.5 ? 0.0 : (abs(normal.x) > 0.5 ? 1.0 : 2.0);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMet;\nvarying vec3 vSc;\nvarying float vSide;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vSide > 0.5) {
          float u = vSide < 1.5 ? vMet.z : vMet.x;
          float span = vSide < 1.5 ? vSc.z : vSc.x;
          // Rendered plinth (darker, a little warmer) along the ground, and ground occlusion:
          // walls darken toward the street so buildings sit in the ground instead of on it.
          diffuseColor.rgb *= 1.0 - 0.16 * (1.0 - step(0.6, vMet.y));
          diffuseColor.rgb *= 0.8 + 0.2 * smoothstep(0.0, 2.8, vMet.y);
          if (vMet.y > 1.2 && vMet.y < vSc.y - 0.5) {
            float fy = fract(vMet.y / ${storey.toFixed(2)});
            float fu = fract(u / ${bay.toFixed(2)});
            float lo = ${winLo.toFixed(2)}; float hi = ${winHi.toFixed(2)}; float hw = ${winW.toFixed(2)};
            float win = step(lo, fy) * step(fy, hi) * step(0.5 - hw, fu) * step(fu, 0.5 + hw);
            float reveal = step(lo - 0.035, fy) * step(fy, hi + 0.03) * step(0.46 - hw, fu) * step(fu, 0.54 + hw) - win;
            float sill = step(lo - 0.07, fy) * step(fy, lo - 0.035) * step(0.45 - hw, fu) * step(fu, 0.55 + hw);
            // Glass: dark, the upper part catching the sky; factory panes split by mullions.
            vec3 glass = mix(vec3(0.12, 0.13, 0.15), vec3(0.30, 0.34, 0.38), step(lo + (hi - lo) * 0.62, fy) * 0.7);
            ${factory ? 'float mu = abs(fract((fu - 0.5 + hw) / (2.0 * hw) * 3.0) - 0.5); float tr = fract((fy - lo) / (hi - lo) * 4.0); glass *= 1.0 - 0.5 * max(step(0.44, mu), step(0.9, tr));' : ''}
            diffuseColor.rgb *= 1.0 - 0.3 * reveal;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.83, 0.77), sill * 0.85);
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.92);
            // Cornice / string course at each storey line.
            diffuseColor.rgb *= 1.0 - 0.12 * step(0.95, fy);
          }
          // Door in the middle bay of each long face.
          if (vSide > 1.5) {
            float du = abs(u - span * 0.5);
            float door = step(du, ${(doorW / 2).toFixed(2)}) * step(vMet.y, ${doorH.toFixed(2)});
            float frame = step(du, ${(doorW / 2 + 0.12).toFixed(2)}) * step(vMet.y, ${(doorH + 0.14).toFixed(2)}) - door;
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.62, frame);
            diffuseColor.rgb = mix(diffuseColor.rgb, ${factory ? 'vec3(0.24, 0.27, 0.25)' : 'vec3(0.30, 0.20, 0.13)'}, door);
          }
          // Eaves shadow line under the roof.
          diffuseColor.rgb *= 1.0 - 0.22 * smoothstep(vSc.y - 0.5, vSc.y, vMet.y);
        }`);
  };
  m.customProgramCacheKey = () => (factory ? 'windowed-wall-f3' : 'windowed-wall-3');
  return m;
}

/** Roof tiles: courses along the slope from the instance-scaled height, faded before aliasing. */
function tiledRoofMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true, side: THREE.DoubleSide, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vCourse;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vCourse = position.y * length(instanceMatrix[1].xyz) / 0.42;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCourse;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float fw = fwidth(vCourse);
        float c = smoothstep(0.0, 0.25, fract(vCourse)) * (1.0 - smoothstep(0.6, 1.2, fw));
        diffuseColor.rgb *= 1.0 - 0.12 * (1.0 - c);`);
  };
  m.customProgramCacheKey = () => 'tiled-roof';
  return m;
}

/** Flat roof with a raised parapet rim (unit footprint, height 1 = parapet height). */
function flatRoofGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const roof = new THREE.Color(1, 1, 1);
  b.add(BOX, trs(0, 0.15, 0, 0, 0, 0, 1.02, 0.3, 1.02), roof);
  const t = 0.05;
  for (const s of [-1, 1]) {
    b.add(BOX, trs(0, 0.6, s * (0.5 - t / 2), 0, 0, 0, 1.02, 0.9, t), roof);
    b.add(BOX, trs(s * (0.5 - t / 2), 0.6, 0, 0, 0, 0, t, 0.9, 1.02), roof);
  }
  b.add(BOX, trs(0.2, 0.9, -0.15, 0, 0, 0, 0.18, 1.2, 0.18), roof);
  return b.build();
}

const ROOFS = ['#8a5a44', '#7a5238', '#9a6a3e', '#6e6a62', '#55524d', '#84503f'].map((h) => new THREE.Color(h));
const BARN_WALLS = ['#8a5a3c', '#7d6a55', '#94877a'].map((h) => new THREE.Color(h));
const BLOCK_WALLS = ['#cfc4ad', '#bdb29b', '#d6cdb9', '#b9a991', '#c9bba0'].map((h) => new THREE.Color(h));
const CHURCH_WALL = new THREE.Color('#ddd4bf');
const SPIRE = new THREE.Color('#5f8472');
const BRICK = new THREE.Color('#8a5a44');
const SOOT = new THREE.Color('#3a3631');
const SLATE = new THREE.Color('#5d5a55');
const GLASS = new THREE.Color('#3b4248');
const DARK = new THREE.Color('#26241f');
const STONE = new THREE.Color('#bdb4a0');
const GOLD = new THREE.Color('#b59a52');
const COPPER = new THREE.Color('#6f9481');

type Part = 'wall' | 'factoryWall' | 'plainWall' | 'gable' | 'flat';

interface Item {
  readonly m: THREE.Matrix4;
  readonly c: THREE.Color;
  /** Set when recording for the authored buildings: the kind this instance draws. */
  kind?: BuildingKind;
}

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

function h01(b: Building, s: number): number {
  const v = Math.sin(b.x * 12.9898 + b.z * 78.233 + s * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

/** City block with a pitched roof (most) or a flat roof with a parapet. */
function blockPitched(b: Building): boolean {
  return h01(b, 9) < 0.72;
}

function blockRoofHeight(b: Building): number {
  return Math.min(b.w, b.d) * (0.42 + h01(b, 10) * 0.12);
}

/** Height of a tower's set-back crown storey (m). */
function towerCrown(b: Building): number {
  return Math.min(7, b.h * 0.16);
}

/** House roof height above the eaves (m): shared by the roof part and the chimney. */
export function houseRoofHeight(b: Building): number {
  return Math.max(b.w, b.d) * (0.38 + h01(b, 3) * 0.14);
}

function compose(b: Building, y: number, lx: number, ly: number, lz: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  _q.setFromAxisAngle(_up, b.rot);
  const off = new THREE.Vector3(lx, 0, lz).applyQuaternion(_q);
  return new THREE.Matrix4().compose(new THREE.Vector3(b.x + off.x, y + ly, b.z + off.z), _q, new THREE.Vector3(sx, sy, sz));
}

/** Break one building into instanced parts by kind. */
function partsOf(b: Building, y: number, kind: BuildingKind, emit: (p: Part, it: Item) => void): void {
  const r = h01(b, 1);
  const roofC = ROOFS[Math.floor(h01(b, 2) * ROOFS.length)].clone().multiplyScalar(0.9 + r * 0.2);
  switch (kind) {
    case 'barn': {
      emit('plainWall', { m: compose(b, y, 0, 0, 0, b.w, b.h * 0.6, b.d), c: BARN_WALLS[Math.floor(r * BARN_WALLS.length)] });
      emit('gable', { m: compose(b, y, 0, b.h * 0.6, 0, b.w * 1.06, b.h * 0.5, b.d * 1.12), c: roofC });
      break;
    }
    case 'block': {
      const wall = BLOCK_WALLS[Math.floor(r * BLOCK_WALLS.length)].clone();
      emit('wall', { m: compose(b, y, 0, 0, 0, b.w, b.h, b.d), c: wall });
      // 2.2: most city blocks are tenements with a pitched slate or tile roof along the street
      // (the flat-roofed ones keep their parapet); the cornice and dormers are landmarks.
      if (blockPitched(b)) emit('gable', { m: compose(b, y, 0, b.h + 0.35, 0, b.w * 1.02, blockRoofHeight(b), b.d * 1.04), c: (h01(b, 8) < 0.6 ? SLATE : roofC).clone().multiplyScalar(0.9 + r * 0.15) });
      else emit('flat', { m: compose(b, y, 0, b.h, 0, b.w, 1, b.d), c: PAL.roofB.clone().multiplyScalar(0.75 + r * 0.2) });
      break;
    }
    case 'tower': {
      // 2.2: a period civic / office tower: rusticated stone base, rendered shaft, a set-back
      // crown storey under a patinated copper hipped roof (landmarks add quoins and the roof).
      const wall = BLOCK_WALLS[Math.floor(r * BLOCK_WALLS.length)].clone().lerp(new THREE.Color('#b7ab93'), 0.35);
      const base = Math.min(5, b.h * 0.18);
      emit('plainWall', { m: compose(b, y, 0, 0, 0, b.w * 1.05, base, b.d * 1.05), c: STONE.clone().multiplyScalar(0.92) });
      emit('wall', { m: compose(b, y, 0, 0, 0, b.w, b.h, b.d), c: wall });
      emit('flat', { m: compose(b, y, 0, b.h, 0, b.w, 0.7, b.d), c: PAL.roofB.clone().multiplyScalar(0.8 + r * 0.15) });
      emit('wall', { m: compose(b, y, 0, b.h, 0, b.w * 0.62, towerCrown(b), b.d * 0.62), c: wall });
      break;
    }
    case 'church': {
      const nave = b.h * 0.62;
      emit('wall', { m: compose(b, y, b.w * 0.08, 0, 0, b.w * 0.84, nave, b.d), c: CHURCH_WALL.clone() });
      emit('gable', { m: compose(b, y, b.w * 0.08, nave, 0, b.w * 0.88, b.d * 0.55, b.d * 1.08), c: ROOFS[4] });
      break;
    }
    case 'factory': {
      emit('factoryWall', { m: compose(b, y, 0, 0, 0, b.w, b.h, b.d), c: new THREE.Color('#9c8f7c').multiplyScalar(0.9 + r * 0.15) });
      break;
    }
    default: {
      emit('wall', { m: compose(b, y, 0, 0, 0, b.w, b.h, b.d), c: PAL.wall.clone().lerp(PAL.wallB, r) });
      emit('gable', { m: compose(b, y, 0, b.h, 0, b.w * 1.08, houseRoofHeight(b), b.d * 1.15), c: roofC });
    }
  }
}

/** Church steeple in the building frame: tower, belfry with louvres and clock, spire, cross. */
function steeple(k: Frame, b: Building, y: number): void {
  const h = b.h;
  const x = -b.w * 0.42;
  const s = h * 0.42;
  k.box(s, h * 1.5, s, x, y + h * 0.75, 0, CHURCH_WALL);
  // Corner buttresses and a plinth.
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) k.box(s * 0.14, h * 0.7, s * 0.14, x + dx * s * 0.5, y + h * 0.35, dz * s * 0.5, STONE);
  k.box(s * 1.08, h * 0.08, s * 1.08, x, y + h * 0.04, 0, STONE);
  // Belfry ledge, louvred openings and clock faces on all four sides.
  k.box(s * 1.14, h * 0.06, s * 1.14, x, y + h * 1.52, 0, STONE);
  k.box(s * 1.08, h * 0.04, s * 1.08, x, y + h * 1.12, 0, STONE);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const ox = x + dx * s * 0.505;
    const oz = dz * s * 0.505;
    const along = dx !== 0 ? [0.02, s * 0.36] : [s * 0.36, 0.02];
    k.box(along[0], h * 0.2, along[1], ox, y + h * 1.36, oz, DARK);
    k.cyl(s * 0.16, s * 0.16, 0.06, 12, ox + dx * 0.02, y + h * 1.0, oz + dz * 0.02, new THREE.Color('#ece6d6'), dz !== 0 ? Math.PI / 2 : 0, 0, dx !== 0 ? Math.PI / 2 : 0);
    k.box(dx !== 0 ? 0.08 : s * 0.12, s * 0.12, dz !== 0 ? 0.08 : s * 0.12, ox + dx * 0.05, y + h * 1.0, oz + dz * 0.05, DARK);
  }
  k.cone(s * 0.79, h * 1.0, 4, x, y + h * 2.05, 0, SPIRE, Math.PI / 4);
  k.box(0.18, h * 0.22, 0.18, x, y + h * 2.62, 0, GOLD);
  k.box(0.18, 0.18, h * 0.12, x, y + h * 2.66, 0, GOLD);
}

/** Factory: sawtooth north-light roof (glazed faces), a tall brick chimney, roof vents. */
function factoryTop(k: Frame, b: Building, y: number): void {
  const teeth = Math.max(3, Math.round(b.w / 7));
  const tw = b.w / teeth;
  const th = Math.min(b.d, b.w) * 0.2;
  for (let i = 0; i < teeth; i++) {
    const x0 = -b.w / 2 + i * tw;
    // Sloped back (rises toward +x) and the vertical glazing on its high side.
    k.slope(x0, x0 + tw, b.d * 1.02, y + b.h, th, SLATE);
    k.box(0.12, th, b.d * 0.96, x0 + tw - 0.06, y + b.h + th / 2, 0, GLASS);
  }
  const cx = b.w * 0.38;
  const cz = b.d * 0.3;
  k.cyl(0.9, 1.25, b.h * 2.6, 10, cx, y + b.h * 1.3, cz, BRICK);
  k.cyl(1.05, 1.05, 0.5, 10, cx, y + b.h * 2.55, cz, SOOT);
  k.box(1.6, 1.0, 1.6, -b.w * 0.2, y + b.h + th + 0.4, -b.d * 0.2, SLATE);
}

/**
 * Tower: stone quoins up the corners, a cornice under the roof terrace, a balustrade, and a
 * patinated copper hipped roof with a lantern on the set-back crown storey.
 */
function towerTop(k: Frame, b: Building, y: number): void {
  const crown = towerCrown(b);
  const top = y + b.h + crown;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) k.box(0.9, b.h, 0.9, sx * (b.w / 2 - 0.3), y + b.h / 2, sz * (b.d / 2 - 0.3), STONE);
  k.box(b.w * 1.06, 0.6, b.d * 1.06, 0, y + b.h - 0.1, 0, STONE);
  // Balustrade around the roof terrace.
  for (const [len, across, alongX] of [[b.w, b.d, true], [b.d, b.w, false]] as const) {
    for (const s of [-1, 1]) {
      if (alongX) k.box(len, 0.9, 0.25, 0, y + b.h + 0.6, s * (across / 2 - 0.15), STONE);
      else k.box(0.25, 0.9, len, s * (across / 2 - 0.15), y + b.h + 0.6, 0, STONE);
    }
  }
  const w = b.w * 0.62;
  const d = b.d * 0.62;
  k.box(w * 1.08, 0.45, d * 1.08, 0, top + 0.2, 0, STONE);
  k.pyramid(w * 1.1, Math.max(w, d) * 0.55, d * 1.1, 0, top + 0.4, 0, COPPER);
  const ridge = top + 0.4 + Math.max(w, d) * 0.55;
  k.box(1.4, 1.6, 1.4, 0, ridge + 0.2, 0, COPPER);
  k.pyramid(1.7, 1.4, 1.7, 0, ridge + 1.0, 0, COPPER.clone().multiplyScalar(0.85));
  k.box(0.12, 1.6, 0.12, 0, ridge + 2.9, 0, DARK);
}

/** Tenement block: a cornice line, and dormers along a pitched roof. */
function blockTop(k: Frame, b: Building, y: number): void {
  k.box(b.w * 1.03, 0.45, b.d * 1.05, 0, y + b.h + 0.12, 0, STONE.clone().multiplyScalar(0.95));
  if (!blockPitched(b)) return;
  const rh = blockRoofHeight(b);
  const n = Math.max(2, Math.floor(b.w / 4.2));
  for (const s of [-1, 1]) {
    for (let i = 0; i < n; i++) {
      if (h01(b, 30 + i + (s > 0 ? 17 : 0)) < 0.3) continue;
      const x = -b.w / 2 + (b.w * (i + 0.5)) / n;
      // Front face where the roof is 38 % of its height up; the box runs 1.6 m back into it.
      const hs = b.d * 0.52;
      const zf = hs * 0.62;
      const yb = y + b.h + 0.35 + rh * 0.38 - 0.15;
      const z = s * (zf - 0.8);
      k.box(1.3, 1.5, 1.6, x, yb + 0.75, z, BLOCK_WALLS[0]);
      k.box(0.7, 0.8, 0.06, x, yb + 0.8, s * (zf + 0.01), GLASS);
      k.pyramid(1.6, 0.6, 1.8, x, yb + 1.5, z, SLATE);
    }
  }
  // Chimney stacks on the ridge.
  for (const sx of [-0.32, 0.32]) {
    k.box(0.9, 1.6, 0.7, sx * b.w, y + b.h + 0.35 + rh * 0.85 + 0.8, 0, BRICK.clone().multiplyScalar(0.8 + h01(b, 11) * 0.3));
    k.box(1.05, 0.16, 0.85, sx * b.w, y + b.h + 0.35 + rh * 0.85 + 1.65, 0, SOOT);
  }
}

/** House / block chimney stack on the roof slope, with a pot. */
function houseChimney(k: Frame, b: Building, y: number): void {
  const rh = houseRoofHeight(b);
  const side = h01(b, 5) < 0.5 ? -1 : 1;
  const cx = side * b.w * 0.28;
  const cz = b.d * 0.16 * (h01(b, 6) < 0.5 ? -1 : 1);
  const halfSpan = (b.d * 1.15) / 2;
  const surf = y + b.h + rh * (1 - Math.abs(cz) / halfSpan);
  const top = y + b.h + rh + 0.9;
  const base = surf - 0.4;
  k.box(0.75, top - base, 0.6, cx, (top + base) / 2, cz, BRICK.clone().multiplyScalar(0.85 + h01(b, 7) * 0.3));
  k.box(0.9, 0.16, 0.75, cx, top, cz, SOOT);
}

/**
 * Settlements from the sim's building list: instanced per part (walls with window bands and
 * doors, tiled gable roofs, flat roofs with parapets), plus one baked "landmark" mesh per tile
 * for one-off shapes (steeples, factory sawtooth roofs and chimneys, tower battlements, house
 * chimneys), grouped in spatial tiles for culling. Returns the group and the factory chimney
 * tops (for smoke).
 */
export interface Settlements {
  readonly group: THREE.Group;
  /** Factory chimney tops (world), for the faint smoke. */
  readonly chimneys: THREE.Vector3[];
  /** Show the detailed landmark variants (with the town props) instead of the plain ones. */
  setDetail(on: boolean): void;
  /**
   * 5.0 authored buildings: hides the 4.x drawing of a kind (null with `?buildings=old`, where
   * the 4.x settlements are built exactly as before).
   */
  readonly legacy: LegacyMask | null;
  /** The 4.x town trees (townProps.ts townTrees), shown with the detail unless hidden. */
  readonly oldTrees: THREE.Group;
  /** Hide the 4.x town trees while the vegetation draws the authored ones. */
  setOldTreesVisible(on: boolean): void;
  /** The 4.x drawing of the props the authored prop kit replaces (townProps.ts townPropRecords). */
  readonly oldProps: THREE.Group;
  /** Hide those 4.x props while the authored prop layers draw. */
  setOldPropsVisible(on: boolean): void;
}

function recordByDefault(): boolean {
  return typeof location !== 'undefined' && buildingArtEnabled(location.search);
}

/** One mesh per tile of 4.x geometry. */
function fillFallback(g: THREE.Group, tiles: ReadonlyMap<string, GeoBuilder>, mat: THREE.Material): void {
  for (const b of tiles.values()) {
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(), mat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    g.add(m);
  }
}

function fallbackGroup(name: string, tiles: ReadonlyMap<string, GeoBuilder>, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  fillFallback(g, tiles, mat);
  return g;
}

/** The 4.x meshes are freed while the authored ones draw, and placed again if they are wanted back (A/B). */
function keepFallback(g: THREE.Group, which: 'trees' | 'props', on: boolean, mat: THREE.Material): void {
  if (!on) {
    for (const m of g.children) (m as THREE.Mesh).geometry.dispose();
    g.clear();
    g.userData.freed = true;
  } else if (g.userData.freed === true) {
    g.userData.freed = false;
    fillFallback(g, fallbackTiles(which), mat);
    releaseFallbackTiles();
  }
}

/**
 * `separateProps` (Phase 1a): `props` are keyed by their own (smaller) tiles and drawn as
 * separate meshes; otherwise they share the 900 m landmark tiles and are merged into them.
 * `record` (5.0 Phase 5): note which instances and landmark vertices draw the AUTHORED_KINDS so
 * the authored buildings can hide them (same triangles and draw calls otherwise).
 */
export function buildSettlements(
  t: Terrain, props: ReadonlyMap<string, GeoBuilder> = new Map(), separateProps = false, record = recordByDefault(),
  trees: ReadonlyMap<string, GeoBuilder> = props.size > 0 ? townTrees().tiles : new Map(),
  propFallback: ReadonlyMap<string, GeoBuilder> = props.size > 0 ? townPropRecords().tiles : new Map(),
): Settlements {
  const legacy = record ? new LegacyMask() : null;
  const g = new THREE.Group();
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const geos: Record<Part, THREE.BufferGeometry> = {
    wall: box, factoryWall: box, plainWall: box, gable: gableRoofGeo(), flat: flatRoofGeo(),
  };
  const mats: Record<Part, THREE.Material> = {
    wall: windowedWallMaterial(false),
    factoryWall: windowedWallMaterial(true),
    plainWall: new THREE.MeshStandardMaterial({ roughness: 0.97 }),
    gable: tiledRoofMaterial(),
    flat: new THREE.MeshStandardMaterial({ roughness: 0.93, vertexColors: true, flatShading: true }),
  };
  const landmarkMat = new THREE.MeshStandardMaterial({ roughness: 0.92, vertexColors: true, flatShading: true });
  const tiles = new Map<string, Tile>();
  const mesh = (geo: THREE.BufferGeometry, out: THREE.Mesh[]): void => {
    const m = new THREE.Mesh(geo, landmarkMat);
    m.castShadow = true;
    m.receiveShadow = true;
    out.push(m);
    g.add(m);
  };
  const chimneys: THREE.Vector3[] = [];
  // 4.x town trees, and the 4.x props the authored kit replaces: their own meshes, shown with the
  // detail while the authored ones do not draw.
  const oldTrees = fallbackGroup('town-trees-4x', trees, landmarkMat);
  const oldProps = fallbackGroup('town-props-4x', propFallback, landmarkMat);
  g.add(oldTrees, oldProps);
  if (props.size > 0) releaseFallbackTiles();
  let treesOn = true;
  let propsOn = true;
  let detailOn = false;
  const syncTrees = (): void => {
    oldTrees.visible = treesOn && detailOn;
    oldProps.visible = propsOn && detailOn;
  };
  const setOldTreesVisible = (on: boolean): void => {
    treesOn = on;
    keepFallback(oldTrees, 'trees', on, landmarkMat);
    syncTrees();
  };
  const setOldPropsVisible = (on: boolean): void => {
    propsOn = on;
    keepFallback(oldProps, 'props', on, landmarkMat);
    syncTrees();
  };
  for (const b of t.buildings) {
    const key = tileKey(b.x, b.z);
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, (tile = { parts: new Map(), marks: new GeoBuilder(), byKind: new Map() }));
    const y = t.heightAt(b.x, b.z) - 0.5;
    const kind = b.kind ?? 'house';
    const tagged = legacy !== null && AUTHORED_KINDS.has(kind);
    partsOf(b, y, kind, (p, it) => {
      let list = tile!.parts.get(p);
      if (!list) tile!.parts.set(p, (list = []));
      list.push(tagged ? { ...it, kind } : it);
    });
    let marks = tile.marks;
    if (tagged) {
      marks = tile.byKind.get(kind) ?? new GeoBuilder();
      tile.byKind.set(kind, marks);
    }
    const k = buildingFrame(marks, b);
    if (kind === 'church') steeple(k, b, y);
    else if (kind === 'factory') {
      factoryTop(k, b, y);
      chimneys.push(k.point(b.w * 0.38, y + b.h * 2.85, b.d * 0.3));
    } else if (kind === 'tower') towerTop(k, b, y);
    else if (kind === 'block') blockTop(k, b, y);
    else if (kind === 'house' && h01(b, 4) < 0.85) houseChimney(k, b, y);
  }
  for (const tile of tiles.values()) {
    for (const [part, items] of tile.parts) {
      const im = new THREE.InstancedMesh(geos[part], mats[part], items.length);
      items.forEach((it, k) => {
        im.setMatrixAt(k, it.m);
        im.setColorAt(k, it.c);
        if (legacy && it.kind) legacy.addInstance(it.kind, im, k);
      });
      im.computeBoundingSphere();
      im.castShadow = true;
      im.receiveShadow = true;
      g.add(im);
    }
  }
  if (separateProps) {
    // Phase 1a: plain landmarks always; the props (900 m-tile merges cost up to ~90k triangles
    // each) as their own finely tiled meshes, so the camera and shadow frusta cull them.
    const propMeshes: THREE.Mesh[] = [];
    for (const tile of tiles.values()) {
      const geo = landmarkGeometry(tile, null, legacy);
      if (geo) mesh(geo, []);
    }
    for (const extra of props.values()) if (!extra.empty) mesh(extra.build(), propMeshes);
    let shown: boolean | null = null;
    const setDetail = (on: boolean): void => {
      detailOn = on;
      syncTrees();
      if (on === shown) return;
      shown = on;
      for (const m of propMeshes) m.visible = on;
    };
    setDetail(false);
    return { group: g, chimneys, setDetail, legacy, oldTrees, setOldTreesVisible, oldProps, setOldPropsVisible };
  }
  // Landmarks per tile in two variants: plain, and plain + town props (one visible at a time).
  const plain: THREE.Mesh[] = [];
  const full: THREE.Mesh[] = [];
  const keys = new Set([...tiles.keys(), ...props.keys()]);
  for (const key of keys) {
    const tile = tiles.get(key);
    const extra = props.get(key);
    const plainGeo = tile ? landmarkGeometry(tile, null, legacy) : null;
    if (plainGeo) mesh(plainGeo, plain);
    if (extra && !extra.empty) mesh(landmarkGeometry(tile, extra, legacy)!, full);
    else if (plainGeo) full.push(plain[plain.length - 1]);
  }
  let detail: boolean | null = null;
  const setDetail = (on: boolean): void => {
    detailOn = on;
    syncTrees();
    if (on === detail) return;
    detail = on;
    for (const m of plain) m.visible = false;
    for (const m of full) m.visible = false;
    for (const m of on ? full : plain) m.visible = true;
  };
  setDetail(false);
  return { group: g, chimneys, setDetail, legacy, oldTrees, setOldTreesVisible, oldProps, setOldPropsVisible };
}

interface Tile {
  readonly parts: Map<Part, Item[]>;
  /** Landmark parts of every kind (all of them unless recording). */
  readonly marks: GeoBuilder;
  /** Recording: landmark parts of the AUTHORED_KINDS, per kind. */
  readonly byKind: Map<string, GeoBuilder>;
}

/**
 * A tile's landmark geometry, optionally with its town props appended. Without `legacy` this is
 * the 4.x build exactly; with it the kinds' parts are merged in order and their ranges recorded.
 */
function landmarkGeometry(tile: Tile | undefined, extra: GeoBuilder | null, legacy: LegacyMask | null): THREE.BufferGeometry | null {
  const parts: [string, GeoBuilder][] = [];
  if (tile && !tile.marks.empty) parts.push(['other', tile.marks]);
  if (tile) for (const [k, b] of tile.byKind) if (!b.empty) parts.push([k, b]);
  if (extra && !extra.empty) parts.push(['other', extra]);
  if (parts.length === 0) return null;
  if (!legacy) {
    if (!extra) return parts[0][1].build();
    return new GeoBuilder().append(tile?.marks ?? new GeoBuilder()).append(extra).build();
  }
  return mergeRecorded(parts.map(([k, b]) => [k, b.build()] as const), legacy);
}
