import * as THREE from 'three';
import { trs } from '../../instancing';
import { tuftPoints } from './coverPlace';
import { markRange } from '../../gl/uploadRange';

/** Grass tufts close in: rebuilt around the camera in square cells when it moves a cell. */
export const TUFTS = { cell: 16, radiusCells: 6, fromPpm: 4, fullPpm: 7, cap: 24000, seed: 0x7f4a } as const;

/** 6.0: clumps grow out of the ground between `fromPpm` and `fullPpm` (5.0 switched them on at once). */
export function tuftGrow(ppm: number): number {
  const t = Math.min(1, Math.max(0, (ppm - TUFTS.fromPpm) / (TUFTS.fullPpm - TUFTS.fromPpm)));
  return t * t * (3 - 2 * t);
}

const COLORS = [new THREE.Color('#6d7440'), new THREE.Color('#7b7d47'), new THREE.Color('#5e6a37'), new THREE.Color('#8a8650')];
/** Winter: dead straw tufts poking through the snow (bleached tips, darker stems from the vertex ramp). */
const WINTER_COLORS = [new THREE.Color('#9c8658'), new THREE.Color('#8a754c'), new THREE.Color('#ad9867'), new THREE.Color('#7a6a4a')];
const _m = new THREE.Matrix4();

/**
 * Low-poly grass clumps on meadow and verges (`density(x, z)` 0..1 says where), growing in from
 * `TUFTS.fromPpm` (a uniform scale about the clump's foot) and thinned out by tier. One instanced mesh, refilled only when the camera crosses a cell.
 */
export class Tufts {
  readonly mesh: THREE.InstancedMesh;
  private cellX = NaN;
  private cellZ = NaN;
  private shown = false;
  private readonly grow = { value: 1 };

  private readonly colors: readonly THREE.Color[];

  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly density: (x: number, z: number) => number, private readonly tierDensity: number, winter = false) {
    this.colors = winter ? WINTER_COLORS : COLORS;
    const geo = new THREE.ConeGeometry(0.45, 0.6, 5, 1, true).toNonIndexed();
    geo.translate(0, 0.25, 0);
    // Dark, shaded base and lighter, sunlit tips: the clump reads against the grass texture.
    const pos = geo.getAttribute('position');
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) col.fill(0.5 + 0.7 * Math.min(1, Math.max(0, (pos.getY(i) + 0.05) / 0.6)), i * 3, i * 3 + 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, flatShading: true, side: THREE.DoubleSide, vertexColors: true });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTuftK = this.grow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTuftK;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed *= uTuftK;');
    };
    mat.customProgramCacheKey = () => 'ground-tufts';
    this.mesh = new THREE.InstancedMesh(geo, mat, TUFTS.cap);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
    this.mesh.setColorAt(0, COLORS[0]);
  }

  update(ppm: number, cx: number, cz: number): void {
    const on = this.tierDensity > 0 && ppm > TUFTS.fromPpm;
    this.mesh.visible = on;
    this.grow.value = tuftGrow(ppm);
    if (!on) {
      this.shown = false;
      return;
    }
    const ix = Math.floor(cx / TUFTS.cell);
    const iz = Math.floor(cz / TUFTS.cell);
    if (this.shown && ix === this.cellX && iz === this.cellZ) return;
    this.shown = true;
    this.cellX = ix;
    this.cellZ = iz;
    this.refill(ix, iz);
  }

  private refill(ix: number, iz: number): void {
    let n = 0;
    const R = TUFTS.radiusCells;
    for (let j = iz - R; j <= iz + R && n < TUFTS.cap; j++) {
      for (let i = ix - R; i <= ix + R && n < TUFTS.cap; i++) {
        const d = this.density((i + 0.5) * TUFTS.cell, (j + 0.5) * TUFTS.cell) * this.tierDensity;
        if (d <= 0) continue;
        for (const p of tuftPoints(i, j, TUFTS.cell, d, TUFTS.seed)) {
          if (n >= TUFTS.cap) break;
          if (this.density(p.x, p.z) <= 0.05) continue;
          this.mesh.setMatrixAt(n, trs(p.x, this.heightAt(p.x, p.z) - 0.05, p.z, 0, p.rot, 0, p.scale, p.scale * (0.7 + 0.6 * p.v), p.scale, _m));
          this.mesh.setColorAt(n, this.colors[Math.floor(p.v * 16) % this.colors.length]);
          n++;
        }
      }
    }
    this.mesh.count = n;
    // Only the `n` drawn instances (the 24000 cap is mostly unused away from open meadow).
    markRange(this.mesh.instanceMatrix, 0, n * 16);
    if (this.mesh.instanceColor) markRange(this.mesh.instanceColor, 0, n * 3);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
