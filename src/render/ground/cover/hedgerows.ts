import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { trs } from '../../instancing';
import type { CoverPoint } from './coverPlace';
import { markRange } from '../../gl/uploadRange';

/** Hedgerow look and level of detail. */
export const HEDGE = {
  /** Spatial tile (m): fine enough to cull close in, coarse enough to keep draw calls low. */
  tile: 300,
  /** Bush clump size (m) at scale 1: width, height. */
  width: 1.4,
  height: 1.2,
  /** Drawn from this ppm; the full count and cast shadows from `fullPpm`, half below it. */
  fromPpm: 1.5,
  fullPpm: 4,
  colors: ['#4f5a32', '#5a6638', '#46512e', '#636b3c', '#56603a', '#6b6a3c', '#4a5530'],
  /** Winter: bare, dark twig masses (brown-grey, a little purple in the hawthorn). */
  winterColors: ['#3e3630', '#47403a', '#362f2b', '#4d4339', '#3f3936', '#544a3f', '#3a332e'],
  stump: '#5b4a36',
  /** Share of blown-away bushes that leave a broken stump. */
  stumpShare: 0.3,
} as const;

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

/** Darker underside: a vertex colour ramp from 0.55 at the bottom to 1 at the top. */
function shaded(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) col.fill(0.55 + 0.45 * Math.min(1, Math.max(0, (pos.getY(i) + 1) / 2)), i * 3, i * 3 + 3);
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.deleteAttribute('uv');
  return geo;
}

/**
 * Bush shapes and a hedgerow tree (trunk + crown), unit sized. Bushes share one 20-triangle
 * mesh (one draw per tile); the three "shapes" are per-instance proportions and tilts, which
 * read as different bushes at hedge scale without tripling the draw calls.
 */
function shapes(): THREE.BufferGeometry[] {
  const bush = shaded(new THREE.IcosahedronGeometry(1, 0));
  const trunk = shaded(new THREE.CylinderGeometry(0.08, 0.12, 2.2, 5).translate(0, -0.2, 0));
  const crown = shaded(new THREE.IcosahedronGeometry(1, 1).scale(1.6, 1.4, 1.6).translate(0, 1.9, 0));
  const tree = mergeGeometries([trunk, crown]) ?? crown;
  return [bush, tree];
}

/** Proportions (x, y, z) and tilt of the three bush shapes. */
const BUSH_SHAPES = [
  { s: [1, 1, 1], tilt: 0 },
  { s: [1.25, 0.75, 1.05], tilt: 0.25 },
  { s: [0.85, 1.2, 0.9], tilt: 0.45 },
] as const;

interface TileMeshes {
  readonly meshes: THREE.InstancedMesh[];
  /** Per mesh, its instances' x, z (for clearing torn-up ground). */
  readonly xz: Float32Array[];
}

/**
 * Instanced hedges along the baked hedge lines: per 300 m tile one bush InstancedMesh (one shared
 * mesh; three shapes as per-instance proportions and tilts) and one hedgerow-tree InstancedMesh.
 * Instances are stored in a hash order, so drawing the first half is an even thinning at mid zoom;
 * shadows are cast only close in (ppm >= 4). Placeholder meshes until the vegetation phase.
 */
export class Hedgerows {
  readonly group = new THREE.Group();
  private readonly geometries = shapes();
  private readonly material = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, flatShading: true, vertexColors: true });
  private readonly tiles = new Map<string, TileMeshes>();
  private level = -1;
  /** Bushes cleared while hidden by zoom: (mesh, index * 2 + stump) pairs, marked for upload when drawn. */
  private pendingBushes: (THREE.InstancedMesh | number)[] = [];

  constructor(points: readonly CoverPoint[], heightAt: (x: number, z: number) => number, keep: (x: number, z: number) => boolean, winter = false) {
    const colors = winter ? HEDGE.winterColors : HEDGE.colors;
    const byTile = new Map<string, CoverPoint[][]>();
    for (const p of points) {
      if (!keep(p.x, p.z)) continue;
      const k = `${Math.floor(p.x / HEDGE.tile)},${Math.floor(p.z / HEDGE.tile)}`;
      let lists = byTile.get(k);
      if (!lists) byTile.set(k, (lists = [[], []]));
      lists[p.kind === 3 ? 1 : 0].push(p);
    }
    for (const [k, lists] of byTile) {
      const tile: TileMeshes = { meshes: [], xz: [] };
      lists.forEach((list, kind) => {
        if (list.length === 0) return;
        const sorted = [...list].sort((a, b) => a.v - b.v);
        const mesh = new THREE.InstancedMesh(this.geometries[kind], this.material, sorted.length);
        const xz = new Float32Array(sorted.length * 2);
        sorted.forEach((p, i) => {
          xz[i * 2] = p.x;
          xz[i * 2 + 1] = p.z;
          mesh.setMatrixAt(i, this.matrixOf(p, kind === 1, heightAt(p.x, p.z)));
          const base = colors[Math.floor(p.v * 97) % colors.length];
          mesh.setColorAt(i, _c.set(base).multiplyScalar(0.8 + 0.4 * ((p.v * 13.7) % 1)));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.receiveShadow = true;
        mesh.userData.full = sorted.length;
        tile.meshes.push(mesh);
        tile.xz.push(xz);
        this.group.add(mesh);
      });
      this.tiles.set(k, tile);
    }
    this.group.visible = false;
  }

  private matrixOf(p: CoverPoint, tree: boolean, y: number): THREE.Matrix4 {
    if (tree) {
      const s = 1.35 * p.scale;
      return trs(p.x, y + 1.8 * s * 0.5, p.z, 0, p.rot, 0, s, s, s, _m);
    }
    const shape = BUSH_SHAPES[Math.min(2, p.kind)];
    const w = HEDGE.width * p.scale * 0.5;
    const h = HEDGE.height * (0.7 + 0.6 * p.v) * p.scale * 0.5;
    return trs(p.x, y + h * shape.s[1] * 0.5, p.z, shape.tilt * (p.v - 0.5), p.rot, shape.tilt * (0.5 - p.v), w * shape.s[0], h * shape.s[1], w * shape.s[2] * (0.8 + 0.4 * p.v), _m);
  }

  /** Instances in all tiles (stats). */
  get count(): number {
    let n = 0;
    for (const t of this.tiles.values()) for (const m of t.meshes) n += m.userData.full as number;
    return n;
  }

  get drawCalls(): number {
    let n = 0;
    for (const t of this.tiles.values()) n += t.meshes.length;
    return n;
  }

  /** A shell landed: bushes within `r` m of (x, z) are blown away; some leave a broken stump. */
  clearNear(x: number, z: number, r: number, heightAt: (x: number, z: number) => number): void {
    for (let tz = Math.floor((z - r) / HEDGE.tile); tz <= Math.floor((z + r) / HEDGE.tile); tz++) {
      for (let tx = Math.floor((x - r) / HEDGE.tile); tx <= Math.floor((x + r) / HEDGE.tile); tx++) {
        const t = this.tiles.get(`${tx},${tz}`);
        if (!t) continue;
        t.meshes.forEach((mesh, m) => {
          const xz = t.xz[m];
          for (let i = 0; i < xz.length / 2; i++) {
            const bx = xz[i * 2], bz = xz[i * 2 + 1];
            if (Math.hypot(bx - x, bz - z) > r) continue;
            const stump = ((bx * 7.31 + bz * 3.17) % 1 + 1) % 1 < HEDGE.stumpShare;
            mesh.setMatrixAt(i, stump ? trs(bx, heightAt(bx, bz) + 0.15, bz, 0.3, bx, 0.2, 0.12, 0.3, 0.12, _m) : ZERO);
            if (stump) mesh.setColorAt(i, _c.set(HEDGE.stump));
            // Upload just this bush (instances are in hash order, so a crater's hits are scattered);
            // while the hedges are hidden by zoom, only when they are next drawn.
            if (this.group.visible) this.markBush(mesh, i, stump);
            else this.pendingBushes.push(mesh, i * 2 + (stump ? 1 : 0));
            xz[i * 2] = 1e9;
          }
        });
      }
    }
  }

  private markBush(mesh: THREE.InstancedMesh, i: number, stump: boolean): void {
    markRange(mesh.instanceMatrix, i * 16, 16);
    if (stump && mesh.instanceColor) markRange(mesh.instanceColor, i * 3, 3);
  }

  /** Level of detail by pixels per metre: hidden, half without shadows, or full with shadows. */
  update(ppm: number, enabled: boolean): void {
    const level = !enabled || ppm < HEDGE.fromPpm ? 0 : ppm < HEDGE.fullPpm ? 1 : 2;
    if (level > 0 && this.pendingBushes.length > 0) {
      const p = this.pendingBushes;
      for (let k = 0; k < p.length; k += 2) this.markBush(p[k] as THREE.InstancedMesh, (p[k + 1] as number) >> 1, ((p[k + 1] as number) & 1) === 1);
      this.pendingBushes = [];
    }
    if (level === this.level) return;
    this.level = level;
    this.group.visible = level > 0;
    for (const t of this.tiles.values()) {
      for (const m of t.meshes) {
        m.count = level === 2 ? (m.userData.full as number) : Math.ceil((m.userData.full as number) / 2);
        m.castShadow = level === 2;
      }
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
    for (const t of this.tiles.values()) for (const m of t.meshes) m.dispose();
  }
}
