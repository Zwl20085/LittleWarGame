import * as THREE from 'three';
import { hashFinal, hashMix } from '../../fx/rng';

/**
 * Base shapes of thrown crater debris (craterDebris.ts CLOD_SHAPES), flat shaded, non-indexed.
 * Each is normalised to a largest horizontal extent of 1 with its base at y = 0 (the instance
 * matrix scales it to the piece's size and rests it on the ground), at most HEIGHT_K[i] tall.
 */

/** Height / largest horizontal extent of each base shape: low pieces, never balls. */
export const HEIGHT_K = [0.27, 0.26, 0.28, 0.18] as const;
/** Vertex shade by face orientation: up-facing (dry, sunlit top), sides, down-facing. */
export const SHADE = { top: 1.15, side: 0.6, under: 0.35 } as const;

/** Triangles per shape (a test holds them to this). */
export const CLOD_TRIS = [20, 20, 8, 12] as const;

const jitter = (i: number, salt: number): number => (hashFinal(hashMix(hashMix(0x51ed270b, i), salt)) >>> 0) / 4294967296;

/** Recentre (xz), sit on y = 0, scale to unit largest xz extent and `hk` height; flat normals. */
function normalise(g: THREE.BufferGeometry, hk: number): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  geo.deleteAttribute('uv');
  geo.computeBoundingBox();
  const b = geo.boundingBox as THREE.Box3;
  const ext = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
  const h = b.max.y - b.min.y;
  geo.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  geo.scale(1 / ext, hk / h, 1 / ext);
  geo.computeVertexNormals();
  // Light dry tops, shaded sides, dark undersides (multiplies the piece colour).
  const n = geo.getAttribute('normal');
  const col = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) col.fill(SHADE.side + (n.getY(i) > 0 ? SHADE.top - SHADE.side : SHADE.side - SHADE.under) * n.getY(i), i * 3, i * 3 + 3);
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** A lumpy icosahedron: each corner pushed in or out (shared corners move together), optionally sheared. */
function lump(salt: number, shear: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.5, 0);
  const p = g.getAttribute('position');
  const key = (x: number, y: number, z: number): number => Math.round(x * 1000) * 7 + Math.round(y * 1000) * 131 + Math.round(z * 1000) * 1031;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.75 + 0.45 * jitter(key(x, y, z), salt);
    p.setXYZ(i, x * k + shear * y, y * k, z * k);
  }
  return g;
}

/** A wedge: a triangular prism, its ridge off centre, ends cut at a slant. */
function wedge(): THREE.BufferGeometry {
  const v = [
    [-0.5, 0, -0.35], [0.5, 0, -0.35], [0.15, 1, -0.25],
    [-0.45, 0, 0.35], [0.5, 0, 0.3], [0.1, 1, 0.3],
  ];
  const tris = [
    [0, 2, 1], [3, 4, 5], // ends
    [0, 1, 4], [0, 4, 3], // base
    [1, 2, 5], [1, 5, 4], // right face
    [0, 3, 5], [0, 5, 2], // left face
  ];
  const pos = new Float32Array(tris.length * 9);
  tris.forEach((t, n) => t.forEach((vi, c) => pos.set(v[vi], n * 9 + c * 3)));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return g;
}

/** A broken paving slab: a box with an uneven top (its corners at different heights). */
function slab(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 0.75);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) <= 0) continue;
    const c = (p.getX(i) > 0 ? 1 : 0) + (p.getZ(i) > 0 ? 2 : 0);
    p.setY(i, 0.5 - [0, 0.35, 0.15, 0.5][c]);
    // One corner broken off: pull it in.
    if (c === 3) p.setXYZ(i, p.getX(i) * 0.7, p.getY(i), p.getZ(i) * 0.6);
  }
  return g;
}

/** The four base shapes, in CLOD_SHAPES order (chunk, sheared, wedge, slab). */
export function clodGeometries(): THREE.BufferGeometry[] {
  return [normalise(lump(1, 0), HEIGHT_K[0]), normalise(lump(2, 0.45), HEIGHT_K[1]), normalise(wedge(), HEIGHT_K[2]), normalise(slab(), HEIGHT_K[3])];
}
