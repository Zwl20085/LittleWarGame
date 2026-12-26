import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { World } from '../sim/world';
import { linearVeilAlpha, paintVeil, veilDiscs, type VeilInk } from './fogVeil';

/**
 * 5.1 fog-of-war shroud (VISION): a dim veil over the ground everywhere the player's side does not
 * see. Clear discs (fogVeil.veilDiscs): every own unit's observer radius (terrainrules.observerOf:
 * the hill factor, artillery optics, perches and manned works, so a hilltop observer clears a wide
 * circle), the capital watch ring, every held settlement's watch and own observation points.
 * Derived on the main thread from the snapshot mirror and the shared terrain (no snapshot field).
 * Radius only, no line of sight per cell: the units shown inside a disc still obey the sim's LOS
 * (world.visibleTo). Repainted every SHROUD.repaintS of real time into a coarse texture
 * (SHROUD.cellM per texel).
 */
export const SHROUD = {
  cellM: 16,
  /** How much darker the unseen ground reads on screen (fogVeil.linearVeilAlpha), and the colour of the veil. */
  alpha: 0.6,
  color: [10, 14, 22] as const,
  repaintS: 0.25,
  /**
   * Veil height above the ground. Above the house roofs and most tree crowns, so the veiled ground
   * reads as one dark sheet instead of dark gaps between undimmed trees and roofs (the materials of
   * trees and buildings share no uniform hook through which they could read the mask). The disc
   * edges shift by liftM / tan(elevation) on screen (about 14 m at 45°), under one texel's blur.
   */
  liftM: 14,
  maxSegments: 192,
  /** Drawn after the ground's transparent layers (ground cover, water, markers), still depth-tested. */
  renderOrder: 1000,
  /** Owned observation point radius (sim.updateVisibility). */
  observationPointM: 180,
} as const;

const INK: VeilInk = { color: SHROUD.color, alpha: linearVeilAlpha(SHROUD.alpha) };

export class FogShroud {
  readonly mesh: THREE.Mesh;
  private readonly tex: THREE.DataTexture;
  private readonly px: Uint8Array;
  private readonly nx: number;
  private readonly nz: number;
  private since = Infinity;

  constructor(terrain: Terrain) {
    this.nx = Math.ceil(terrain.width / SHROUD.cellM) + 1;
    this.nz = Math.ceil(terrain.depth / SHROUD.cellM) + 1;
    this.px = new Uint8Array(this.nx * this.nz * 4);
    this.tex = new THREE.DataTexture(this.px, this.nx, this.nz, THREE.RGBAFormat);
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearFilter;
    // fog: false: the overview haze would mix the dark veil toward its pale colour (a lighter
    // haze, not a darker ground); the ground under the veil is hazed already.
    const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, toneMapped: false, fog: false });
    this.mesh = new THREE.Mesh(drape(terrain), mat);
    this.mesh.renderOrder = SHROUD.renderOrder;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
  }

  /** Per frame: hidden when fog is off; otherwise repaint the veil every SHROUD.repaintS. */
  update(w: World, playerId: number, fog: boolean, realDt: number): void {
    const on = fog && w.factions[playerId]?.alive !== false;
    this.mesh.visible = on;
    if (!on) return;
    this.since += realDt;
    if (this.since < SHROUD.repaintS) return;
    this.since = 0;
    // (6.0: with a coalition or a pact, what the others see is clear too)
    const eyes = w.factions.filter((e) => e.id === playerId || (e.alive && w.sharesSight(playerId, e.id)));
    paintVeil(this.px, this.nx, this.nz, SHROUD.cellM, eyes.flatMap((e) => veilDiscs(w, e.id, SHROUD.observationPointM)), INK);
    this.tex.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.tex.dispose();
  }
}

/**
 * Ground-following grid over exactly the map (not past the table's edge), uv (0,0) at world (0,0) so
 * texel (i,j) sits at (i, j) × cellM.
 */
function drape(t: Terrain): THREE.BufferGeometry {
  const W = t.width;
  const D = t.depth;
  const sx = Math.min(SHROUD.maxSegments, Math.ceil(W / SHROUD.cellM));
  const sz = Math.min(SHROUD.maxSegments, Math.ceil(D / SHROUD.cellM));
  const pos = new Float32Array((sx + 1) * (sz + 1) * 3);
  const uv = new Float32Array((sx + 1) * (sz + 1) * 2);
  const nxT = Math.ceil(t.width / SHROUD.cellM) + 1;
  const nzT = Math.ceil(t.depth / SHROUD.cellM) + 1;
  let k = 0;
  for (let j = 0; j <= sz; j++) {
    for (let i = 0; i <= sx; i++) {
      const x = (i / sx) * W;
      const z = (j / sz) * D;
      pos[k * 3] = x;
      pos[k * 3 + 1] = t.heightAt(x, z) + SHROUD.liftM;
      pos[k * 3 + 2] = z;
      // Texel centres: texel i covers world i × cellM.
      uv[k * 2] = (x / SHROUD.cellM + 0.5) / nxT;
      uv[k * 2 + 1] = (z / SHROUD.cellM + 0.5) / nzT;
      k++;
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < sz; j++) {
    for (let i = 0; i < sx; i++) {
      const a = j * (sx + 1) + i;
      idx.push(a, a + sx + 1, a + 1, a + 1, a + sx + 1, a + sx + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
