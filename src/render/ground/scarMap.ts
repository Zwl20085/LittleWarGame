import * as THREE from 'three';
import type { ScarSink } from '../fx/decals';
import { ScarLog } from './scarLog';
import { MARK_FLOATS, MarkKind, markBounds, packCrater, packScorch, packSegment, type Segment } from './scarMarks';
import { enteringTiles, fineLayout, inWindow, slotOf, slotRect, tileKey, tilesInBounds, windowOrigin, type FineLayout, type TileId } from './scarPages';
import { disposeStampKit, makeStampKit, STAMP_BATCH, type StampKit } from './scarStamp';

/** Scar map sizes for one quality tier. */
export interface ScarConfig {
  /** Coarse map side (texels), covering the whole map. */
  readonly coarseSize: number;
  /** Fine window: tiles per side (0 = no fine level), tile side (m) and texels per tile. */
  readonly fineN: number;
  readonly fineTile: number;
  readonly fineTexels: number;
  /** Fine level fades in between these pixels-per-metre. */
  readonly fineFromPpm: number;
  readonly fineFullPpm: number;
  /** Mark log cap (32 B per mark). */
  readonly maxMarks: number;
  /** Fine tiles rebuilt per frame at most (spreads a camera jump over a few frames). */
  readonly rebuildsPerFrame: number;
  /** Seconds between coarse mipmap refreshes while marks arrive. */
  readonly mipEvery: number;
}

/** High: coarse 64 MB (+21 MB mips), fine 4 x 4 tiles at 0.25 m (64 MB). */
export const SCAR_HIGH: ScarConfig = {
  coarseSize: 4096, fineN: 4, fineTile: 256, fineTexels: 1024, fineFromPpm: 2.2, fineFullPpm: 3.5,
  maxMarks: 600000, rebuildsPerFrame: 2, mipEvery: 0.5,
};

/** Medium: coarse 16 MB (+5 MB mips), fine 2 x 2 tiles (512 m window, 16 MB). */
export const SCAR_MEDIUM: ScarConfig = { ...SCAR_HIGH, coarseSize: 2048, fineN: 2, maxMarks: 400000, rebuildsPerFrame: 1 };

/** Low: coarse only (16 MB + mips). */
export const SCAR_LOW: ScarConfig = { ...SCAR_HIGH, coarseSize: 2048, fineN: 0, maxMarks: 300000 };

/** Uniforms the ground shader reads (shared objects: values change in place). */
export interface ScarUniforms {
  readonly uScarOn: { value: number };
  readonly uScarC: { value: THREE.Texture | null };
  /** 1 / map width, 1 / map depth (uv per metre), coarse texel (m), coarse texel (uv). */
  readonly uScarCXf: { value: THREE.Vector4 };
  readonly uScarF: { value: THREE.Texture | null };
  /** 1 / window span (uv per metre), tile (m), tiles per side, fine weight (0..1). */
  readonly uScarFXf: { value: THREE.Vector4 };
  /** Fine texel (m), fine texel (uv). */
  readonly uScarFTexel: { value: THREE.Vector2 };
  /** World tile held by each slot (-1e4: none / not drawn yet). */
  readonly uSlotTile: { value: THREE.Vector2[] };
}

export const MAX_SLOTS = 16;

/**
 * Per-frame mark budget. Snapshots bring a burst of ruts (every moving unit's last tick) every
 * ~4th frame; drawing them all on that frame made it the slow one. A frame draws at least
 * `minPerFrame` marks, and enough to clear the backlog within `spreadFrames` frames.
 */
export const SCAR_FLUSH = { minPerFrame: 256, spreadFrames: 4, maxWaitFrames: 4 } as const;

/** Marks to draw this frame out of a backlog of `pending`. */
export function scarFlushBudget(pending: number): number {
  return Math.min(pending, Math.max(SCAR_FLUSH.minPerFrame, Math.ceil(pending / SCAR_FLUSH.spreadFrames)));
}
const NO_TILE = -1e4;
/** The fine level is allocated once the zoom reaches this share of `fineFromPpm` (a few frames early). */
const FINE_ALLOC_AHEAD = 0.6;

function makeTarget(size: number, mips: boolean, wrap: THREE.Wrapping): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: mips,
    minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: wrap,
    wrapT: wrap,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  return rt;
}

/**
 * The persistent scar map (5.0 Phase 2): every crater, rut, scorch and trail the war makes,
 * written once into terrain-space render targets and never redrawn per frame. A coarse target
 * covers the map; a fine toroidal window of tiles follows the camera at close zoom, its tiles
 * redrawn from the mark log when they enter the window. Memory is fixed by the config; per-frame
 * cost is the new marks plus at most `rebuildsPerFrame` tile rebuilds.
 */
export class ScarMap implements ScarSink {
  readonly uniforms: ScarUniforms;
  private readonly coarse: THREE.WebGLRenderTarget;
  /**
   * The fine level's target, allocated only when a tier that draws it is active: at `init` when
   * `fineAtLoad`, else on first need (`update`, as the camera nears fine zoom). Null until then, and
   * always on configs without a fine level. Kept once allocated (an auto step down only stops drawing it).
   */
  private fine: THREE.WebGLRenderTarget | null = null;
  /** Fine target side (texels; 0 = the config has no fine level). */
  private readonly fineSize: number;
  private readonly layout: FineLayout;
  private readonly log: ScarLog;
  private readonly kit: StampKit;
  private pending: Float32Array = new Float32Array(256 * MARK_FLOATS);
  private pendingCount = 0;
  /** Frames a small queue has waited (SCAR_FLUSH.maxWaitFrames). */
  private flushWait = 0;
  private window: TileId | null = null;
  private readonly rebuild: TileId[] = [];
  private readonly scratch = new Float32Array(MARK_FLOATS);
  private mipClock = 0;
  private coarseDirty = false;
  private fineActive = false;
  /** Lower quality tiers switch the fine level off at runtime (its memory stays allocated). */
  private fineEnabled = true;
  /** Called for every crater stamped (ground cover throws its clods). */
  onCrater: ((x: number, z: number, radius: number, seed: number) => void) | null = null;
  /** Marks written so far (all, including those the log thinned). */
  stamped = 0;
  /**
   * True from `init` until the three stamp programs have linked (compileAsync): no stamp draws
   * meanwhile (marks stay queued), so no pass ever links synchronously in a frame.
   */
  private warming = false;
  /** Resolves once the stamp programs are linked (immediately-resolved before `init`). */
  passesReady: Promise<void> = Promise.resolve();

  /**
   * `fineAtLoad`: allocate the fine level in `init` (the match starts on tier 0); otherwise it is
   * allocated on first need, and never while fine is disabled.
   */
  constructor(readonly mapW: number, readonly mapD: number, readonly config: ScarConfig = SCAR_HIGH, private readonly fineAtLoad = true) {
    const c = config;
    this.coarse = makeTarget(c.coarseSize, true, THREE.ClampToEdgeWrapping);
    this.fineSize = c.fineN > 0 ? c.fineN * c.fineTexels : 0;
    this.layout = fineLayout(mapW, mapD, c.fineTile, Math.max(1, c.fineN));
    this.log = new ScarLog({ tile: c.fineTile, tilesX: this.layout.tilesX, tilesZ: this.layout.tilesZ, maxMarks: c.maxMarks, lineCell: 4, linesPerCell: 6, lineShare: 0.85 });
    this.kit = makeStampKit();
    const span = Math.max(1, c.fineN) * c.fineTile;
    const ct = Math.max(mapW, mapD) / c.coarseSize;
    this.uniforms = {
      uScarOn: { value: 1 },
      uScarC: { value: this.coarse.texture },
      uScarCXf: { value: new THREE.Vector4(1 / mapW, 1 / mapD, ct, 1 / c.coarseSize) },
      // Until the fine target exists the sampler reads the coarse one (never sampled: fineK is 0).
      uScarF: { value: this.coarse.texture },
      uScarFXf: { value: new THREE.Vector4(1 / span, c.fineTile, Math.max(1, c.fineN), 0) },
      uScarFTexel: { value: new THREE.Vector2(c.fineTile / c.fineTexels, 1 / Math.max(1, c.fineN * c.fineTexels)) },
      uSlotTile: { value: Array.from({ length: MAX_SLOTS }, () => new THREE.Vector2(NO_TILE, NO_TILE)) },
    };
  }

  /**
   * Off (auto step down, or a settings change; called outside any draw): the fine target is released,
   * the sampler pointed back at coarse first. On again: re-allocated on next need, rebuilt from the log.
   */
  setFineEnabled(on: boolean): void {
    this.fineEnabled = on;
    if (on || !this.fine) return;
    this.uniforms.uScarF.value = this.coarse.texture;
    this.uniforms.uScarFXf.value.w = 0;
    this.fine.dispose();
    this.fine = null;
    this.window = null;
    this.fineActive = false;
    this.rebuild.length = 0;
    for (const v of this.uniforms.uSlotTile.value) v.set(NO_TILE, NO_TILE);
  }

  /** Effects hand-over (fx/decals.ts `ScarSink`): a shell crater or burnt patch. */
  stamp(x: number, z: number, radius: number, soot: number, earth: number, seed: number): void {
    if (!(radius > 0)) return;
    this.push(packCrater({ x, z, radius, soot, earth, seed }, this.scratch));
    this.onCrater?.(x, z, radius, seed);
  }

  /** Burnt ground under a wreck or a fire. */
  scorch(x: number, z: number, radius: number, soot: number, churn: number, seed: number): void {
    this.push(packScorch(x, z, radius, soot, churn, seed, this.scratch));
  }

  /** A trail segment: tracked / wheeled ruts (`width` = gauge) or trampling (`width` = path width). */
  trail(kind: MarkKind, s: Segment, width: number, strength: number, seed: number): void {
    this.push(packSegment(kind, s, width, strength, seed, this.scratch));
  }

  private push(m: Float32Array): void {
    if (this.pendingCount * MARK_FLOATS >= this.pending.length) {
      const d = new Float32Array(this.pending.length * 2);
      d.set(this.pending);
      this.pending = d;
    }
    this.pending.set(m, this.pendingCount * MARK_FLOATS);
    this.pendingCount++;
  }

  /**
   * Once per frame before the scene renders: move the fine window to the view, draw this frame's
   * marks, rebuild entering tiles, refresh the coarse mipmaps now and then.
   */
  update(renderer: THREE.WebGLRenderer, cx: number, cz: number, ppm: number, dt: number): void {
    const c = this.config;
    const fineK = this.fine && this.fineEnabled ? Math.min(1, Math.max(0, (ppm - c.fineFromPpm) / (c.fineFullPpm - c.fineFromPpm))) : 0;
    this.uniforms.uScarFXf.value.w = fineK;
    if (this.warming) return;
    const prevTarget = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    // First need: allocate (and clear) the fine level while the camera is still above fine zoom,
    // before the scene draws; it is sampled from the next frame (fineK above was computed without it).
    if (!this.fine && this.fineSize > 0 && this.fineEnabled && ppm >= c.fineFromPpm * FINE_ALLOC_AHEAD) this.allocFine(renderer);
    this.moveWindow(cx, cz, fineK > 0);
    this.flush(renderer);
    this.rebuildSome(renderer);
    this.mipClock += dt;
    if (this.coarseDirty && this.mipClock >= c.mipEvery) this.refreshMips(renderer);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = autoClear;
  }

  private moveWindow(cx: number, cz: number, active: boolean): void {
    if (!this.fine) return;
    if (!active) {
      // Off at mid / far zoom: forget the window; it is rebuilt when the camera comes back down.
      if (this.fineActive) {
        this.fineActive = false;
        this.window = null;
        this.rebuild.length = 0;
        for (const v of this.uniforms.uSlotTile.value) v.set(NO_TILE, NO_TILE);
      }
      return;
    }
    this.fineActive = true;
    const o = windowOrigin(cx, cz, this.layout);
    if (this.window && o.tx === this.window.tx && o.tz === this.window.tz) return;
    const n = this.layout.n;
    const enter = enteringTiles(this.window, o, n);
    this.window = o;
    // Queue nearest-first; a slot shows coarse until its new tile is drawn.
    const ct = { x: cx / this.layout.tile - 0.5, z: cz / this.layout.tile - 0.5 };
    enter.sort((a, b) => Math.hypot(a.tx - ct.x, a.tz - ct.z) - Math.hypot(b.tx - ct.x, b.tz - ct.z));
    for (let i = this.rebuild.length - 1; i >= 0; i--) if (!inWindow(this.rebuild[i], o, n)) this.rebuild.splice(i, 1);
    for (const t of enter) {
      this.uniforms.uSlotTile.value[slotOf(t, n)].set(NO_TILE, NO_TILE);
      this.rebuild.push(t);
    }
  }

  /**
   * Draw this frame's share of the pending marks (scarFlushBudget, oldest first) into the coarse
   * map and the resident fine tiles; log them. The rest stay queued, in order, for the next frames.
   */
  private flush(renderer: THREE.WebGLRenderer): void {
    const queued = this.pendingCount;
    if (queued === 0) return;
    // A trickle (fx spreads a snapshot's explosions over the frames) waits up to maxWaitFrames and
    // goes in one batch: each flush pays the coarse passes and one set per touched fine tile.
    if (queued < SCAR_FLUSH.minPerFrame && ++this.flushWait < SCAR_FLUSH.maxWaitFrames) return;
    this.flushWait = 0;
    const count = scarFlushBudget(queued);
    this.drawMarks(renderer, count);
    // Keep the remainder at the front of the queue (after the draw: it reads the front).
    this.pending.copyWithin(0, count * MARK_FLOATS, queued * MARK_FLOATS);
    this.pendingCount = queued - count;
  }

  private drawMarks(renderer: THREE.WebGLRenderer, count: number): void {
    this.stamped += count;
    this.coarseDirty = true;
    const p = this.pending;
    for (let i = 0; i < count; i++) this.log.add(p, i * MARK_FLOATS);
    this.drawCoarse(renderer, p, count);
    if (!this.fine || !this.window) return;
    // Group by resident, already drawn tile (tiles still queued get everything on rebuild).
    const n = this.layout.n;
    const byTile = new Map<number, { t: TileId; idx: number[] }>();
    for (let i = 0; i < count; i++) {
      for (const t of tilesInBounds(markBounds(p, i * MARK_FLOATS), this.layout.tile, this.layout.tilesX, this.layout.tilesZ)) {
        if (!inWindow(t, this.window, n) || !this.slotReady(t)) continue;
        const k = tileKey(t);
        let e = byTile.get(k);
        if (!e) byTile.set(k, (e = { t, idx: [] }));
        e.idx.push(i);
      }
    }
    for (const { t, idx } of byTile.values()) {
      const d = this.kit.data;
      let m = 0;
      for (const i of idx) {
        if (m === STAMP_BATCH) {
          this.drawTile(renderer, t, m);
          m = 0;
        }
        d.set(p.subarray(i * MARK_FLOATS, (i + 1) * MARK_FLOATS), m * MARK_FLOATS);
        m++;
      }
      this.drawTile(renderer, t, m);
    }
  }

  private slotReady(t: TileId): boolean {
    const v = this.uniforms.uSlotTile.value[slotOf(t, this.layout.n)];
    return v.x === t.tx && v.y === t.tz;
  }

  private rebuildSome(renderer: THREE.WebGLRenderer): void {
    if (!this.fine) return;
    for (let r = 0; r < this.config.rebuildsPerFrame && this.rebuild.length > 0; r++) {
      const t = this.rebuild.shift() as TileId;
      this.setFineViewport(t);
      renderer.setRenderTarget(this.fine);
      renderer.render(this.kit.clearScene, this.kit.camera);
      const marks = this.log.tileMarks(tileKey(t));
      const d = this.kit.data;
      let m = 0;
      for (let i = 0; i < marks.length; i++) {
        if (m === STAMP_BATCH) {
          this.drawTile(renderer, t, m);
          m = 0;
        }
        this.log.read(marks[i], d, m * MARK_FLOATS);
        m++;
      }
      if (m > 0) this.drawTile(renderer, t, m);
      this.uniforms.uSlotTile.value[slotOf(t, this.layout.n)].set(t.tx, t.tz);
    }
  }

  private setFineViewport(t: TileId): void {
    const fine = this.fine as THREE.WebGLRenderTarget;
    const c = this.config;
    const [x, y, w, h] = slotRect(slotOf(t, this.layout.n), this.layout.n, c.fineTexels);
    fine.viewport.set(x, y, w, h);
    fine.scissor.set(x, y, w, h);
    fine.scissorTest = true;
    this.kit.target.set(t.tx * c.fineTile, t.tz * c.fineTile, 1 / c.fineTile, 1 / c.fineTile);
    this.kit.texel.value = c.fineTile / c.fineTexels;
  }

  /** Draw the first `count` instances of the kit buffer into fine tile `t` (all three passes). */
  private drawTile(renderer: THREE.WebGLRenderer, t: TileId, count: number): void {
    this.setFineViewport(t);
    this.drawPasses(renderer, this.fine as THREE.WebGLRenderTarget, count);
  }

  private drawCoarse(renderer: THREE.WebGLRenderer, p: Float32Array, count: number): void {
    const size = this.config.coarseSize;
    this.coarse.viewport.set(0, 0, size, size);
    this.coarse.scissorTest = false;
    this.kit.target.set(0, 0, 1 / Math.max(this.mapW, this.mapD), 1 / Math.max(this.mapW, this.mapD));
    this.kit.texel.value = Math.max(this.mapW, this.mapD) / size;
    for (let s = 0; s < count; s += STAMP_BATCH) {
      const m = Math.min(STAMP_BATCH, count - s);
      this.kit.data.set(p.subarray(s * MARK_FLOATS, (s + m) * MARK_FLOATS));
      this.drawPasses(renderer, this.coarse, m);
    }
  }

  private drawPasses(renderer: THREE.WebGLRenderer, rt: THREE.WebGLRenderTarget, count: number): void {
    const k = this.kit;
    k.buffer.clearUpdateRanges();
    k.buffer.addUpdateRange(0, count * MARK_FLOATS);
    k.buffer.needsUpdate = true;
    k.geometry.instanceCount = count;
    renderer.setRenderTarget(rt);
    for (const pass of k.passes) {
      k.mesh.material = pass;
      renderer.render(k.scene, k.camera);
    }
  }

  /** Regenerate the coarse mip chain (three does it after a render while generateMipmaps is on). */
  private refreshMips(renderer: THREE.WebGLRenderer): void {
    this.mipClock = 0;
    this.coarseDirty = false;
    const tex = this.coarse.texture;
    tex.generateMipmaps = true;
    this.coarse.viewport.set(0, 0, 1, 1);
    this.kit.geometry.instanceCount = 0;
    renderer.setRenderTarget(this.coarse);
    renderer.render(this.kit.scene, this.kit.camera);
    tex.generateMipmaps = false;
  }

  /** Allocate the targets and clear them to undisturbed ground (call once with the renderer). */
  init(renderer: THREE.WebGLRenderer): void {
    const prev = renderer.getRenderTarget();
    renderer.initRenderTarget(this.coarse);
    this.coarse.texture.generateMipmaps = true;
    this.coarse.viewport.set(0, 0, this.config.coarseSize, this.config.coarseSize);
    renderer.setRenderTarget(this.coarse);
    renderer.render(this.kit.clearScene, this.kit.camera);
    this.coarse.texture.generateMipmaps = false;
    if (this.fineAtLoad && this.fineSize > 0) this.allocFine(renderer);
    this.warmPasses(renderer);
    renderer.setRenderTarget(prev);
  }

  /**
   * Create the fine target, clear it to undisturbed ground and point the sampler at it (a texture
   * swap: no program change). Its tiles are drawn from the mark log as the window enters them, so
   * marks made before it existed are all there. Leaves the render target bound to it.
   */
  private allocFine(renderer: THREE.WebGLRenderer): void {
    const s = this.fineSize;
    const fine = makeTarget(s, false, THREE.RepeatWrapping);
    renderer.initRenderTarget(fine);
    fine.viewport.set(0, 0, s, s);
    fine.scissor.set(0, 0, s, s);
    renderer.setRenderTarget(fine);
    renderer.render(this.kit.clearScene, this.kit.camera);
    this.fine = fine;
    this.window = null;
    this.uniforms.uScarF.value = fine.texture;
  }

  /** Bytes held by the fine level now (RGBA8, no mips): 0 until allocated. */
  get fineBytes(): number {
    return this.fine ? this.fineSize * this.fineSize * 4 : 0;
  }

  /**
   * Link the three stamp programs now (offscreen passes in their own scene: the scene warm cannot
   * see them), with a render target bound as when they draw (program key: linear output). Stamp
   * draws wait in `update` until all three report ready.
   */
  private warmPasses(renderer: THREE.WebGLRenderer): void {
    const k = this.kit;
    const keep = k.mesh.material;
    renderer.setRenderTarget(this.coarse);
    const waits = k.passes.map((pass) => {
      k.mesh.material = pass;
      return renderer.compileAsync(k.scene, k.camera);
    });
    k.mesh.material = keep;
    this.warming = true;
    this.passesReady = Promise.all(waits).then(
      () => {
        this.warming = false;
      },
      (e: unknown) => {
        // A failed link would fail the same way on first draw; do not hold the marks back for it.
        this.warming = false;
        console.warn('scar stamp passes: compile failed', e);
      },
    );
  }

  /** Marks logged / thinned, and the fine tiles still waiting to be drawn (stats, tests). */
  get stats(): { stamped: number; logged: number; queued: number } {
    return { stamped: this.stamped, logged: this.log.size, queued: this.rebuild.length };
  }

  dispose(): void {
    this.coarse.dispose();
    this.fine?.dispose();
    disposeStampKit(this.kit);
  }
}
