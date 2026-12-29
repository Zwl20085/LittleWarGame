import * as THREE from 'three';
import { clodGeometries } from './clodShapes';
import type { ClodStuff, DebrisPoint } from './craterDebris';
import { markRange } from '../../gl/uploadRange';

/** Thrown crater debris (the most recent `cap` pieces). */
export const CLODS = {
  cap: 12000,
  /** Drawn from this ppm; the pieces grow in from `fadeFrom` x fromPpm to full size at fromPpm. */
  fromPpm: 9,
  fadeFrom: 0.75,
  winterKeep: 0.3,
  /** Share of the cap per base shape (chunk, sheared, wedge, slab): about the thrown mix. */
  shapeShare: [0.28, 0.2, 0.22, 0.3] as const,
  /**
   * Contact blobs: radius over the piece's half footprint and opacity. Strong on earth ground (clods
   * need it to sit on the soil), weak on paved ground, earth pieces there too (the street look as accepted).
   */
  blobStrong: { k: 2.16, opacity: 0.75 },
  blobWeak: { k: 1.35, opacity: 0.55 },
  blobLift: 0.02,
  /** Pieces sink this share of their height into the ground. */
  sink: 0.12,
} as const;

/**
 * Colours per material (sRGB; the shapes' vertex shade lightens tops, darkens sides and undersides):
 * mid-brown crater soil, pale field stones, paving as buff and cobble grey with a few earth-stained undersides.
 */
export const CLOD_COLORS: Record<ClodStuff, readonly THREE.Color[]> = {
  // Mid-brown crater soil; the dark sides (vertex shade) and the contact blob set it off the ground.
  earth: [new THREE.Color('#7a5f45'), new THREE.Color('#6e5640'), new THREE.Color('#86694c'), new THREE.Color('#735a42'), new THREE.Color('#80644a')],
  stone: [new THREE.Color('#8a8478'), new THREE.Color('#9a9384'), new THREE.Color('#7b766c')],
  paving: [new THREE.Color('#a39a8a'), new THREE.Color('#b3a993'), new THREE.Color('#6f6a62'), new THREE.Color('#7d786f'), new THREE.Color('#9c9587'), new THREE.Color('#5d5247')],
};
const BLOB_COLOR = new THREE.Color(0, 0, 0);

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _a = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * The instance matrix of a piece resting on the ground at height `y` (base shapes sit on y = 0):
 * yawed, then tilted so its top leans toward `tiltDir`; sunk a little, and a tilted piece raised
 * so its low edge stays just under the surface (wedged in, not floating, not buried).
 */
export function clodMatrix(p: DebrisPoint, y: number, hk: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  _q.setFromAxisAngle(UP, p.yaw);
  // Rotating about (dz, 0, -dx) by +tilt turns the up axis toward (dx, 0, dz).
  _qt.setFromAxisAngle(_a.set(Math.sin(p.tiltDir), 0, -Math.cos(p.tiltDir)), p.tilt);
  _q.premultiply(_qt);
  _s.set(p.size * p.sx, p.size * p.sy, p.size * p.sz);
  // The edge that drops can be the short side (wedges and slabs are 0.7-0.75 as deep as wide):
  // lift by a share of the smaller half footprint, so the low edge always stays under the surface.
  const lift = 0.45 * Math.sin(p.tilt) * 0.5 * Math.min(_s.x, _s.z);
  return out.compose(_p.set(p.x, y - CLODS.sink * hk * _s.y + lift, p.z), _q, _s);
}

/** The contact blob under a piece: flat on the ground, a little wider than its footprint. */
export function blobMatrix(p: DebrisPoint, y: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  const r = 0.5 * blobStyle(p).k * p.size * Math.max(p.sx, p.sz) * (1 + Math.sin(p.tilt));
  _q.setFromAxisAngle(UP, p.yaw);
  return out.compose(_p.set(p.x, y + CLODS.blobLift, p.z), _q, _s.set(r, 1, r * 0.8));
}

/** Which contact blob a piece gets (by material). */
export function blobStyle(p: DebrisPoint): { readonly k: number; readonly opacity: number } {
  return p.onPaving ? CLODS.blobWeak : CLODS.blobStrong;
}

/** A soft round blob (canvas; untextured in node tests), black to transparent. */
function blobTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,1)');
  grd.addColorStop(0.5, 'rgba(0,0,0,0.75)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** One base shape's ring buffer of instances, with upload ranges for what changed. */
class Ring {
  readonly mesh: THREE.InstancedMesh;
  private head = 0;
  private live = 0;
  private addFrom = 0;
  private added = 0;

  constructor(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, private readonly colored = true) {
    this.mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, cap));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = colored;
    this.mesh.visible = false;
    if (colored) this.mesh.setColorAt(0, CLOD_COLORS.earth[0]);
  }

  push(m: THREE.Matrix4, c: THREE.Color): void {
    const cap = this.mesh.instanceMatrix.count;
    this.mesh.setMatrixAt(this.head, m);
    if (this.colored) this.mesh.setColorAt(this.head, c);
    if (this.added === 0) this.addFrom = this.head;
    this.added++;
    this.head = (this.head + 1) % cap;
    this.live = Math.min(cap, this.live + 1);
  }

  update(visible: boolean): void {
    this.mesh.count = this.live;
    this.mesh.visible = visible && this.live > 0;
    // Hidden: keep collecting; nothing is drawn, so nothing needs sending (craters land on most
    // frames; marking now would bump the attribute every frame for a mesh three never uploads).
    if (this.added === 0 || !this.mesh.visible) return;
    const cap = this.mesh.instanceMatrix.count;
    const n = Math.min(cap, this.added);
    const from = n === cap ? 0 : this.addFrom;
    const first = Math.min(n, cap - from);
    this.added = 0;
    this.mark(from, first);
    this.mark(0, n - first);
  }

  private mark(start: number, count: number): void {
    markRange(this.mesh.instanceMatrix, start * 16, count * 16);
    if (this.mesh.instanceColor) markRange(this.mesh.instanceColor, start * 3, count * 3);
  }
}

/**
 * Instanced crater debris: one ring-buffered InstancedMesh per base shape plus two of contact
 * blobs (strong / weak; 6 draw calls, only from fromPpm x fadeFrom). Pieces and blobs grow in over the zoom band
 * instead of popping (a vertex scale uniform; no per-frame CPU work beyond setting it). The blob
 * grounds each piece the way units' contact shadows do (no shadow-map pass: the pieces are a
 * texel or two in the sun's shadow map and are not in it).
 */
export class Clods {
  readonly group = new THREE.Group();
  readonly meshes: readonly THREE.InstancedMesh[];
  /** Contact blobs, one per piece: [strong (on earth ground), weak (on paved ground)]. */
  readonly blobMeshes: readonly THREE.InstancedMesh[];
  private readonly rings: Ring[];
  private readonly blobs: Ring[];
  private readonly heightK: readonly number[];
  private readonly fade = { value: 1 };
  /** Share of thrown pieces kept (winter: most lie under the snow that fell back into the crater). */
  private readonly keep: number;

  constructor(cap: number = CLODS.cap, winter = false) {
    this.keep = winter ? CLODS.winterKeep : 1;
    const geos = clodGeometries();
    this.heightK = geos.map((g) => (g.boundingBox as THREE.Box3).max.y);
    const fadeIn = (key: string) => (m: THREE.Material): void => {
      m.onBeforeCompile = (shader) => {
        shader.uniforms.uClodK = this.fade;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uClodK;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed *= uClodK;');
      };
      m.customProgramCacheKey = () => key;
    };
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, flatShading: true, vertexColors: true });
    fadeIn('ground-clods-v3')(mat);
    this.rings = geos.map((g, i) => new Ring(g, mat, Math.ceil(Math.max(1, cap) * CLODS.shapeShare[i])));
    this.meshes = this.rings.map((r) => r.mesh);
    const total = this.meshes.reduce((n, m) => n + m.instanceMatrix.count, 0);
    const map = blobTexture();
    const blobGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.blobs = [CLODS.blobStrong, CLODS.blobWeak].map((style, i) => {
      const bm = new THREE.MeshBasicMaterial({
        color: '#000000', map, transparent: true, opacity: style.opacity, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      fadeIn(`ground-clod-blobs-v2-${i}`)(bm);
      // Pieces on paving are about half at most: the weak ring takes half the cap.
      const ring = new Ring(blobGeo, bm, i === 0 ? total : Math.ceil(total / 2), false);
      ring.mesh.renderOrder = -1;
      return ring;
    });
    this.blobMeshes = this.blobs.map((b) => b.mesh);
    for (const m of [...this.blobMeshes, ...this.meshes]) this.group.add(m);
  }

  /** Total capacity over the shape rings. */
  get capacity(): number {
    return this.meshes.reduce((n, m) => n + m.instanceMatrix.count, 0);
  }

  add(points: readonly DebrisPoint[], heightAt: (x: number, z: number) => number): void {
    for (const p of points) {
      // The kept share is drawn from the piece's own variant (deterministic).
      if (this.keep < 1 && ((p.v * 7.919) % 1) >= this.keep) continue;
      const pal = CLOD_COLORS[p.stuff];
      const ring = this.rings[p.shape];
      const y = heightAt(p.x, p.z);
      ring.push(clodMatrix(p, y, this.heightK[p.shape], _m), pal[Math.floor(p.v * 97) % pal.length]);
      this.blobs[p.onPaving ? 1 : 0].push(blobMatrix(p, y, _m), BLOB_COLOR);
    }
  }

  update(ppm: number, enabled: boolean): void {
    const from = CLODS.fromPpm * CLODS.fadeFrom;
    const k = Math.min(1, Math.max(0, (ppm - from) / (CLODS.fromPpm - from)));
    this.fade.value = k * k * (3 - 2 * k);
    const visible = enabled && ppm > from;
    for (const r of this.rings) r.update(visible);
    for (const b of this.blobs) b.update(visible);
  }

  dispose(): void {
    for (const m of this.meshes) m.geometry.dispose();
    this.blobMeshes[0].geometry.dispose();
    (this.meshes[0].material as THREE.Material).dispose();
    (this.blobMeshes[0].material as THREE.MeshBasicMaterial).map?.dispose();
    for (const m of this.blobMeshes) (m.material as THREE.Material).dispose();
    for (const m of [...this.meshes, ...this.blobMeshes]) m.dispose();
  }
}
