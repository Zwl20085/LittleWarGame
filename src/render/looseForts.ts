import type * as THREE from 'three';
import type { Fort } from '../sim/types';
import type { Terrain } from '../sim/terrain';
import type { Effects } from './effects';
import { PontoonView } from './pontoon';

/** The pontoon bridges: one scene object each, kept while the bridge stands. (Buildings: structures.ts.) */
export class LooseForts {
  private readonly pontoonViews = new Map<number, PontoonView>();
  /** Reused per sync (no per-frame Set). */
  private readonly seen = new Set<number>();

  constructor(private readonly scene: THREE.Scene, private readonly terrain: Terrain, private readonly effects: Effects) {}

  sync(forts: readonly Fort[], dt: number): void {
    const seen = this.seen;
    seen.clear();
    for (const f of forts) {
      if (f.hp <= 0 || f.kind !== 'pontoon') continue;
      seen.add(f.id);
      let pv = this.pontoonViews.get(f.id);
      if (!pv) {
        pv = new PontoonView(f, this.terrain);
        this.scene.add(pv.group);
        this.pontoonViews.set(f.id, pv);
      }
      pv.update(f.progress);
      if (pv.building) this.effects.workSite(pv.tip, dt);
    }
    for (const [id, v] of this.pontoonViews) if (!seen.has(id)) { v.dispose(); this.pontoonViews.delete(id); }
  }
}
