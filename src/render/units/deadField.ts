import * as THREE from 'three';
import type { InstanceLayer } from './instanceLayer';
import { pickLod, ppmAt, type LodView } from './lod';

/**
 * Persistent instances for things that no longer move: corpses and wrecks (5.0 Phase 4). Their
 * per-instance data is written once, when they appear, and again only when the field is rebuilt:
 * after the camera has really moved or zoomed (levels of detail and the culling margin change),
 * or when one expires. A still camera over a battlefield of 4,000 corpses costs no per-frame CPU;
 * everything that changes with time (death clips, sinking, fading) runs in the shaders.
 */

export interface DeadEntry {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly born: number;
  /** Time the entry started fading out (Infinity: not fading). */
  fadeAt: number;
  lod: number;
  /** Its instance in layers[lod] since the last rebuild or append (-1 / unset: not drawn). */
  slot?: number;
  /** Write this entry's instance data into slot i of a layer (times relative to `base`). */
  readonly write: (layer: InstanceLayer, i: number, base: number) => void;
}

export interface DeadFieldOptions {
  /** Seconds an entry lives (Infinity: until pushed out by the cap). */
  readonly life: number;
  /** Most entries kept; past it the oldest fades out over `fadeS` and is dropped. */
  readonly cap: number;
  readonly fadeS: number;
  /** Bounding radius of one entry (m). */
  readonly radius: number;
  /** Draw this many levels coarser than the scale asks (still bodies need less detail). */
  readonly lodBias?: number;
  /** Past this age (s) an entry is drawn at `retireLod` only (it stays until the cap). */
  readonly retireAfter?: number;
  readonly retireLod?: number;
  /**
   * Per-area cap (corpses, stage 12): past `max` live entries in one `cell` x `cell` m square, the
   * oldest there sinks, one every `gapS` seconds per square, so a fought-over square stays heavily
   * fought but never carpeted. Sinks are scheduled (the shader starts them on time): no per-frame work.
   */
  readonly areaCap?: { readonly cell: number; readonly max: number; readonly gapS: number };
}

/** One square of the area cap: its entries in arrival order (with the birth they had then) and the next free sink time. */
interface AreaCell {
  readonly q: DeadEntry[];
  readonly born: number[];
  next: number;
}

/** Rebuilds happen at most every this many updates (frames). */
const REBUILD_FRAMES = 6;
/** Camera move (fraction of its distance to the target) or zoom change that triggers a rebuild. */
const MOVE_FRAC = 0.08;
const ZOOM_FRAC = 0.1;
/** Culling margin around the frustum (fraction of the camera distance): pans inside it need no rebuild. */
const MARGIN_FRAC = 0.35;
/**
 * Entries that faded out past the cap are sunk out of sight by the shader: they are dropped in
 * batches, once max(LAZY_DROP, LAZY_DROP_CAP x cap) have sunk or LAZY_DROP_S after the oldest of
 * them finished (s), not
 * by a rebuild per expiry (a war at 8x passed the cap several times a frame and rebuilt the whole
 * field every REBUILD_FRAMES; units stage 8).
 */
const LAZY_DROP = 64;
const LAZY_DROP_CAP = 0.25;
const LAZY_DROP_S = 10;
/** Over this many times its cap, a square sinks its surplus three times as fast. */
const CAP_RUSH = 1.5;

/** Bodies past the retire age move to their coarse level in batches, at most this late (s). */
const RETIRE_LAG_S = 10;

const _sphere = new THREE.Sphere();

/** Has the view moved or zoomed enough since `a` to change culling or levels of detail? */
export function viewMoved(a: LodView, b: LodView): boolean {
  const d = Math.max(1, a.dist);
  const ex = b.x - a.x; const ey = b.y - a.y; const ez = b.z - a.z;
  if (Math.sqrt(ex * ex + ey * ey + ez * ez) > d * MOVE_FRAC) return true;
  return Math.abs(b.k - a.k) > a.k * ZOOM_FRAC || a.perspective !== b.perspective;
}

export class DeadField {
  private readonly entries: DeadEntry[] = [];
  private built: LodView | null = null;
  private wait = 0;
  private dirty = true;
  /** Earliest time a non-faded entry reaches its life's end, or one is retired to its coarse level. */
  private nextExpiry = Infinity;
  /** Faded entries are the prefix [0, firstLive); [0, sunk) of it have finished sinking. */
  private sunk = 0;
  private nextRetire = Infinity;
  /** Index of the oldest entry not yet fading (cap scans start here). */
  private firstLive = 0;
  private clockBase = 0;
  /**
   * Layers written by add() since the last update(): ended once there, per frame (stage 12). An
   * end() per corpse re-set the layer's update ranges each time, so when several bodies fell in
   * one frame only the last one's range reached the GPU before the render.
   */
  private readonly touched: boolean[];
  private readonly cells = new Map<number, AreaCell>();
  rebuilds = 0;
  visible = true;

  /** `onDrop` gets every entry the field lets go of (expired, or cleared): the owner may reuse it. */
  constructor(
    private readonly layers: readonly InstanceLayer[],
    private readonly thresholds: readonly number[],
    private readonly opt: DeadFieldOptions,
    private readonly onDrop: ((e: DeadEntry) => void) | null = null,
  ) {
    this.touched = layers.map(() => false);
  }

  get count(): number {
    return this.entries.length;
  }

  /** Clock base the shaders' times are relative to; moving it rewrites every entry. */
  get base(): number {
    return this.clockBase;
  }

  set base(b: number) {
    if (b === this.clockBase) return;
    this.clockBase = b;
    this.dirty = true;
  }

  private retireAt(e: DeadEntry): number {
    return this.opt.retireAfter === undefined ? Infinity : e.born + this.opt.retireAfter;
  }

  private levelOf(e: DeadEntry, view: LodView, now: number, prev: number): number {
    if (now >= this.retireAt(e)) return this.opt.retireLod ?? this.layers.length - 1;
    return Math.min(pickLod(ppmAt(view, e.x, e.y, e.z), this.thresholds, prev) + (this.opt.lodBias ?? 0), this.layers.length - 1);
  }

  private expiry(e: DeadEntry): number {
    return Math.min(e.born + this.opt.life, e.fadeAt + this.opt.fadeS);
  }

  /** End of life of an entry not fading (the faded ones are dropped lazily, see LAZY_DROP). */
  private lifeEnd(e: DeadEntry): number {
    return e.born + this.opt.life;
  }

  private inView(e: DeadEntry, view: LodView, frustum: THREE.Frustum): boolean {
    _sphere.center.set(e.x, e.y, e.z);
    _sphere.radius = this.opt.radius + Math.max(1, view.dist) * MARGIN_FRAC;
    return frustum.intersectsSphere(_sphere);
  }

  /** A new corpse or wreck at time `now`: appended at once (no rebuild). */
  add(e: DeadEntry, now: number, view: LodView, frustum: THREE.Frustum): void {
    this.entries.push(e);
    e.slot = -1;
    this.nextExpiry = Math.min(this.nextExpiry, this.lifeEnd(e));
    this.nextRetire = Math.min(this.nextRetire, this.retireAt(e));
    if (this.entries.length - this.sunk > this.opt.cap) {
      while (this.firstLive < this.entries.length && this.entries[this.firstLive].fadeAt !== Infinity) this.firstLive++;
      const oldest = this.entries[this.firstLive];
      if (oldest) {
        this.firstLive++;
        this.sinkAt(oldest, now);
      }
    }
    if (this.opt.areaCap) this.capArea(e, now, this.opt.areaCap);
    if (this.dirty || !this.built || !this.inView(e, view, frustum)) return;
    e.lod = this.levelOf(e, view, now, -1);
    const layer = this.layers[e.lod];
    e.slot = layer.add();
    e.write(layer, e.slot, this.clockBase);
    this.touched[e.lod] = true;
  }

  /**
   * Is a body not sinking within r m of (x, z)? (Area-capped fields only: their squares list their
   * bodies; others answer false.) For spreading a new body off a heap (corpseVariety.spreadSpot).
   */
  crowdedAt(x: number, z: number, r: number): boolean {
    const cap = this.opt.areaCap;
    if (!cap) return false;
    const cx = Math.floor(x / cap.cell);
    const cz = Math.floor(z / cap.cell);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const c = this.cells.get((cx + dx) * 65536 + (cz + dz));
      if (!c) continue;
      for (let i = 0; i < c.q.length; i++) {
        const e = c.q[i];
        if (e.born !== c.born[i] || e.fadeAt !== Infinity) continue;
        const ex = e.x - x; const ez = e.z - z;
        if (ex * ex + ez * ez < r * r) return true;
      }
    }
    return false;
  }

  /** Entry e sinks from time `at`: drawn, its own slot is rewritten (the shader starts the sink then); else the next rebuild writes it. */
  private sinkAt(e: DeadEntry, at: number): void {
    e.fadeAt = at;
    const slot = e.slot ?? -1;
    if (this.built && !this.dirty && slot >= 0) {
      const layer = this.layers[e.lod];
      e.write(layer, slot, this.clockBase);
      layer.rewrite(slot);
      this.touched[e.lod] = true;
    } else this.dirty = true;
  }

  /**
   * The per-area cap for a new entry e: past `max` live ones in its square, the oldest there are
   * scheduled to sink, `gapS` apart. Entries already fading, or records reused since (their birth
   * changed), are dropped from the square's list on the way.
   */
  private capArea(e: DeadEntry, now: number, cap: NonNullable<DeadFieldOptions['areaCap']>): void {
    const key = Math.floor(e.x / cap.cell) * 65536 + Math.floor(e.z / cap.cell);
    let c = this.cells.get(key);
    if (!c) {
      c = { q: [], born: [], next: -Infinity };
      this.cells.set(key, c);
    }
    c.q.push(e);
    c.born.push(e.born);
    let w = 0;
    for (let i = 0; i < c.q.length; i++) {
      const o = c.q[i];
      if (o.born !== c.born[i] || o.fadeAt !== Infinity) continue;
      c.q[w] = o;
      c.born[w++] = c.born[i];
    }
    c.q.length = w;
    c.born.length = w;
    let drop = 0;
    while (w - drop > cap.max) {
      const at = Math.max(now, c.next);
      // A square far over its cap (a massacre) thins three times faster (lead, stage 12). Bodies
      // already scheduled but not yet sunk still lie there: count them (the backlog in gaps).
      const present = w - drop + Math.max(0, c.next - now) / cap.gapS;
      c.next = at + (present > cap.max * CAP_RUSH ? cap.gapS / 3 : cap.gapS);
      this.sinkAt(c.q[drop++], at);
    }
    if (drop > 0) {
      c.q.splice(0, drop);
      c.born.splice(0, drop);
    }
  }

  /**
   * Rebuild the per-area lists from the entries kept (rate-limited rebuilds only): squares whose
   * bodies all sank or expired disappear, so the map does not keep one square (and stale entry
   * references) for every square ever fought over. A surviving square keeps its sink schedule.
   */
  private recountCells(cell: number): void {
    const old = new Map<number, number>();
    for (const [k, c] of this.cells) old.set(k, c.next);
    this.cells.clear();
    for (const e of this.entries) {
      if (e.fadeAt !== Infinity) continue;
      const key = Math.floor(e.x / cell) * 65536 + Math.floor(e.z / cell);
      let c = this.cells.get(key);
      if (!c) {
        c = { q: [], born: [], next: old.get(key) ?? -Infinity };
        this.cells.set(key, c);
      }
      c.q.push(e);
      c.born.push(e.born);
    }
  }

  /** Squares holding bodies that are not sinking (area-capped fields; for tests and probes). */
  get areaCells(): number {
    return this.cells.size;
  }

  /** Per frame: O(1) unless the view moved or something expired, then a (rate-limited) rebuild. */
  update(now: number, view: LodView, frustum: THREE.Frustum): void {
    this.flush();
    if (this.wait > 0) this.wait--;
    // Faded entries finish sinking in order (they faded in order): count the finished prefix.
    while (this.sunk < this.firstLive && this.expiry(this.entries[this.sunk]) <= now) this.sunk++;
    const lazy = this.sunk >= Math.max(LAZY_DROP, this.opt.cap * LAZY_DROP_CAP) || (this.sunk > 0 && now - this.expiry(this.entries[0]) >= LAZY_DROP_S);
    // Retirements are batched too: a body reaching the retire age only changes its level (a
    // coarser mesh, no visible change at the zoom it is retired for), so the rebuild that moves it
    // waits up to RETIRE_LAG_S; one rebuild per retiring body was a rebuild every few frames (stage 12).
    if (now >= this.nextExpiry || now >= this.nextRetire + RETIRE_LAG_S || lazy) this.dirty = true;
    else if (!this.built || viewMoved(this.built, view)) this.dirty = true;
    // Hidden (soldiers at the overview): no rebuilds while panning; one when shown again.
    if (!this.dirty || this.wait > 0 || !this.visible) return;
    this.rebuild(now, view, frustum);
  }

  private rebuild(now: number, view: LodView, frustum: THREE.Frustum): void {
    this.rebuilds++;
    this.dirty = false;
    this.wait = REBUILD_FRAMES;
    this.built = { ...view };
    let w = 0;
    let next = Infinity;
    let retire = Infinity;
    for (const e of this.entries) {
      const exp = this.expiry(e);
      if (now >= exp) {
        this.onDrop?.(e);
        continue;
      }
      if (e.fadeAt === Infinity) next = Math.min(next, this.lifeEnd(e));
      const r = this.retireAt(e);
      if (r > now) retire = Math.min(retire, r);
      this.entries[w++] = e;
    }
    this.entries.length = w;
    this.nextExpiry = next;
    this.nextRetire = retire;
    this.firstLive = 0;
    this.sunk = 0;
    if (this.opt.areaCap) this.recountCells(this.opt.areaCap.cell);
    for (const l of this.layers) l.begin();
    for (const e of this.entries) {
      e.slot = -1;
      if (!this.inView(e, view, frustum)) continue;
      e.lod = this.levelOf(e, view, now, e.lod);
      const layer = this.layers[e.lod];
      e.slot = layer.add();
      e.write(layer, e.slot, this.clockBase);
    }
    for (const l of this.layers) l.end();
  }

  /** End the layers add() wrote this frame (one upload of their new slots each). */
  private flush(): void {
    for (let i = 0; i < this.touched.length; i++) {
      if (!this.touched[i]) continue;
      this.touched[i] = false;
      this.layers[i].end();
    }
  }

  /** Force a rebuild next update (e.g. after toggling visibility). */
  invalidate(): void {
    this.dirty = true;
  }

  clear(): void {
    if (this.onDrop) for (const e of this.entries) this.onDrop(e);
    this.entries.length = 0;
    this.cells.clear();
    this.nextExpiry = Infinity;
    this.nextRetire = Infinity;
    this.firstLive = 0;
    this.sunk = 0;
    this.dirty = true;
  }

  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (on) this.dirty = true;
    for (const l of this.layers) l.hidden = !on;
  }
}
