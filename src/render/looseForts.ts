import type * as THREE from 'three';
import type { Fort } from '../sim/types';
import type { Terrain } from '../sim/terrain';
import type { Effects } from './effects';
import { fortModel } from './models';
import { PontoonView } from './pontoon';
import { WireBelts } from './wireBelts';

/**
 * The fort pieces no batched view draws (moved from renderer.ts syncForts): pontoon bridges and
 * the 4.x field cover / bunker models, one scene object per fort, kept while the fort stands.
 */
export class LooseForts {
  private readonly fortViews = new Map<number, THREE.Group>();
  private readonly pontoonViews = new Map<number, PontoonView>();
  /** Reused per sync (no per-frame Set). */
  private readonly seen = new Set<number>();

  /** 6.0 stage C: wire belts (one instanced mesh; wireBelts.ts). */
  private readonly wire: WireBelts;

  constructor(private readonly scene: THREE.Scene, private readonly terrain: Terrain, private readonly effects: Effects) {
    this.wire = new WireBelts(scene, terrain);
  }

  /** `drawnElsewhere`: kinds a batched view draws (line works, structure kinds, fort art). */
  sync(forts: readonly Fort[], dt: number, drawnElsewhere: (f: Fort) => boolean): void {
    const seen = this.seen;
    seen.clear();
    for (const f of forts) {
      if (f.hp <= 0 || f.kind === 'wire' || drawnElsewhere(f)) continue;
      seen.add(f.id);
      if (f.kind === 'pontoon') this.pontoon(f, dt);
      else this.model(f);
    }
    this.wire.sync(forts);
    for (const [id, v] of this.fortViews) if (!seen.has(id)) { this.scene.remove(v); this.fortViews.delete(id); }
    for (const [id, v] of this.pontoonViews) if (!seen.has(id)) { v.dispose(); this.pontoonViews.delete(id); }
  }

  private pontoon(f: Fort, dt: number): void {
    let pv = this.pontoonViews.get(f.id);
    if (!pv) {
      pv = new PontoonView(f, this.terrain);
      this.scene.add(pv.group);
      this.pontoonViews.set(f.id, pv);
    }
    pv.update(f.progress);
    if (pv.building) this.effects.workSite(pv.tip, dt);
  }

  private model(f: Fort): void {
    let v = this.fortViews.get(f.id);
    if (!v) {
      v = fortModel(f.kind === 'field_cover' ? 'field_cover' : 'mg_bunker'); // pillbox / bunker: StructureViews
      v.position.set(f.pos.x, this.terrain.heightAt(f.pos.x, f.pos.z), f.pos.z);
      v.rotation.y = -f.facing;
      v.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
      this.scene.add(v);
      this.fortViews.set(f.id, v);
    }
    v.scale.set(1, Math.max(0.15, f.progress), 1);
  }
}
