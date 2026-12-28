import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ShoreProp } from './shoreProps';
import { WaterClock } from './waterClock';

/**
 * Reed clumps and bank stones (water stage 2): instanced meshes, one per 512 m tile and kind so
 * the camera culls them by tile; reeds sway in the wind (vertex shader), nothing casts a shadow.
 * Shown from SHORE_VIEW.*Ppm pixels per metre, with few broad blades and coarse stones under nearPpm; the medium tier draws half the reeds, low none.
 */
export const SHORE_VIEW = { tile: 512, reedPpm: 3, stonePpm: 3, nearPpm: 10 } as const;

function rnd(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Winter reeds: dead straw (no green), thinner blades, many leaning far or snapped over. */
const WINTER_REED = { width: 0.6, lean: [0.45, 0.9], broken: 0.4, base: [0.2, 0.16, 0.1], mid: [0.42, 0.34, 0.2], tip: [0.6, 0.52, 0.34] } as const;

/**
 * One reed clump (about 1.6 m): tapered, bending blades shading from dark base to straw tips, a few
 * seed heads. `winter`: the dead stand (WINTER_REED); the summer clump is unchanged. `far`: straight
 * blades of two triangles, broader to keep the cover, no seed heads (a clump of some 15 pixels).
 */
export function reedClumpGeometry(blades = 12, seed = 7, winter = false, far = false): THREE.BufferGeometry {
  const r = rnd(seed);
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const W = WINTER_REED;
  const base = winter ? new THREE.Color(...W.base) : new THREE.Color(0.11, 0.12, 0.05);
  const mid = winter ? new THREE.Color(...W.mid) : new THREE.Color(0.26, 0.3, 0.12);
  const tip = winter ? new THREE.Color(...W.tip) : new THREE.Color(0.52, 0.47, 0.27);
  const c = new THREE.Color();
  const push = (x: number, y: number, z: number, k: number): void => {
    pos.push(x, y, z);
    c.copy(base).lerp(mid, Math.min(1, k * 1.6)).lerp(tip, Math.max(0, k - 0.55) * 2.2);
    col.push(c.r, c.g, c.b);
  };
  for (let b = 0; b < blades; b++) {
    const a = r() * Math.PI * 2;
    const lean0 = 0.15 + r() * 0.45;
    const h = 1.2 + r() * 0.9;
    const w = (0.035 + r() * 0.025) * (winter ? W.width : 1) * (far ? 2.4 : 1);
    // Winter: leaning further, and some stems snapped so their top half hangs down.
    const lean = winter ? W.lean[0] + (lean0 - 0.15) / 0.45 * (W.lean[1] - W.lean[0]) : lean0;
    const snapped = winter && r() < W.broken;
    const ox = (r() - 0.5) * 0.35;
    const oz = (r() - 0.5) * 0.35;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    // Across-blade direction (the blade faces the lean).
    const sx = -dz;
    const sz = dx;
    const v0 = pos.length / 3;
    const segs = far ? 1 : 2;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const bend = lean * t * t * h;
      const ww = w * (1 - t * 0.9);
      let x = ox + dx * bend;
      let z = oz + dz * bend;
      let y = h * t * (1 - 0.15 * lean * t);
      if (snapped && s === segs) {
        // The top half folded over at the middle node, hanging toward the ground.
        const yk = h * 0.5 * (1 - 0.075 * lean);
        const xk = ox + dx * lean * 0.25 * h;
        const zk = oz + dz * lean * 0.25 * h;
        x = xk + dx * h * 0.35;
        z = zk + dz * h * 0.35;
        y = Math.max(0.15, yk - h * 0.35);
      }
      push(x - sx * ww, y, z - sz * ww, t);
      push(x + sx * ww, y, z + sz * ww, t);
    }
    for (let s = 0; s < segs; s++) {
      const i = v0 + s * 2;
      idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    }
  }
  // Seed heads: a short dark brown spindle near the top of three stems.
  for (let k = 0; k < (far ? 0 : 3); k++) {
    const x = (r() - 0.5) * 0.3;
    const z = (r() - 0.5) * 0.3;
    const y0 = 1.3 + r() * 0.4;
    const v0 = pos.length / 3;
    const hw = 0.035;
    const pts: [number, number, number][] = [[x - hw, y0, z], [x + hw, y0, z], [x, y0, z - hw], [x, y0, z + hw]];
    for (const [px, py, pz] of pts) {
      const yy = winter ? py * 0.8 : py;
      pos.push(px, yy, pz, px, yy + 0.28, pz);
      if (winter) col.push(0.17, 0.12, 0.08, 0.2, 0.14, 0.09);
      else col.push(0.2, 0.11, 0.05, 0.22, 0.12, 0.05);
    }
    for (const [a, b] of [[0, 1], [2, 3]]) {
      const i = v0 + a * 2;
      const j = v0 + b * 2;
      idx.push(i, j, i + 1, j, j + 1, i + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A river-worn rock (unit size): a subdivided icosahedron pushed in and out by low-frequency
 * noise (lumps and a flatter, broken face), squashed and sunk at its base, shared normals for
 * rounded shading, mottled grey-brown with a darker damp underside.
 */
export function stoneGeometry(seed = 3, detail = 1): THREE.BufferGeometry {
  const r = rnd(seed);
  const ico = new THREE.IcosahedronGeometry(0.5, detail);
  ico.deleteAttribute('normal');
  ico.deleteAttribute('uv');
  const g = mergeVertices(ico);
  const p = g.getAttribute('position');
  // A few random lobes and one flat fracture plane.
  const lobes = Array.from({ length: 5 }, () => {
    const v = new THREE.Vector3(r() - 0.5, (r() - 0.5) * 0.6, r() - 0.5).normalize();
    return { v, k: 0.1 + r() * 0.18 };
  });
  const cut = new THREE.Vector3(r() - 0.5, 0.25, r() - 0.5).normalize();
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    let rad = 0.5;
    for (const l of lobes) rad += l.k * Math.max(0, v.dot(l.v)) ** 3;
    rad *= 0.92 + 0.08 * Math.sin(v.x * 7.1 + v.z * 5.3) * Math.cos(v.y * 6.7);
    v.multiplyScalar(rad);
    // Fracture face: flatten everything beyond a plane.
    const d = v.dot(cut) - 0.34;
    if (d > 0) v.addScaledVector(cut, -d * 0.85);
    v.set(v.x * 1.15, v.y * 0.62 - 0.04, v.z);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const mott = 0.85 + 0.3 * (0.5 + 0.5 * Math.sin(p.getX(i) * 13.0 + p.getZ(i) * 9.0) * Math.cos(p.getY(i) * 11.0));
    const damp = 0.65 + 0.35 * Math.min(1, Math.max(0, (y + 0.15) / 0.35));
    const k = mott * damp;
    col.set([0.2 * k, 0.19 * k, 0.165 * k], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const SWAY = /* glsl */ `
#include <begin_vertex>
{
  vec2 iw = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
  float k = max(position.y, 0.0);
  float ph = uWindTime * 1.6 + iw.x * 0.37 + iw.y * 0.23;
  transformed.x += (sin(ph) * 0.07 + sin(ph * 2.3) * 0.025) * k * k;
  transformed.z += cos(ph * 0.8) * 0.05 * k * k;
}
`;

interface Tile { reeds: ShoreProp[]; stones: ShoreProp[] }

export class ShorePropsView {
  readonly group = new THREE.Group();
  private readonly reedMeshes: THREE.InstancedMesh[] = [];
  private readonly stoneMeshes: THREE.InstancedMesh[] = [];
  /** [near, far] shapes; the tiles' instances are the same for both. */
  private readonly reedGeos: readonly THREE.BufferGeometry[];
  private readonly stoneGeos: readonly THREE.BufferGeometry[];
  /** Reed sway clock (uWindTime), pinned with the water's (setTime). */
  private readonly clock = new WaterClock();
  private readonly wind = this.clock.uniform;
  private tier = 0;
  readonly counts: { reeds: number; stones: number };

  /** `winter` (`?season=winter`, the water's season): dead straw reeds. */
  constructor(reeds: readonly ShoreProp[], stones: readonly ShoreProp[], winter = false) {
    this.group.name = 'shore-props';
    this.counts = { reeds: reeds.length, stones: stones.length };
    const tiles = new Map<string, Tile>();
    const tileOf = (p: ShoreProp): Tile => {
      const key = `${Math.floor(p.x / SHORE_VIEW.tile)},${Math.floor(p.z / SHORE_VIEW.tile)}`;
      let t = tiles.get(key);
      if (!t) tiles.set(key, (t = { reeds: [], stones: [] }));
      return t;
    };
    for (const p of reeds) tileOf(p).reeds.push(p);
    for (const p of stones) tileOf(p).stones.push(p);
    this.reedGeos = [reedClumpGeometry(12, 7, winter), reedClumpGeometry(5, 7, winter, true)];
    const reedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide });
    reedMat.onBeforeCompile = (sh) => {
      sh.uniforms.uWindTime = this.wind;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWindTime;').replace('#include <begin_vertex>', SWAY);
    };
    reedMat.customProgramCacheKey = () => 'water-reeds';
    this.stoneGeos = [stoneGeometry(), stoneGeometry(3, 0)];
    const stoneMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 });
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const s = new THREE.Vector3();
    const c = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    const fill = (geo: THREE.BufferGeometry, mat: THREE.Material, list: ShoreProp[], tint: (p: ShoreProp) => THREE.Color, flat: number): THREE.InstancedMesh => {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((p, k) => {
        q.setFromAxisAngle(up, p.rot);
        m.compose(v.set(p.x, p.y, p.z), q, s.set(p.s, p.s * flat, p.s));
        im.setMatrixAt(k, m);
        im.setColorAt(k, tint(p));
      });
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.receiveShadow = true;
      im.castShadow = false;
      return im;
    };
    for (const t of tiles.values()) {
      // Random order: the medium tier's first half of each tile is an even thinning.
      t.reeds.sort((a, b) => a.v - b.v);
      if (t.reeds.length) {
        const tint = winter ? (p: ShoreProp) => c.setRGB(0.85 + 0.3 * p.v, 0.83 + 0.27 * p.v, 0.8 + 0.25 * p.v) : (p: ShoreProp) => c.setRGB(0.85 + 0.3 * p.v, 0.9 + 0.2 * p.v, 0.8 + 0.25 * (1 - p.v));
        const im = fill(this.reedGeos[0], reedMat, t.reeds, tint, 1);
        this.reedMeshes.push(im);
        this.group.add(im);
      }
      if (t.stones.length) {
        const im = fill(this.stoneGeos[0], stoneMat, t.stones, (p) => c.setRGB(0.8 + 0.35 * p.v, 0.78 + 0.3 * p.v, 0.74 + 0.3 * p.v), 1);
        this.stoneMeshes.push(im);
        this.group.add(im);
      }
    }
  }

  /** Quality tier (0 high, 1 medium: half the reeds, 2 low: none). */
  setTier(tier: number): void {
    if (tier === this.tier) return;
    this.tier = tier;
    for (const im of this.reedMeshes) {
      const n = im.instanceMatrix.count;
      im.count = tier === 0 ? n : tier === 1 ? Math.ceil(n / 2) : 0;
    }
  }

  /** Pin the reed sway to `t` s (captures), or resume from it with `null` (waterClock.ts). */
  setTime(t: number | null): void {
    this.clock.set(t);
  }

  /** Current sway time (s), for tests and captures. */
  get time(): number {
    return this.wind.value;
  }

  update(dt: number, ppm: number): void {
    this.clock.advance(dt);
    const reeds = ppm >= SHORE_VIEW.reedPpm && this.tier < 2;
    const stones = ppm >= SHORE_VIEW.stonePpm;
    const lod = ppm >= SHORE_VIEW.nearPpm ? 0 : 1;
    for (const im of this.reedMeshes) { im.visible = reeds; im.geometry = this.reedGeos[lod]; }
    for (const im of this.stoneMeshes) { im.visible = stones; im.geometry = this.stoneGeos[lod]; }
  }

  setVisible(on: boolean): void {
    this.group.visible = on;
  }
}
