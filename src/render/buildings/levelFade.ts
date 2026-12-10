/**
 * Time-based cross-fade between building levels (5.0 perf, hand-over at 10 px/m): when a building
 * changes level it dissolves from one to the other over FADE_SECONDS of real time with the dither
 * the levels already share, then draws one level only. So a camera resting anywhere shows no
 * stipple, and two levels draw only during a fade (the scale-band blend drew both for every
 * building inside the band). Entering or leaving the view, a jump of more than one level, and a
 * camera jump (the building's scale changing by more than JUMP_RATIO in one rebuild) switch at
 * once. Pure: real time comes in as an argument.
 */

export const FADE_SECONDS = 0.3;
/** Scale change in one rebuild treated as a camera cut (no fade). */
export const JUMP_RATIO = 1.25;

/** What to draw: level `finer` with weight `w` (dither cells), the next coarser level with the rest. */
export interface LevelDraw {
  readonly finer: number;
  readonly w: number;
}

interface Fade {
  readonly from: number;
  readonly to: number;
  readonly t0: number;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

export class LevelFades {
  /** Level each building settled on (-1 none). */
  private settled: Int8Array;
  private readonly fades = new Map<number, Fade>();

  constructor(n: number, private readonly seconds = FADE_SECONDS) {
    this.settled = new Int8Array(n).fill(-1);
  }

  /** Any building mid-fade (the caller keeps rebuilding until none is). */
  get pending(): boolean {
    return this.fades.size > 0;
  }

  /** Forget every building's level (the layers were rebuilt or resized). */
  reset(n: number): void {
    this.settled = new Int8Array(n).fill(-1);
    this.fades.clear();
  }

  /** Building i's target level at real time `now` (s); `jump`: switch without a fade. */
  draw(i: number, target: number, now: number, jump: boolean): LevelDraw {
    const from = this.settled[i];
    let f = this.fades.get(i);
    if (f && f.to !== target) {
      if (f.from === target && Math.abs(target - f.to) === 1 && !jump && target >= 0) {
        // Reversal: run back from the same mix (the smoothstep is symmetric).
        const p = Math.min(1, (now - f.t0) / this.seconds);
        f = { from: f.to, to: target, t0: now - (1 - p) * this.seconds };
        this.fades.set(i, f);
      } else {
        this.fades.delete(i);
        f = undefined;
        this.settled[i] = target;
        return { finer: target, w: 1 };
      }
    }
    if (!f) {
      if (from === target) return { finer: target, w: 1 };
      if (jump || from < 0 || target < 0 || Math.abs(target - from) !== 1) {
        this.settled[i] = target;
        return { finer: target, w: 1 };
      }
      f = { from, to: target, t0: now };
      this.fades.set(i, f);
    }
    const p = Math.min(1, Math.max(0, (now - f.t0) / this.seconds));
    if (p >= 1) {
      this.fades.delete(i);
      this.settled[i] = f.to;
      return { finer: f.to, w: 1 };
    }
    const finer = Math.min(f.from, f.to);
    return { finer, w: f.to === finer ? smooth(p) : 1 - smooth(p) };
  }
}
