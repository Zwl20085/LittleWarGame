import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { Fort } from '../sim/types';
import { fieldWorkParts } from './fieldWorkParts';

/** One coil of the shared concertina-wire part (fieldWorkParts.ts wireGeo) is this long (m); rows across the belt (m from its line). */
const COIL_M = 5.2;
const ROWS = [-2.1, 0, 2.1];

/**
 * 6.0 stage C: wire belts (sim/wire.ts, forts of kind `wire`) drawn with the concertina-wire part of the level-4
 * trench art, one instanced mesh for every belt on the map (one draw call). A section shows as many coils as are
 * laid (`progress`); rebuilt only when a section appears, grows by a coil or goes.
 */
export class WireBelts {
  readonly mesh: THREE.InstancedMesh;
  private sig = '';
  private cap = 256;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene, private readonly terrain: Terrain) {
    this.mesh = this.make(this.cap);
  }

  private make(cap: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(fieldWorkParts().wire, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), cap);
    mesh.name = 'wireBelts';
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.scene.add(mesh);
    return mesh;
  }

  /** Coils of a section (along its line), all rows. */
  private static coils(f: Fort): number {
    return Math.max(1, Math.round((f.length ?? 16) / COIL_M));
  }

  sync(forts: readonly Fort[]): void {
    let sig = '';
    let n = 0;
    for (const f of forts) {
      if (f.kind !== 'wire' || f.hp <= 0 || !f.start || !f.end) continue;
      const laid = Math.ceil(WireBelts.coils(f) * ROWS.length * Math.min(1, f.progress));
      sig += `${f.id}:${laid},`;
      n += laid;
    }
    if (sig === this.sig) return;
    this.sig = sig;
    if (n > this.cap) {
      this.scene.remove(this.mesh);
      (this.mesh.material as THREE.Material).dispose();
      this.mesh.dispose();
      this.cap = Math.max(n, this.cap * 2);
      (this as { mesh: THREE.InstancedMesh }).mesh = this.make(this.cap);
    }
    let k = 0;
    for (const f of forts) {
      if (f.kind !== 'wire' || f.hp <= 0 || !f.start || !f.end) continue;
      const a = f.start;
      const b = f.end;
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const ux = (b.x - a.x) / len;
      const uz = (b.z - a.z) / len;
      const coils = WireBelts.coils(f);
      const laid = Math.ceil(coils * ROWS.length * Math.min(1, f.progress));
      this.q.setFromAxisAngle(this.up, -Math.atan2(uz, ux));
      this.s.set(len / coils / COIL_M, 1, 1);
      for (let i = 0; i < laid; i++) {
        const c = Math.floor(i / ROWS.length);
        const row = ROWS[i % ROWS.length];
        const d = ((c + 0.5) / coils) * len;
        const x = a.x + ux * d - uz * row;
        const z = a.z + uz * d + ux * row;
        this.p.set(x, this.terrain.heightAt(x, z), z);
        this.m.compose(this.p, this.q, this.s);
        this.mesh.setMatrixAt(k++, this.m);
      }
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
