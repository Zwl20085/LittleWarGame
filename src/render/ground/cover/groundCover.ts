import * as THREE from 'three';
import { Clods } from './clods';
import { hedgePoints, type CoverPoint, type PlanBytes } from './coverPlace';
import { craterDebris, type DebrisSurface } from './craterDebris';
import { Hedgerows } from './hedgerows';
import { Tufts } from './tufts';
import { BASE_ID, decodeDist } from '../planLayout';

/** What the cover reads from the terrain (kept narrow for testing and reuse). */
export interface CoverTerrain {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Sim ground code at a point (0 open, 1 road, 2 forest, 3 town, 4 mud, 5 water, 6 ford). */
  groundAt(x: number, z: number): number;
  /** True inside a building footprint (no debris lands there). Optional: none when absent. */
  buildingAt?(x: number, z: number): boolean;
}

export interface CoverTier {
  /** Hedgerow bushes drawn. */
  readonly hedges: boolean;
  /** Grass tuft density (0 = none). */
  readonly tufts: number;
  /** Crater clods kept (0 = none). */
  readonly clods: number;
}

const OPEN = 0;
const ROAD = 1;
const TOWN = 3;
const MUD = 4;
const WATER = 5;
const FORD = 6;

/**
 * 5.0 ground cover (first look): instanced hedgerows on the baked hedge lines, grass tufts close
 * in on meadow and verges, clods thrown out of craters. Everything is culled below its zoom band.
 */
export class GroundCover {
  readonly group = new THREE.Group();
  /** The hedge points the hedgerows were placed from (read-only export: the 5.0 vegetation draws them). */
  readonly hedgePoints: readonly CoverPoint[];
  readonly clods: Clods | null;
  readonly tufts: Tufts | null;
  /**
   * Placeholder hedgerows: built only when shown (`showHedges`), since the 5.0 vegetation draws the
   * same hedge points once it loads. Null until then.
   */
  private hedges: Hedgerows | null = null;
  private hedgesShown = false;
  /** Craters (x, z, clear radius) not yet applied to the hedges: replayed when they are next shown. */
  private hedgeCraters: number[] = [];
  private readonly keepHedge: (x: number, z: number) => boolean;
  private readonly winter: boolean;
  private readonly hedgesOn: boolean;

  constructor(
    private readonly t: CoverTerrain,
    private readonly plan: PlanBytes,
    private readonly farm: Float32Array,
    private readonly heightAt: (x: number, z: number) => number,
    tier: CoverTier,
    /** Winter (groundSnow.ts): bare hedges, straw tufts, most clods under the snow. */
    winter = false,
    /** Told the frame's pixels per metre first thing in `update` (the winter ground picks its program). */
    private readonly onZoom: ((ppm: number) => void) | null = null,
    /** Build and show the placeholder hedges now (no 5.0 vegetation, `?veg=old`); else on `showHedges(true)`. */
    hedgesShown = true,
  ) {
    this.keepHedge = (x: number, z: number): boolean => {
      const g = t.groundAt(x, z);
      return g === OPEN || g === MUD;
    };
    this.winter = winter;
    this.hedgesOn = tier.hedges;
    this.hedgePoints = tier.hedges ? hedgePoints(plan, 0x4ed9e) : [];
    this.clods = tier.clods > 0 ? new Clods(tier.clods, winter) : null;
    this.tufts = tier.tufts > 0 ? new Tufts(heightAt, (x, z) => this.tuftDensity(x, z), tier.tufts, winter) : null;
    if (this.clods) this.group.add(this.clods.group);
    if (this.tufts) this.group.add(this.tufts.mesh);
    this.showHedges(hedgesShown);
  }

  /** The placeholder hedgerows, or null while they have never been shown (or the tier has none). */
  get hedgerows(): Hedgerows | null {
    return this.hedges;
  }

  /**
   * Show (build on first use) or hide the placeholder hedges. Hidden, they are detached, never
   * updated, and craters are only recorded; showing them again applies those craters first.
   */
  showHedges(on: boolean): void {
    if (!this.hedgesOn || on === this.hedgesShown) return;
    this.hedgesShown = on;
    if (!on) {
      if (this.hedges) this.group.remove(this.hedges.group);
      return;
    }
    this.hedges ??= new Hedgerows(this.hedgePoints, this.heightAt, this.keepHedge, this.winter);
    const c = this.hedgeCraters;
    for (let i = 0; i < c.length; i += 3) this.hedges.clearNear(c[i], c[i + 1], c[i + 2], this.heightAt);
    this.hedgeCraters = [];
    this.group.add(this.hedges.group);
  }

  /** A crater was stamped (ScarMap.onCrater): throw its clods. */
  crater(x: number, z: number, radius: number, seed: number): void {
    this.clods?.add(craterDebris(x, z, radius, seed, (px, pz) => this.debrisSurface(px, pz)), this.heightAt);
    // The bowl and rim are torn up: no hedge survives there (now, or when the hedges are shown).
    if (!this.hedgesOn) return;
    if (this.hedgesShown && this.hedges) this.hedges.clearNear(x, z, radius * 0.9, this.heightAt);
    else this.hedgeCraters.push(x, z, radius * 0.9);
  }

  update(ppm: number, cx: number, cz: number): void {
    this.onZoom?.(ppm);
    if (this.hedgesShown) this.hedges?.update(ppm, true);
    this.clods?.update(ppm, true);
    this.tufts?.update(ppm, cx, cz);
  }

  /** What thrown debris lands on: paving on roads and town ground, earth elsewhere; nothing on water or in houses. */
  private debrisSurface(x: number, z: number): DebrisSurface {
    const g = this.t.groundAt(x, z);
    if (g === WATER || g === FORD || this.t.buildingAt?.(x, z)) return 'none';
    return g === ROAD || g === TOWN ? 'paved' : 'earth';
  }

  /** Tufts on open meadow and on field verges; none in crops, woods, towns, on roads. */
  private tuftDensity(x: number, z: number): number {
    if (this.t.groundAt(x, z) !== OPEN) return 0;
    const p = this.plan;
    const i = Math.min(p.w - 1, Math.max(0, Math.floor(x / p.texel)));
    const j = Math.min(p.h - 1, Math.max(0, Math.floor(z / p.texel)));
    const o = (j * p.w + i) * 4;
    if (p.data[o] !== BASE_ID + BASE_ID * 16) return 0;
    const fi = Math.min(this.t.nx - 1, Math.round(x / this.t.cell));
    const fj = Math.min(this.t.nz - 1, Math.round(z / this.t.cell));
    const farm = this.farm[fj * this.t.nx + fi];
    if (farm < 0.35) return 1;
    // Farmland: only the verge strip beside the hedges.
    const d = decodeDist(p.data[o + 2]);
    return d > 0 && d < 1.6 ? 0.8 : 0;
  }

  dispose(): void {
    this.hedges?.dispose();
    this.clods?.dispose();
    this.tufts?.dispose();
  }
}
