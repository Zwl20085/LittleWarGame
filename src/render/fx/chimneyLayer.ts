import { layerZoom } from './chimneyLooks';
import { CHIMNEY_SMOKE, ChimneySmoke, chimneysOff, type ChimneySource, type ChimneyView } from './chimneySmoke';
import type { FxSystem, SmokeLayer } from './fxSystem';
import type { Vec3 } from './motion';

/** Live slots are reserved in steps of this many (fewer limit changes while the list changes). */
const SLOT_STEP = 64;
/** Share of the pool the medium tier may use. */
const MEDIUM_POOL = 0.5;

/**
 * The chimney smoke on the GPU: the emitter (chimneySmoke.ts) writing into its own smoke layer
 * of FxSystem (one draw call, hidden whenever the emitter is off). The pool's live range follows
 * what the current chimneys need (half the pool at most on the medium tier), so the draw covers
 * only that many instances. FxRouter owns one.
 */
export class ChimneyLayer {
  readonly smoke: ChimneySmoke;
  readonly layer: SmokeLayer;
  /** Pots of the buildings at full detail (the renderer points it at BuildingArt; null: none). */
  source: ChimneySource | null = null;
  /** `?chimneys=off`: no house chimney smoke (A/B perf runs; switchable at runtime). */
  enabled = typeof location === 'undefined' || !chimneysOff(location.search);
  private slots = -1;
  private tier = 0;
  private readonly z = { size: 1, alpha: 1 };

  constructor(sys: FxSystem) {
    const layer = sys.addSmokeLayer('chimney', CHIMNEY_SMOKE.poolCap);
    this.layer = layer;
    this.smoke = new ChimneySmoke({
      spawn: (r) => layer.pool.spawn('chimney', r, sys.now),
      clear: () => layer.pool.clear(),
      reserve: (n) => this.reserve(n),
    }, sys.u.uWind.value as Vec3);
  }

  /** Before FxSystem.update (which uploads and draws the layer). `fxOn` false = `?fx=off`. */
  update(fxOn: boolean, v: ChimneyView): void {
    this.tier = v.tier;
    this.smoke.update(fxOn && this.enabled ? this.source : null, v);
    this.layer.shown = this.smoke.shown;
    layerZoom(v.ppm, this.z);
    this.layer.zoom.size.value = this.z.size;
    this.layer.zoom.alpha.value = this.z.alpha;
  }

  /** Size the pool's live range to what the chimneys need (half the pool at most on medium). */
  private reserve(need: number): void {
    const cap = CHIMNEY_SMOKE.poolCap * (this.tier >= 1 ? MEDIUM_POOL : 1);
    const want = Math.min(cap, Math.max(SLOT_STEP, Math.ceil(need / SLOT_STEP) * SLOT_STEP));
    if (want === this.slots) return;
    this.slots = want;
    this.layer.pool.ring.setLimit(want / CHIMNEY_SMOKE.poolCap);
  }
}
