/**
 * Recent explosions remembered for blast deaths (split out of unitArt.ts, 5.1; behaviour unchanged):
 * (x, z, radius, time) per slot in a ring.
 */

const BLAST_SLOTS = 32;
const BLAST_WINDOW_S = 0.6;
/** Smallest blast radius (m) that throws a soldier. */
const BLAST_MIN_R = 6;

export class BlastMemory {
  private readonly blasts = new Float32Array(BLAST_SLOTS * 4).fill(-1e9);
  private at = 0;

  /** Remember an explosion at time `now` (blast deaths nearby in the next moment). */
  note(x: number, z: number, radius: number, now: number): void {
    if (radius < BLAST_MIN_R) return;
    const o = this.at * 4;
    this.blasts[o] = x;
    this.blasts[o + 1] = z;
    this.blasts[o + 2] = radius;
    this.blasts[o + 3] = now;
    this.at = (this.at + 1) % BLAST_SLOTS;
  }

  /** The centre of a recent explosion whose blast reaches (x, z) at time `now`, or null. */
  near(x: number, z: number, now: number): { x: number; z: number } | null {
    for (let i = 0; i < BLAST_SLOTS; i++) {
      const o = i * 4;
      if (now - this.blasts[o + 3] > BLAST_WINDOW_S) continue;
      const r = this.blasts[o + 2] * 1.2;
      if ((x - this.blasts[o]) ** 2 + (z - this.blasts[o + 1]) ** 2 < r * r) return { x: this.blasts[o], z: this.blasts[o + 1] };
    }
    return null;
  }
}
