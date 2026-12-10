import type { InstanceLayer } from '../units/instanceLayer';
import type { Slot } from '../units/slotRegion';

/**
 * What each building currently shows (5.0 Phase 5, stage 3): a signature of its level, fade
 * step and damage state, and the persistent instance slots it holds in the draw layers. A camera
 * move recomputes the signatures and touches only the buildings whose signature changed: their
 * slots are released and their new instances appended and kept (units' InstanceLayer slots), so
 * a pan costs the buildings entering or leaving a level, not a refill of every instance.
 */
export class ShownInstances {
  private sig: Int32Array;
  private slots: ([InstanceLayer, Slot][] | null)[];

  constructor(n: number) {
    this.sig = new Int32Array(n).fill(NONE);
    this.slots = new Array(n).fill(null);
  }

  /** Signature of a building drawn at `level` (-1 culled) with fade step `q` (0..16) in `state`. */
  static signature(level: number, q: number, state: number): number {
    return level < 0 ? NONE : (state * 3 + level) * 17 + q;
  }

  /** Level building i shows now (-1 none). */
  levelOf(i: number): number {
    const g = this.sig[i];
    return g < 0 ? -1 : Math.floor(g / 17) % 3;
  }

  /** State building i was drawn in (-1 none; 3: a ruin drawn with its fine modules). */
  stateOf(i: number): number {
    const g = this.sig[i];
    return g < 0 ? -1 : Math.floor(Math.floor(g / 17) / 3);
  }

  unchanged(i: number, sig: number): boolean {
    return this.sig[i] === sig;
  }

  /** Release building i's instances (applied at each layer's end()) and record its new signature. */
  replace(i: number, sig: number): void {
    const held = this.slots[i];
    if (held) for (const [layer, s] of held) layer.release(s);
    this.slots[i] = sig === NONE ? null : [];
    this.sig[i] = sig;
  }

  /** Keep instances [from, from + n) of `layer`, appended this frame for building i. */
  keep(i: number, layer: InstanceLayer, from: number, n = 1): void {
    const held = this.slots[i] ?? (this.slots[i] = []);
    for (let j = 0; j < n; j++) held.push([layer, layer.keep(from + j)]);
  }

  /** Forget everything (the layers were rebuilt empty). */
  reset(n: number): void {
    this.sig = new Int32Array(n).fill(NONE);
    this.slots = new Array(n).fill(null);
  }

  /** Buildings currently holding instances (stats, tests). */
  get held(): number {
    let c = 0;
    for (const s of this.slots) if (s) c++;
    return c;
  }
}

const NONE = -1;
