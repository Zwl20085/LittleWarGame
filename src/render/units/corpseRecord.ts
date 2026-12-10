import { AnimTracks, packAnim } from './animClips';
import type { DeadEntry } from './deadField';
import type { InstanceLayer } from './instanceLayer';
import type { ClipDef } from './manifest';

/**
 * One fallen soldier in the corpse field (units stage 12): plain numbers in one reusable object,
 * so a death allocates nothing once the pool is warm (it was an AnimTracks, a Float64Array, two
 * arrays and a closure per body). Records come back to the pool when the field drops them
 * (DeadField's onDrop) and are refilled by set().
 */
export class CorpseRecord implements DeadEntry {
  x = 0;
  y = 0;
  z = 0;
  born = 0;
  fadeAt = Infinity;
  lod = -1;
  slot?: number;
  /** Facing as cos / sin. */
  private c = 1;
  private s = 0;
  /** Clock state at the fall (one AnimTracks entry, see animClips.ts). */
  private cur = 0;
  private t0 = 0;
  private rate = 1;
  private prev = 0;
  private prevT0 = 0;
  private prevRate = 1;
  private tSwitch = 0;
  /** Tint rgb, shade, dirt, build x scale, height x scale. */
  private readonly look = new Float64Array(7);
  private variant = 0;

  constructor(private readonly clips: readonly ClipDef[], private readonly fps: number) {}

  /** Refill for a new body: place, facing (cos, sin), the death clock (`t`, entry 0) and its look. */
  set(x: number, y: number, z: number, c: number, s: number, born: number, t: AnimTracks, look: ArrayLike<number>, variant: number): this {
    this.x = x; this.y = y; this.z = z; this.c = c; this.s = s;
    this.born = born; this.fadeAt = Infinity; this.lod = -1; this.slot = -1;
    this.cur = t.cur[0]; this.t0 = t.t0[0]; this.rate = t.rate[0];
    this.prev = t.prev[0]; this.prevT0 = t.prevT0[0]; this.prevRate = t.prevRate[0]; this.tSwitch = t.tSwitch[0];
    for (let i = 0; i < 7; i++) this.look[i] = look[i];
    this.variant = variant;
    return this;
  }

  /** This body into slot i: place, clocks relative to `base`, tint, variety and shape (slim record). */
  write(l: InstanceLayer, i: number, base: number): void {
    const [p, a, b, c, tint, v] = l.arrays;
    p[i * 4] = this.x;
    p[i * 4 + 1] = this.y;
    p[i * 4 + 2] = this.z;
    p[i * 4 + 3] = Math.atan2(this.s, this.c);
    const t = SCRATCH;
    t.cur[0] = this.cur; t.t0[0] = this.t0; t.rate[0] = this.rate;
    t.prev[0] = this.prev; t.prevT0[0] = this.prevT0; t.prevRate[0] = this.prevRate; t.tSwitch[0] = this.tSwitch;
    packAnim(a, b, c, i * 4, this.clips, t, 0, this.variant, this.fadeAt, base, this.fps);
    const k = this.look;
    tint[i * 3] = k[0];
    tint[i * 3 + 1] = k[1];
    tint[i * 3 + 2] = k[2];
    v[i * 4] = k[3];
    v[i * 4 + 1] = k[4];
    v[i * 4 + 2] = k[5];
    v[i * 4 + 3] = k[6];
  }
}

/** Clock scratch for write() (one entry; packAnim reads it at once). Module-private, not shared state. */
const SCRATCH = new AnimTracks(1);
