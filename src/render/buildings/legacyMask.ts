import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Hides the 4.x procedural drawing of one building kind without rebuilding it (5.0 Phase 5).
 * The 4.x settlements are instanced per tile and part, plus merged per-tile "landmark" meshes;
 * with the authored buildings on, settlements.ts records which instances and which vertex ranges
 * belong to each kind. Hiding a kind compacts the instanced meshes to the instances still shown
 * (a mesh left with none is not drawn) and collapses the kind's landmark vertices to a point,
 * trimming the draw range when the hidden vertices are the tail (recorded kinds come last, so
 * with every authored kind hidden nothing of them is drawn); showing restores both. So a kind
 * whose assets fail stays on the 4.x drawing, and the same-session A/B can switch.
 */
interface MeshRecord {
  /** Kind of each instance slot (null: a kind the mask never hides). */
  readonly kinds: (string | null)[];
  /** Full matrices and colours as built (captured on the first change). */
  mats: Float32Array | null;
  cols: Float32Array | null;
  readonly total: number;
}

interface RangeRecord {
  readonly geo: THREE.BufferGeometry;
  readonly start: number;
  readonly count: number;
  readonly saved: Float32Array;
}

export class LegacyMask {
  private readonly meshes = new Map<THREE.InstancedMesh, MeshRecord>();
  private readonly ranges = new Map<string, RangeRecord[]>();
  private readonly geoRanges = new Map<THREE.BufferGeometry, { kind: string; start: number; count: number }[]>();
  private readonly hiddenKinds = new Set<string>();

  addInstance(kind: string, mesh: THREE.InstancedMesh, index: number): void {
    let rec = this.meshes.get(mesh);
    if (!rec) this.meshes.set(mesh, (rec = { kinds: new Array<string | null>(mesh.count).fill(null), mats: null, cols: null, total: mesh.count }));
    rec.kinds[index] = kind;
  }

  /** Vertices [start, start + count) of `geo` belong to `kind`. */
  addRange(kind: string, geo: THREE.BufferGeometry, start: number, count: number): void {
    if (count <= 0) return;
    const attr = geo.getAttribute('position') as THREE.BufferAttribute;
    let list = this.ranges.get(kind);
    if (!list) this.ranges.set(kind, (list = []));
    list.push({ geo, start, count, saved: (attr.array as Float32Array).slice(start * 3, (start + count) * 3) });
    let g = this.geoRanges.get(geo);
    if (!g) this.geoRanges.set(geo, (g = []));
    g.push({ kind, start, count });
  }

  isHidden(kind: string): boolean {
    return this.hiddenKinds.has(kind);
  }

  setHidden(kind: string, hidden: boolean): void {
    if (this.hiddenKinds.has(kind) === hidden) return;
    if (hidden) this.hiddenKinds.add(kind);
    else this.hiddenKinds.delete(kind);
    const touched = new Set<THREE.BufferGeometry>();
    for (const r of this.ranges.get(kind) ?? []) {
      const attr = r.geo.getAttribute('position') as THREE.BufferAttribute;
      const a = attr.array as Float32Array;
      if (hidden) for (let i = 0; i < r.count; i++) a.set([r.saved[0], r.saved[1], r.saved[2]], (r.start + i) * 3);
      else a.set(r.saved, r.start * 3);
      attr.needsUpdate = true;
      touched.add(r.geo);
    }
    for (const geo of touched) this.trim(geo);
    for (const [mesh, rec] of this.meshes) if (rec.kinds.includes(kind)) this.compact(mesh, rec);
  }

  /** Draw only up to the last vertex that is not hidden. */
  private trim(geo: THREE.BufferGeometry): void {
    const total = geo.getAttribute('position').count;
    let end = total;
    const list = [...(this.geoRanges.get(geo) ?? [])].sort((a, b) => b.start - a.start);
    for (const r of list) {
      if (r.start + r.count !== end || !this.hiddenKinds.has(r.kind)) break;
      end = r.start;
    }
    geo.setDrawRange(0, end === total ? Infinity : end);
  }

  private compact(mesh: THREE.InstancedMesh, rec: MeshRecord): void {
    rec.mats ??= (mesh.instanceMatrix.array as Float32Array).slice(0, rec.total * 16);
    if (rec.cols === null && mesh.instanceColor) rec.cols = (mesh.instanceColor.array as Float32Array).slice(0, rec.total * 3);
    const m = mesh.instanceMatrix.array as Float32Array;
    const c = mesh.instanceColor ? (mesh.instanceColor.array as Float32Array) : null;
    let n = 0;
    for (let i = 0; i < rec.total; i++) {
      const k = rec.kinds[i];
      if (k !== null && this.hiddenKinds.has(k)) continue;
      m.set(rec.mats.subarray(i * 16, i * 16 + 16), n * 16);
      if (c && rec.cols) c.set(rec.cols.subarray(i * 3, i * 3 + 3), n * 3);
      n++;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

/**
 * Merge per-kind landmark builders' geometries in a fixed order and record each kind's vertex
 * range (geometries must share one attribute layout, as GeoBuilder output does).
 */
export function mergeRecorded(parts: readonly (readonly [string, THREE.BufferGeometry])[], mask: LegacyMask): THREE.BufferGeometry {
  const merged = mergeGeometries(parts.map((p) => p[1]), false);
  if (!merged) throw new Error('legacy landmark merge failed (attribute layouts differ)');
  let start = 0;
  for (const [kind, g] of parts) {
    const n = g.getAttribute('position').count;
    if (kind !== 'other') mask.addRange(kind, merged, start, n);
    start += n;
  }
  for (const [, g] of parts) g.dispose();
  return merged;
}
