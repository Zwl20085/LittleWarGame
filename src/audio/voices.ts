/**
 * One-shot voice budget (pure, unit-tested; the Mixer owns the Web Audio side). A fixed
 * number of slots, per-category caps, and priority stealing: a new sound takes a free slot,
 * else the lowest-priority voice closest to finishing (never one of higher priority). When
 * the pool is busy, faint low-priority sounds are refused outright so loud and important
 * ones keep their headroom. A category at its cap gives up a voice of lower priority, or one
 * already past its body (recorded reports carry seconds of tail), but never a fresh equal one.
 * No allocation per claim.
 */

/** Hard cap on concurrent one-shot voices (loops and music are separate). */
export const MAX_VOICES = 48;
/** Above this many active voices, faint background sounds are refused. */
export const BUSY_VOICES = 36;
/** "Faint" for the busy rule. */
export const FAINT_GAIN = 0.06;

/** Priorities: danger warnings > own events > nearby fire > distant background. */
export const PRIO = { distant: 0, near: 1, own: 2, danger: 3 } as const;

/** Result of a claim: `slot` < 0 = refused; `victim` >= 0 = a voice to stop first. */
export interface Claim {
  slot: number;
  victim: number;
}

export class VoicePool {
  readonly end: Float64Array;
  /** When a voice has said its piece: past this it may be cut for a new one of its category. */
  readonly body: Float64Array;
  readonly prio: Int8Array;
  readonly cat: Int16Array;
  peak = 0;
  dropped = 0;
  stolen = 0;
  private readonly claimOut: Claim = { slot: -1, victim: -1 };

  constructor(readonly size = MAX_VOICES, readonly busy = BUSY_VOICES) {
    this.end = new Float64Array(size);
    this.body = new Float64Array(size);
    this.prio = new Int8Array(size);
    this.cat = new Int16Array(size);
  }

  active(now: number): number {
    let n = 0;
    for (let i = 0; i < this.size; i++) if (this.end[i] > now) n++;
    return n;
  }

  catCount(now: number, cat: number): number {
    let n = 0;
    for (let i = 0; i < this.size; i++) if (this.end[i] > now && this.cat[i] === cat) n++;
    return n;
  }

  /** Find a slot for a sound; the returned object is reused by the next call. */
  claim(now: number, prio: number, cat: number, catMax: number, gain: number): Claim {
    const out = this.claimOut;
    out.slot = -1;
    out.victim = -1;
    if (this.catCount(now, cat) >= catMax) {
      const v = this.spent(now, prio, cat);
      if (v < 0) this.dropped++;
      else {
        this.stolen++;
        out.slot = v;
        out.victim = v;
      }
      return out;
    }
    let free = -1;
    let active = 0;
    let victim = -1;
    for (let i = 0; i < this.size; i++) {
      if (this.end[i] <= now) {
        if (free < 0) free = i;
        continue;
      }
      active++;
      const p = this.prio[i];
      if (p <= prio && (victim < 0 || p < this.prio[victim] || (p === this.prio[victim] && this.end[i] < this.end[victim]))) victim = i;
    }
    if (active >= this.busy && prio <= PRIO.near && gain < FAINT_GAIN) {
      this.dropped++;
      return out;
    }
    if (free >= 0) {
      out.slot = free;
      this.peak = Math.max(this.peak, active + 1);
      return out;
    }
    if (victim < 0) {
      this.dropped++;
      return out;
    }
    this.stolen++;
    out.slot = victim;
    out.victim = victim;
    this.peak = Math.max(this.peak, active);
    return out;
  }

  /** The voice of a full category that a new sound may replace (-1 = none). */
  private spent(now: number, prio: number, cat: number): number {
    let at = -1;
    for (let i = 0; i < this.size; i++) {
      if (this.end[i] <= now || this.cat[i] !== cat || this.prio[i] > prio) continue;
      if (this.prio[i] === prio && this.body[i] > now) continue;
      if (at < 0 || this.prio[i] < this.prio[at] || (this.prio[i] === this.prio[at] && this.body[i] < this.body[at])) at = i;
    }
    return at;
  }

  /** Record a started voice in its slot (`body`: when its tail begins, default never). */
  commit(slot: number, end: number, prio: number, cat: number, body = end): void {
    this.end[slot] = end;
    this.body[slot] = Math.min(body, end);
    this.prio[slot] = prio;
    this.cat[slot] = cat;
  }
}
