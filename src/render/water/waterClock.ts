/**
 * Shader clock of the 5.0 water (ripples, flow, foam, shoreline, winter ice, reed sway). It runs on
 * frame time and wraps at WATER_TIME_WRAP s so float precision holds in long matches. A capture pins
 * it (`set(t)`: the value is exactly `t` and stops advancing); `set(null)` resumes from that value,
 * so there is no jump. Same contract as VegetationArt.setWindTime.
 */
export const WATER_TIME_WRAP = 3600;

export class WaterClock {
  /** Shared with the materials as their time uniform. */
  readonly uniform = { value: 0 };
  private pinned = false;

  get isPinned(): boolean {
    return this.pinned;
  }

  /** Advance by `dt` seconds unless pinned. */
  advance(dt: number): void {
    if (!this.pinned) this.uniform.value = (this.uniform.value + dt) % WATER_TIME_WRAP;
  }

  /** Pin to `t` seconds (exact, not wrapped), or resume from the pinned value with `null`. */
  set(t: number | null): void {
    if (t === null) {
      this.pinned = false;
      return;
    }
    if (!Number.isFinite(t)) throw new Error(`water time must be finite, got ${t}`);
    this.pinned = true;
    this.uniform.value = t;
  }
}
