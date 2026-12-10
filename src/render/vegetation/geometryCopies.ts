import type * as THREE from 'three';

/**
 * Per-species copies of the level geometries for a second VegField (the town trees). An
 * InstanceLayer keeps its per-instance attributes on its geometry and owns it while alive, so two
 * fields cannot share a geometry; the copies are made once and reused by every rebuild.
 */
export class GeometryCopies {
  private readonly byId = new Map<string, THREE.BufferGeometry[]>();

  of(id: string, levels: readonly THREE.BufferGeometry[]): THREE.BufferGeometry[] {
    let c = this.byId.get(id);
    if (!c) {
      c = levels.map((g) => g.clone());
      this.byId.set(id, c);
    }
    return c;
  }

  dispose(): void {
    for (const list of this.byId.values()) for (const g of list) g.dispose();
    this.byId.clear();
  }
}
