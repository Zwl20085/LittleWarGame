import * as THREE from 'three';
import type { V2 } from '../sim/vec';

/** What the mark shows: the group's centre and spread, and the area of its task (a segment with a depth), if it has one. */
export interface GroupMarkSpec { centre: V2; r: number; area: { a: V2; b: V2; depthM: number } | null; color: string }

const LIFT = 4;
const RING_STEPS = 40;
const EDGE_STEP_M = 40;

/**
 * 6.0 battle groups: the map mark of the group the player has selected in the groups panel (ui/groupsPanel.ts) —
 * a ring round its units, the outline of its task area, and a line from one to the other. Plain lines draped over
 * the ground, drawn over everything; rebuilt only when the spec changes.
 */
export class GroupMark {
  readonly group = new THREE.Group();
  private sig = '';
  private readonly mat = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, transparent: true, opacity: 0.9 });

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    this.group.renderOrder = 60;
    this.group.frustumCulled = false;
  }

  private line(pts: readonly V2[], closed: boolean): void {
    const pos: number[] = [];
    const n = pts.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / EDGE_STEP_M));
      for (let k = 0; k < steps; k++) {
        for (const t of [k / steps, (k + 1) / steps]) {
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          pos.push(x, this.heightAt(x, z) + LIFT, z);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const l = new THREE.LineSegments(geo, this.mat);
    l.frustumCulled = false;
    l.renderOrder = 60;
    this.group.add(l);
  }

  set(spec: GroupMarkSpec | null): void {
    const r = (v: V2): string => `${Math.round(v.x / 5)},${Math.round(v.z / 5)}`;
    const sig = spec ? `${r(spec.centre)}|${Math.round(spec.r / 5)}|${spec.area ? `${r(spec.area.a)}|${r(spec.area.b)}|${spec.area.depthM}` : '-'}|${spec.color}` : '';
    if (sig === this.sig) return;
    this.sig = sig;
    for (const c of [...this.group.children]) { (c as THREE.LineSegments).geometry.dispose(); this.group.remove(c); }
    if (!spec) return;
    this.mat.color.set(spec.color);
    const ring: V2[] = [];
    for (let i = 0; i < RING_STEPS; i++) { const a = (i / RING_STEPS) * Math.PI * 2; ring.push({ x: spec.centre.x + Math.cos(a) * spec.r, z: spec.centre.z + Math.sin(a) * spec.r }); }
    this.line(ring, true);
    const ar = spec.area;
    if (!ar) return;
    // the area: the segment a - b widened by half its depth to both sides
    const dx = ar.b.x - ar.a.x;
    const dz = ar.b.z - ar.a.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * ar.depthM * 0.5;
    const nz = (dx / len) * ar.depthM * 0.5;
    this.line([{ x: ar.a.x + nx, z: ar.a.z + nz }, { x: ar.b.x + nx, z: ar.b.z + nz }, { x: ar.b.x - nx, z: ar.b.z - nz }, { x: ar.a.x - nx, z: ar.a.z - nz }], true);
    const mid = { x: (ar.a.x + ar.b.x) / 2, z: (ar.a.z + ar.b.z) / 2 };
    const d = Math.hypot(mid.x - spec.centre.x, mid.z - spec.centre.z);
    if (d > spec.r) this.line([{ x: spec.centre.x + ((mid.x - spec.centre.x) / d) * spec.r, z: spec.centre.z + ((mid.z - spec.centre.z) / d) * spec.r }, mid], false);
  }

  dispose(): void { this.set(null); this.mat.dispose(); }
}
