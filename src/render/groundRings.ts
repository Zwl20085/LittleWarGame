import * as THREE from 'three';

/**
 * Rings laid over the ground, for things in the air that matter below: where a missile will come down, what a recon aircraft sees.
 * One mesh, filled anew each frame that has any.
 */
const MAX = 20;
const SEG = 96;
const LIFT_M = 1.4;

export interface GroundRing { readonly x: number; readonly z: number; readonly r: number; readonly width: number; readonly color: THREE.Color; readonly alpha: number }

export class GroundRings {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly pos = new Float32Array(MAX * (SEG + 1) * 2 * 3);
  private readonly col = new Float32Array(MAX * (SEG + 1) * 2 * 4);

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let n = 0; n < MAX; n++) for (let i = 0; i < SEG; i++) {
      const a = (n * (SEG + 1) + i) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false }));
    this.mesh.name = 'groundRings';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  update(rings: readonly GroundRing[]): void {
    const n = Math.min(MAX, rings.length);
    this.mesh.visible = n > 0;
    if (!n) return;
    let v = 0;
    let c = 0;
    for (let k = 0; k < n; k++) {
      const o = rings[k];
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2;
        for (const r of [o.r - o.width / 2, o.r + o.width / 2]) {
          const x = o.x + Math.cos(a) * r;
          const z = o.z + Math.sin(a) * r;
          this.pos[v++] = x; this.pos[v++] = this.heightAt(x, z) + LIFT_M; this.pos[v++] = z;
          this.col[c++] = o.color.r; this.col[c++] = o.color.g; this.col[c++] = o.color.b; this.col[c++] = o.alpha;
        }
      }
    }
    this.mesh.geometry.setDrawRange(0, n * SEG * 6);
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.color.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
