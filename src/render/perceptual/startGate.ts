/**
 * Start gate (hitch fix): the match is held behind a "preparing battlefield" overlay until the art has
 * loaded and the shader pre-warm has drawn every program x vertex layout once (shaderWarm.ts), so the
 * warm's synchronous compile work happens behind the overlay instead of as a freeze in play. A hard
 * timeout releases the hold whatever happens: the game never hangs on it.
 */
export const START_GATE_TIMEOUT_MS = 20000;

export type StartGateState = 'hold' | 'ready' | 'timeout' | 'released';

export class StartGate {
  private released = false;
  private releasedAt = 0;
  /** Start of the timeout clock: construction, or the first `started` update after a not-started one. */
  private clockFrom: number;

  constructor(private readonly startedAt: number, private readonly timeoutMs = START_GATE_TIMEOUT_MS) {
    this.clockFrom = startedAt;
  }

  get held(): boolean {
    return !this.released;
  }

  /** Time from construction to release (ms); 0 while held. */
  get waitedMs(): number {
    return this.released ? this.releasedAt - this.startedAt : 0;
  }

  /**
   * Per frame: 'hold' while waiting, 'ready' / 'timeout' on the frame it releases, then 'released'.
   * `started`: loading is over (the sim host is ready); the hard timeout counts from then, so a slow
   * terrain build or worker start never eats the warm's time. The hold stays until then even if the art is
   * done first: the worker plays the opening second of the war before it is ready (sim.openMatch).
   */
  update(now: number, ready: boolean, started = true): StartGateState {
    if (this.released) return 'released';
    if (!started) this.clockFrom = Number.NaN;
    else if (Number.isNaN(this.clockFrom)) this.clockFrom = now;
    if (started && (ready || now - this.clockFrom >= this.timeoutMs)) {
      this.released = true;
      this.releasedAt = now;
      return ready ? 'ready' : 'timeout';
    }
    return 'hold';
  }
}
