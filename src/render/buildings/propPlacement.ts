import * as THREE from 'three';
import type { PropRecord, PropType } from '../townProps';

/**
 * Town prop records on a grid (5.0 Phase 5, stage 5): cells the prop layers cull and fade as a
 * whole, and the props a ruin or a blast knocks down. Toppling props (posts, fences, carts) fall
 * over; the rest (wells, haystacks, crate stacks) are simply gone. Pure apart from its own state.
 */

/**
 * Prop types that fall over when knocked; the others are removed (a fallen lamp post read as a
 * stray line across the street).
 */
export const TOPPLES: ReadonlySet<PropType> = new Set<PropType>([
  'fence_picket', 'fence_rail', 'gate', 'cart', 'bench', 'laundry', 'stall', 'signpost',
]);

export interface PropCell {
  readonly centre: THREE.Vector3;
  readonly radius: number;
  readonly props: number[];
}

export class PropGrid {
  readonly cells: PropCell[] = [];
  private readonly cellOf: Int32Array;
  private readonly byKey = new Map<string, number>();
  private readonly knocked = new Set<number>();
  private readonly removed = new Set<number>();
  private readonly dirty = new Set<number>();

  constructor(readonly records: readonly PropRecord[], private readonly size = 64) {
    this.cellOf = new Int32Array(records.length);
    const lists = new Map<string, number[]>();
    records.forEach((r, i) => {
      const key = this.key(r.x, r.z);
      const l = lists.get(key);
      if (l) l.push(i);
      else lists.set(key, [i]);
    });
    for (const [key, list] of lists) {
      const box = new THREE.Box3();
      for (const i of list) box.expandByPoint(new THREE.Vector3(records[i].x, records[i].y, records[i].z));
      const centre = box.getCenter(new THREE.Vector3());
      const radius = box.getSize(new THREE.Vector3()).length() / 2 + 4;
      const c = this.cells.length;
      this.byKey.set(key, c);
      for (const i of list) this.cellOf[i] = c;
      this.cells.push({ centre, radius, props: list });
    }
  }

  private key(x: number, z: number): string {
    return `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
  }

  /**
   * Knock down the props within r m of (x, z) not knocked yet; returns their indices. `remove`:
   * they are gone instead of toppled (beside a collapsed building, where toppled props only add
   * triangles to a rubble field).
   */
  knock(x: number, z: number, r: number, remove = false): number[] {
    const out: number[] = [];
    const s = this.size;
    for (let cx = Math.floor((x - r) / s); cx <= Math.floor((x + r) / s); cx++) {
      for (let cz = Math.floor((z - r) / s); cz <= Math.floor((z + r) / s); cz++) {
        const c = this.byKey.get(`${cx},${cz}`);
        if (c === undefined) continue;
        for (const i of this.cells[c].props) {
          const p = this.records[i];
          if (Math.hypot(p.x - x, p.z - z) > r) continue;
          if (remove && !this.removed.has(i)) {
            this.removed.add(i);
            this.dirty.add(c);
          }
          if (this.knocked.has(i)) continue;
          this.knocked.add(i);
          this.dirty.add(c);
          out.push(i);
        }
      }
    }
    return out;
  }

  isRemoved(i: number): boolean {
    return this.removed.has(i);
  }

  isKnocked(i: number): boolean {
    return this.knocked.has(i);
  }

  /** Cells whose props were knocked since the last call (cleared). */
  dirtyCells(): number[] {
    const out = [...this.dirty];
    this.dirty.clear();
    return out;
  }
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/**
 * Instance matrix of a prop: at (x, y, z), turned by yaw about the vertical, stretched by sx
 * along its length and scaled by s. Knocked: toppled on its side across its length (a lamp or
 * fence lies on the ground), or scale 0 when it cannot topple (removed).
 */
export function propMatrix(r: PropRecord, knocked: boolean): number[] {
  if (knocked && !TOPPLES.has(r.type)) return _m.makeScale(0, 0, 0).toArray();
  _e.set(knocked ? Math.PI / 2 - 0.12 : 0, r.yaw, 0, 'YXZ');
  _q.setFromEuler(_e);
  _p.set(r.x, r.y + (knocked ? 0.15 : 0), r.z);
  _s.set(r.sx * r.s, r.s, r.s);
  return _m.compose(_p, _q, _s).toArray();
}

/**
 * Pixels per metre above which props removed beside a ruin are drawn toppled instead (at close
 * zoom they read as debris that belongs to the ruin; further out they only cost triangles).
 */
export const RUIN_PROPS_CLOSE_PPM = 9;

export function ruinPropsShown(ppm: number): boolean {
  return ppm >= RUIN_PROPS_CLOSE_PPM;
}
