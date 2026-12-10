/**
 * Budgeted spawning of the simulation's effect events (5.0 battle-smoke pass): a snapshot brings a
 * frame's worth of events (often a whole barrage) at once; they are queued and spawned over the
 * following frames, oldest first, at most a time budget per frame, each with the effect time it
 * arrived at (so a puff spawned a frame late starts where it would have been). An event never
 * waits longer than the max age: overdue ones are spawned past the budget. A ring of fixed size,
 * no allocation; when full, `push` refuses and the caller spawns the event at once.
 */
export class FxEventQueue<T> {
  private readonly ev: (T | undefined)[];
  private readonly tick: Int32Array;
  private readonly index: Int32Array;
  private readonly at: Float64Array;
  private readonly wall: Float64Array;
  private head = 0;
  private n = 0;

  constructor(capacity = 4096) {
    this.ev = new Array<T | undefined>(capacity);
    this.tick = new Int32Array(capacity);
    this.index = new Int32Array(capacity);
    this.at = new Float64Array(capacity);
    this.wall = new Float64Array(capacity);
  }

  get size(): number {
    return this.n;
  }

  /** Queue an event (sim tick, order in the tick, effect time and wall clock ms at arrival); false when full. */
  push(e: T, tick: number, index: number, fxTime: number, wallMs: number): boolean {
    const cap = this.ev.length;
    if (this.n >= cap) return false;
    const i = (this.head + this.n) % cap;
    this.ev[i] = e;
    this.tick[i] = tick;
    this.index[i] = index;
    this.at[i] = fxTime;
    this.wall[i] = wallMs;
    this.n++;
    return true;
  }

  /**
   * Hand events to `handle` oldest first until the queue is empty, or `budgetMs` (measured with
   * `clock`) is spent and the oldest left arrived less than `maxAgeMs` before `wallNow`. At least
   * one event per call. Returns how many were handled.
   */
  drain(wallNow: number, budgetMs: number, maxAgeMs: number, clock: () => number, handle: (e: T, tick: number, index: number, fxTime: number) => void): number {
    const cap = this.ev.length;
    const t0 = clock();
    let done = 0;
    while (this.n > 0) {
      const i = this.head;
      if (done > 0 && clock() - t0 >= budgetMs && wallNow - this.wall[i] < maxAgeMs) break;
      const e = this.ev[i] as T;
      this.ev[i] = undefined;
      this.head = (i + 1) % cap;
      this.n--;
      handle(e, this.tick[i], this.index[i], this.at[i]);
      done++;
    }
    return done;
  }

  clear(): void {
    for (let k = 0; k < this.n; k++) this.ev[(this.head + k) % this.ev.length] = undefined;
    this.head = 0;
    this.n = 0;
  }
}

/** Spawn budget per frame and the longest an event may wait (ms of wall time). */
export const SPAWN = {
  budgetMs: 0.3,
  maxAgeMs: 50,
  /** Tracers, muzzles and ricochets farther than this many view extents from the view centre are dropped (invisible). */
  offscreenK: 2,
} as const;

/** What the spawner needs from FxRouter (no import cycle). */
export interface SpawnHost<E> {
  readonly view: { readonly cx: number; readonly cz: number; readonly ext: number };
  readonly sys: { readonly now: number };
  clock: () => number;
  /** The effect time the current spawn is stamped with (null: now). */
  spawnAt: number | null;
  handle(e: E, tick: number, index: number): void;
}

/** A simulation effect event's position(s), for the off-screen test. */
interface Located {
  readonly t: string;
  readonly pos?: { readonly x: number; readonly z: number };
  readonly from?: { readonly x: number; readonly z: number };
  readonly to?: { readonly x: number; readonly z: number };
}

/**
 * The router's event intake: `handleAll` queues a snapshot's events (or spawns at once when the
 * queue is off or full), drops off-screen transient ones; `drain` (once per frame, before the
 * system update) spawns them within SPAWN.budgetMs, oldest first, stamped with their arrival time.
 */
export class EventSpawner<E extends Located> {
  readonly queue = new FxEventQueue<E>(4096);
  /** false: every event is spawned in handleAll, as before (the A/B of the queue). */
  enabled = true;
  dropped = 0;
  private readonly handleAt = (e: E, tick: number, index: number, at: number): void => {
    this.host.spawnAt = at;
    this.host.handle(e, tick, index);
  };

  constructor(private readonly host: SpawnHost<E>) {}

  handleAll(events: readonly E[], tick: number): void {
    const h = this.host;
    const wall = h.clock();
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (this.offscreen(e)) {
        this.dropped++;
        continue;
      }
      if (!this.enabled || !this.queue.push(e, tick, i, h.sys.now, wall)) h.handle(e, tick, i);
    }
  }

  drain(): void {
    const h = this.host;
    if (this.queue.size > 0) this.queue.drain(h.clock(), SPAWN.budgetMs, SPAWN.maxAgeMs, h.clock, this.handleAt);
    h.spawnAt = null;
  }

  /** Transient events (tracer, muzzle, ricochet) wholly far outside the view: nothing of them would be seen. */
  private offscreen(e: E): boolean {
    if (e.t !== 'tracer' && e.t !== 'muzzle' && e.t !== 'ricochet') return false;
    return e.t === 'tracer' ? this.outside(e.from) && this.outside(e.to) : this.outside(e.pos);
  }

  private outside(p: { readonly x: number; readonly z: number } | undefined): boolean {
    const v = this.host.view;
    const m = v.ext * SPAWN.offscreenK;
    return !p || Math.abs(p.x - v.cx) > m || Math.abs(p.z - v.cz) > m;
  }
}