/**
 * Slot allocator of a fixed-size GPU particle pool. The pool is split into lifetime bands, each
 * a contiguous slot range with its own cursor and cap, so a barrage of short-lived sparks can
 * never recycle the slots of smoke meant to hang for a minute. Allocation probes forward from
 * the band's cursor for a slot whose particle has died; when none is free in the probe window
 * the band either recycles the slot closest to death (`overwrite`) or refuses (`drop`).
 * Pure bookkeeping (CPU death times); the GPU buffer is written by the caller.
 */

export type BandPolicy = 'overwrite' | 'drop';

export interface BandSpec {
  readonly name: string;
  /** Slots reserved for this band. */
  readonly cap: number;
  readonly policy: BandPolicy;
}

/** Slots inspected per allocation before giving up on finding a dead one. */
export const PROBE = 24;

interface Band {
  readonly start: number;
  readonly cap: number;
  /** Slots in use (≤ cap): lower quality tiers run the same pool with smaller limits. */
  limit: number;
  readonly policy: BandPolicy;
  cursor: number;
  dirtyLo: number;
  dirtyHi: number;
  dropped: number;
  recycled: number;
}

/** A slot range written since the last `takeDirty` (inclusive start, exclusive end). */
export interface SlotRange {
  start: number;
  end: number;
}

export class RingPool {
  readonly capacity: number;
  private readonly deathAt: Float64Array;
  private readonly bands: Band[];
  private readonly names: string[];
  private readonly ranges: SlotRange[];

  constructor(specs: readonly BandSpec[]) {
    let start = 0;
    this.bands = [];
    this.names = [];
    for (const s of specs) {
      const cap = Math.max(0, Math.floor(s.cap));
      this.bands.push({ start, cap, limit: cap, policy: s.policy, cursor: 0, dirtyLo: Infinity, dirtyHi: -1, dropped: 0, recycled: 0 });
      this.names.push(s.name);
      start += cap;
    }
    this.capacity = start;
    this.deathAt = new Float64Array(start).fill(-Infinity);
    this.ranges = this.bands.map(() => ({ start: 0, end: 0 }));
  }

  /** Band index by name (-1 if unknown). */
  band(name: string): number {
    return this.names.indexOf(name);
  }

  /**
   * A slot for a particle that dies at `death` (effect clock), or -1 if the band refuses.
   * `now` is the current effect clock.
   */
  alloc(bandIndex: number, now: number, death: number): number {
    const b = this.bands[bandIndex];
    if (!b || b.limit === 0) return -1;
    const probes = Math.min(PROBE, b.limit);
    let best = -1;
    let bestDeath = Infinity;
    for (let i = 0; i < probes; i++) {
      const local = (b.cursor + i) % b.limit;
      const slot = b.start + local;
      const d = this.deathAt[slot];
      if (d <= now) {
        return this.take(b, local, slot, death);
      }
      if (d < bestDeath) {
        bestDeath = d;
        best = local;
      }
    }
    if (b.policy === 'drop' || best < 0) {
      b.dropped++;
      return -1;
    }
    b.recycled++;
    return this.take(b, best, b.start + best, death);
  }

  private take(b: Band, local: number, slot: number, death: number): number {
    this.deathAt[slot] = death;
    b.cursor = (local + 1) % b.limit;
    if (slot < b.dirtyLo) b.dirtyLo = slot;
    if (slot > b.dirtyHi) b.dirtyHi = slot;
    return slot;
  }

  /** Slot ranges written since the last call (one per band that changed); resets them. */
  takeDirty(): readonly SlotRange[] {
    let n = 0;
    for (const b of this.bands) {
      if (b.dirtyHi < 0) continue;
      const r = this.ranges[n++];
      r.start = b.dirtyLo;
      r.end = b.dirtyHi + 1;
      b.dirtyLo = Infinity;
      b.dirtyHi = -1;
    }
    return this.ranges.slice(0, n);
  }

  /**
   * Use only the first `fraction` of every band (quality tiers). Particles already alive in the
   * slots beyond the new limit finish their lives; they are just not reused.
   */
  setLimit(fraction: number): void {
    const f = Math.min(1, Math.max(0, fraction));
    for (const b of this.bands) {
      b.limit = Math.max(b.cap > 0 ? 1 : 0, Math.floor(b.cap * f));
      b.cursor %= Math.max(1, b.limit);
    }
  }

  /** Index + 1 of the highest slot below `top` whose particle is alive (or scheduled) at `now`; 0 if none. */
  liveTop(now: number, top: number): number {
    let t = Math.min(top, this.capacity);
    while (t > 0 && this.deathAt[t - 1] <= now) t--;
    return t;
  }

  /** Particles alive (or scheduled) at `now`; O(capacity), for stats and tests. */
  liveCount(now: number, bandIndex = -1): number {
    let n = 0;
    const lo = bandIndex >= 0 ? this.bands[bandIndex].start : 0;
    const hi = bandIndex >= 0 ? lo + this.bands[bandIndex].cap : this.capacity;
    for (let i = lo; i < hi; i++) if (this.deathAt[i] > now) n++;
    return n;
  }

  /** Allocations refused / slots recycled while still alive, per band name. */
  stats(): Record<string, { dropped: number; recycled: number; cap: number }> {
    const out: Record<string, { dropped: number; recycled: number; cap: number }> = {};
    this.bands.forEach((b, i) => { out[this.names[i]] = { dropped: b.dropped, recycled: b.recycled, cap: b.limit }; });
    return out;
  }

  /** Forget every particle (match change, lab reset). */
  clear(): void {
    this.deathAt.fill(-Infinity);
    for (const b of this.bands) {
      b.cursor = 0;
      b.dirtyLo = b.start;
      b.dirtyHi = b.start + b.cap - 1;
    }
  }
}
