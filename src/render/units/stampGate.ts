/**
 * Units stage 12: adaptive stamp gate for squads. In a running battle most squads move (the 8x
 * overview hold: 85-90 % of drawn squads, ~5 % kept), so stamping them costs more than the few
 * skips save (+0.55 ms). The gate counts, over a window of about a second, how many squads that
 * were stamped could be skipped; under OFF_BELOW it stops stamping squads, and probes again every
 * PROBE_EVERY frames for one window, turning back on at ON_ABOVE or more (hysteresis: no flapping
 * around one threshold). Vehicles and guns are not gated (their kept share stays high).
 */

/** Frames per measuring window (~1 s at 60 fps). */
export const WINDOW = 60;
/** While off: frames between probes (one window each). */
export const PROBE_EVERY = 240;
export const OFF_BELOW = 0.1;
export const ON_ABOVE = 0.15;

export class StampGate {
  /** Squads are stamped (and may be skipped) while this is true (or during a probe window). */
  private on = true;
  private probing = false;
  private frames = 0;
  private considered = 0;
  private kept = 0;
  private sinceProbe = 0;

  /** Stamp squads this frame? */
  get active(): boolean {
    return this.on || this.probing;
  }

  /** One frame's squads: how many were stamped or checked, how many were skipped. */
  frame(considered: number, kept: number): void {
    if (!this.active) {
      if (++this.sinceProbe >= PROBE_EVERY) {
        this.probing = true;
        this.sinceProbe = 0;
        this.reset();
      }
      return;
    }
    this.considered += considered;
    this.kept += kept;
    if (++this.frames < WINDOW) return;
    const share = this.considered > 0 ? this.kept / this.considered : 1;
    if (this.probing) {
      this.probing = false;
      this.on = share >= ON_ABOVE;
    } else if (share < OFF_BELOW) this.on = false;
    this.reset();
  }

  private reset(): void {
    this.frames = 0;
    this.considered = 0;
    this.kept = 0;
  }
}
