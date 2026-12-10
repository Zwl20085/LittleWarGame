/**
 * Persistent instance slots of one InstanceLayer (5.0 Phase 4 stage 6). A layer's instances are
 * [0, persistent) kept across frames — frozen squads, gun crews, staff groups, parked vehicles,
 * written once — followed by the transient instances re-appended this frame. One draw call per
 * layer as before (count = persistent + transient).
 *
 * During a frame instances are only ever appended (transient); keeping and releasing are queued
 * and applied in settle() at the layer's end():
 *   keep(i)    the transient instance i (drawn this frame) stays from now on: swapped down to the
 *              first transient index, which becomes persistent;
 *   release(s) a persistent slot is freed: the last persistent slot moves into the hole and the
 *              last transient instance fills the gap the move leaves (swap-remove both ways).
 * So the persistent region is always dense: no holes, no fragmentation however long the battle.
 * settle() reports the lowest persistent slot it rewrote, so the layer uploads only
 * [min(that, persistent), count) — nothing at all when nothing changed and nothing is awake.
 */

export interface Slot {
  /** Index in the layer: persistent slot once kept, the transient index while pending; -1 freed. */
  index: number;
  state: SlotState;
}

type SlotState = 'pending' | 'kept' | 'free';

/** Copy instance `src` over instance `dst` (all per-instance data of the layer). */
export type CopyInstance = (dst: number, src: number) => void;

export class SlotRegion {
  /** Persistent slots [0, persistent). */
  persistent = 0;
  private readonly owners: Slot[] = [];
  /** This frame's keeps in order (cancelled ones stay, marked free, and are skipped). */
  private readonly promote: Slot[] = [];
  /** Pending keep by its transient index (swaps re-point it in O(1)). */
  private readonly pendingAt = new Map<number, Slot>();
  /** Kept slots to free at the next settle (a set: releasing twice is one free). */
  private readonly free = new Set<Slot>();

  /** Keep transient instance i (written this frame) from the next settle() on. */
  keep(i: number): Slot {
    const s: Slot = { index: i, state: 'pending' };
    this.promote.push(s);
    this.pendingAt.set(i, s);
    return s;
  }

  /** Free a kept slot (or cancel a pending keep) at the next settle(). O(1). */
  release(s: Slot): void {
    if (s.state === 'pending') {
      if (this.pendingAt.get(s.index) === s) this.pendingAt.delete(s.index);
      s.state = 'free';
      s.index = -1;
    } else if (s.state === 'kept') {
      this.free.add(s);
    }
  }

  /** Drop every slot (layer cleared): kept and pending handles become free. */
  clear(): void {
    for (const s of this.owners) { s.state = 'free'; s.index = -1; }
    for (const s of this.promote) { s.state = 'free'; s.index = -1; }
    this.owners.length = 0;
    this.promote.length = 0;
    this.pendingAt.clear();
    this.free.clear();
    this.persistent = 0;
  }

  get pending(): boolean {
    return this.promote.length > 0 || this.free.size > 0;
  }

  /**
   * Apply this frame's keeps and frees to a layer holding `n` instances (persistent + transient);
   * `copy` moves instance data, `scratch` is a free index >= n for swaps. Returns the new count
   * and the lowest drawn slot rewritten (Infinity if none): every slot below the new count that
   * settle() wrote is >= dirtyFrom.
   */
  settle(n: number, copy: CopyInstance, scratch: number): { count: number; dirtyFrom: number } {
    let dirty = Infinity;
    for (const s of this.promote) {
      if (s.state !== 'pending') continue;
      const t = s.index;
      const p = this.persistent;
      this.pendingAt.delete(t);
      if (t !== p) {
        // Swap transient t with the first transient p (which may itself be pending).
        copy(scratch, p);
        copy(p, t);
        copy(t, scratch);
        const o = this.pendingAt.get(p);
        if (o) {
          this.pendingAt.delete(p);
          o.index = t;
          this.pendingAt.set(t, o);
        }
      }
      s.index = p;
      s.state = 'kept';
      this.owners[p] = s;
      this.persistent = p + 1;
      dirty = Math.min(dirty, p);
    }
    this.promote.length = 0;
    this.pendingAt.clear();
    for (const s of this.free) {
      if (s.state !== 'kept') continue;
      const h = s.index;
      const last = this.persistent - 1;
      if (h !== last) {
        copy(h, last);
        const moved = this.owners[last];
        this.owners[h] = moved;
        moved.index = h;
        dirty = Math.min(dirty, h);
      }
      this.owners.length = last;
      this.persistent = last;
      s.state = 'free';
      s.index = -1;
      // The old last persistent slot is now a gap before the transient run: fill it with the
      // last transient instance (none: the count just shrinks). That rewrites slot `last`, which
      // may lie below the old transient start: report it, or the GPU keeps the freed instance.
      if (n - 1 !== last) {
        copy(last, n - 1);
        dirty = Math.min(dirty, last);
      }
      n--;
    }
    this.free.clear();
    return { count: n, dirtyFrom: dirty };
  }
}
