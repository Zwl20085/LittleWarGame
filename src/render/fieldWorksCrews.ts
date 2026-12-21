import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { Fort } from '../sim/types';
import { vhash } from './formations';
import { InstanceBatch, soldierMaterial, trs } from './instancing';
import { soldierGeometry } from './soldierModels';
import { SOLDIER_SCALE } from './unitModels';

/**
 * 5.1 labour detachments, drawn (they are not units: no pathing, no combat). A work site that is
 * making progress with no engineer of its owner standing at it is being built by the rear's labour
 * (sim: fortplans.labourStep), so a small crew is shown there: two diggers kneeling at the work and
 * one standing hand with a tool, behind the site, in drab fatigues. Reuses the procedural soldier
 * figures (kneeling and engineer poses); dedicated labour art (shovels, wheelbarrow, civilian
 * clothes, a dig animation) is missing — see the 5.1 FIELDWORKS report.
 */

/** A site counts as being worked for this long after its progress last changed (sim s). */
const ACTIVE_S = 7;
/** An engineer of the owner this close means the engineers are doing it (m). */
const ENGINEER_NEAR_M = 22;
/** Crew layout is refreshed at most this often (sim s). */
const REFRESH_S = 0.5;
const FATIGUES = new THREE.Color(0.16, 0.15, 0.12);
const _m = new THREE.Matrix4();

/** Minimal unit view the crews need (sim Unit fits). */
export interface CrewUnitView {
  readonly owner: number;
  readonly hp: number;
  readonly pos: { readonly x: number; readonly z: number };
  readonly def: { readonly id: string };
}

/** Progress measure of a site: construction, upgrade, or repair of a permanent work. */
function siteProgress(f: Fort): number {
  if (f.upgrade) return f.upgrade.progress;
  if (f.permanent && f.progress >= 1) return f.hp / Math.max(1, f.maxHp);
  return f.progress;
}

export class LabourCrews {
  readonly group = new THREE.Group();
  private readonly diggers: InstanceBatch;
  private readonly hands: InstanceBatch;
  private readonly seen = new Map<number, { p: number; at: number }>();
  private lastT = -1e9;
  /** Sites drawn with a crew at the last refresh (tests, profile). */
  active = 0;

  private surface: (x: number, z: number) => number;

  constructor(terrain: Terrain) {
    this.surface = (x, z) => terrain.heightAt(x, z);
    this.group.name = 'fieldWorks:crews';
    const mat = soldierMaterial();
    this.diggers = new InstanceBatch(this.group, soldierGeometry('soldierKneel'), mat, 16, true, true);
    this.hands = new InstanceBatch(this.group, soldierGeometry('soldierEngineer'), mat, 8, true, true);
  }

  /** Rendered-ground height (terrainView.surfaceAt). */
  setSurface(fn: (x: number, z: number) => number): void {
    this.surface = fn;
  }

  update(forts: readonly Fort[], units: Iterable<CrewUnitView> | undefined, time: number): void {
    for (const f of forts) {
      const p = siteProgress(f);
      const s = this.seen.get(f.id);
      if (!s) this.seen.set(f.id, { p, at: -1e9 });
      else if (Math.abs(p - s.p) > 1e-6) {
        s.p = p;
        s.at = time;
      }
    }
    if (Math.abs(time - this.lastT) < REFRESH_S) return;
    this.lastT = time;
    const engineers = units ? [...units].filter((u) => u.hp > 0 && u.def.id === 'engineer') : [];
    this.diggers.begin();
    this.hands.begin();
    this.active = 0;
    const live = new Set<number>();
    for (const f of forts) {
      live.add(f.id);
      const s = this.seen.get(f.id);
      if (!s || f.hp <= 0 || time - s.at > ACTIVE_S || siteProgress(f) >= 1) continue;
      if (engineers.some((u) => u.owner === f.owner && Math.hypot(u.pos.x - f.pos.x, u.pos.z - f.pos.z) < ENGINEER_NEAR_M)) continue;
      this.crew(f);
      this.active++;
    }
    for (const id of [...this.seen.keys()]) if (!live.has(id)) this.seen.delete(id);
    this.diggers.end();
    this.hands.end();
  }

  /** Two diggers at the work face, one hand behind them, on the friendly side of the site. */
  private crew(f: Fort): void {
    const back = f.facing + Math.PI;
    const bx = Math.cos(back);
    const bz = Math.sin(back);
    const ax = -bz;
    const az = bx;
    const put = (b: InstanceBatch, along: number, behind: number, face: number, k: number): void => {
      const j = (vhash(f.id, k, 61) - 0.5) * 0.8;
      const x = f.pos.x + ax * (along + j) + bx * behind;
      const z = f.pos.z + az * (along + j) + bz * behind;
      // Figures face +x: turn them to the work.
      b.push(trs(x, this.surface(x, z), z, 0, -face, 0, SOLDIER_SCALE, SOLDIER_SCALE, SOLDIER_SCALE, _m), FATIGUES);
    };
    // Trench bays: diggers in the cut at the work, the hand beyond the spoil bank; buildings: at the rear.
    const line = !!(f.start && f.end);
    const r = line ? 0.3 : 4.5;
    put(this.diggers, -1.8, r, f.facing, 0);
    put(this.diggers, 1.6, r + 0.3, f.facing + 0.4, 1);
    put(this.hands, 0.2, line ? 6.5 : r + 3, f.facing - 0.3, 2);
  }

  dispose(): void {
    this.diggers.dispose();
    this.hands.dispose();
    this.group.removeFromParent();
  }
}
