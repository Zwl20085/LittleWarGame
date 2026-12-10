/**
 * Far-band counter cache (5.0, UnitCounters): the screen-cell aggregation over every alive unit
 * (projection + Map, ~1.5 ms at the overview) is recomputed only when it can have changed —
 * the camera moved, the selection / hover / viewport / zoom band changed, or a new snapshot
 * arrived. A snapshot's recompute is deferred to the second frame after it (the frame that
 * applies the snapshot is already the slow one). Between recomputes the cached cells are drawn
 * with their centroid re-taken from the members' interpolated positions (one projection per cell).
 * Recompute frames run the original aggregation unchanged, so their counters are identical.
 */

/** What a cached cell needs from a unit view: its interpolated world position and counter height. */
export interface MemberView {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly spec: { readonly top: number };
}

/** Frames after the snapshot frame before its recompute runs. */
export const SNAPSHOT_DEFER = 2;

export interface CacheStats {
  frames: number;
  recomputes: number;
  recomputeMs: number;
  cachedMs: number;
}

export class CounterCache {
  readonly stats: CacheStats = { frames: 0, recomputes: 0, recomputeMs: 0, cachedMs: 0 };
  private key = '';
  private valid = false;
  private lastTick = -1;
  private frame = 0;
  private snapFrame = -1;

  /** Forget the cache (next frame recomputes). */
  invalidate(): void {
    this.valid = false;
  }

  /**
   * Called once per frame: does this frame recompute? `key` = everything but the world tick that
   * the aggregation depends on (band, scale, dpr, viewport, camera, selection, player, fog).
   */
  shouldRecompute(key: string, tick: number): boolean {
    const f = ++this.frame;
    this.stats.frames++;
    if (tick !== this.lastTick) {
      this.lastTick = tick;
      this.snapFrame = f;
    }
    let go = !this.valid || key !== this.key;
    if (!go && this.snapFrame >= 0 && f - this.snapFrame >= SNAPSHOT_DEFER) go = true;
    if (go) {
      this.key = key;
      this.valid = true;
      this.snapFrame = -1;
      this.stats.recomputes++;
    }
    return go;
  }

  /** Time spent this frame (ms) on the recompute or the cached path. */
  note(recompute: boolean, ms: number): void {
    if (recompute) this.stats.recomputeMs += ms;
    else this.stats.cachedMs += ms;
  }
}

/** World centroid (x, top y, z) of a cell's members' current (interpolated) positions into `out`. */
export function memberCentroid(members: readonly MemberView[], out: { x: number; y: number; z: number }): boolean {
  const n = members.length;
  if (n === 0) return false;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const v of members) {
    x += v.x;
    y += v.y + v.spec.top;
    z += v.z;
  }
  out.x = x / n;
  out.y = y / n;
  out.z = z / n;
  return true;
}
