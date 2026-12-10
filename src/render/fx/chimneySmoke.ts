import { NEVER, REC, REC_FLOATS } from './layout';
import type { Season } from '../vegetation/manifest';
import { CHIMNEY_LOOKS, CHIMNEY_LOOKS_R3, CHIMNEY_LOOKS_V2, CHIMNEY_ZOOM, pageSeason, POT_KIND, smokeShare, type ChimneyLooks, type WispLook } from './chimneyLooks';
import type { Vec3 } from './motion';
import { preAge } from './preAge';
import { ATLAS } from './proceduralAtlas';
import { hashFinal, hashMix } from './rng';

/**
 * Chimney smoke over a town (5.0 Phase 5, stage 4): soft columns rising from the house pots of
 * the buildings in view and a darker, larger plume from every factory stack (looks in
 * chimneyLooks.ts), leaning and shearing with the prevailing wind (the smoke shader's wind and
 * light), fading out. About half the house chimneys smoke, chosen per chimney from its position,
 * so the same houses smoke every time the town is seen. Each smoking
 * chimney runs a fixed schedule on the effect clock (its own period, phase and density), so a
 * chimney that comes into full detail is pre-warmed into a whole plume at once (backdated
 * spawns; also while the war is paused) and then continues seamlessly. Off on the low tier, with
 * the smoke setting at 0 and at the overview zoom. Pure bookkeeping: wisps go to a sink (the
 * chimney layer of FxSystem, one draw call).
 */

/** The chimney pots of the buildings at full detail (BuildingArt, src/render/buildings). */
export interface ChimneySource {
  /** Changes whenever the list chimneyTops() returns may have changed. */
  readonly chimneyVersion: number;
  /** Writes [x, y, z, kind] per pot into `out` (kind: POT_KIND, chimneyLooks.ts); returns the pot count. */
  chimneyTops(out: Float32Array): number;
}

/** Receives one wisp record (layout.ts); `clear` kills every wisp (the layer went off). */
export interface WispSink {
  spawn(rec: Float32Array): boolean;
  clear(): void;
  /** The wisp slots needed right now; called before any spawn of the frame (the layer sizes its live range). */
  reserve?(slots: number): void;
}

/** What the emitter needs to know about the frame. */
export interface ChimneyView {
  /** Effect clock (s) and its step this frame (0 while paused). */
  readonly now: number;
  readonly dt: number;
  /** Screen pixels per metre at the view centre. */
  readonly ppm: number;
  /** Quality tier (0 high, 1 medium, 2 low). */
  readonly tier: number;
  /** Player smoke setting (0 off … 1.5). */
  readonly smoke: number;
}

export const CHIMNEY_SMOKE = {
  /** Most pots read from the buildings (BuildingArt lists at most 192 buildings / 384 pots). */
  maxPots: 384,
  /**
   * Wisp slots of the chimney layer: the 384-pot worst case in winter (62 % smoking houses, 65
   * house wisps alive each) plus two dozen factory stacks (235 each) fits without early recycling.
   */
  poolCap: 22528,
  /** Back on above CHIMNEY_ZOOM.ppmOff x `ppmHyst` once off. */
  ppmHyst: 1.1,
  /** Medium tier: this many wisps per chimney. */
  mediumRate: 0.6,
  /** Per-chimney density (opacity and size multiplier) range. */
  density: [0.75, 1.2] as const,
  /** A chimney that comes into view fades its plume in over this many seconds (while the war runs). */
  appearFade: 1.5,
  /** While the chimney list keeps changing (a camera move), re-read it at most once per this many frames. */
  rereadEvery: 6,
  /** Positions are quantised to this (m) before hashing: the choice is stable per chimney. */
  quant: 0.5,
} as const;

/** Wisp slots one chimney of look `w` can have alive at `rate`. */
const slotsPer = (w: WispLook, rate: number): number => Math.ceil(w.life[1] / (w.period[0] / rate)) + 1;
/** The stable per-chimney seed. */
function potSeed(x: number, z: number): number {
  const q = CHIMNEY_SMOKE.quant;
  return hashFinal(hashMix(hashMix(0x51c0ffee, Math.round(x / q)), Math.round(z / q)));
}

const unit = (h: number): number => h / 4294967296;
const lerp = (r: readonly [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;

/**
 * Does the house chimney at (x, z) smoke, with `share` of houses smoking? Stable per chimney, and
 * monotone in the share: a chimney smoking in summer also smokes in winter.
 */
export function chimneySmokes(x: number, z: number, share = smokeShare('summer')): boolean {
  return seedSmokes(potSeed(x, z), share);
}

const seedSmokes = (s: number, share: number): boolean => unit(hashFinal(hashMix(s, 7))) < share;

/** `?chimneys=off` (A/B perf runs measure the chimney smoke against this). */
export function chimneysOff(search: string): boolean {
  return new URLSearchParams(search).get('chimneys') === 'off';
}

/** Binary search of `key` in the first `n` entries of sorted `a`. */
function has(a: Uint32Array, n: number, key: number): boolean {
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = a[mid];
    if (v === key) return true;
    if (v < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

export class ChimneySmoke {
  private readonly raw = new Float32Array(CHIMNEY_SMOKE.maxPots * 4);
  /** Smoking chimneys: x, y, z (4th unused); stack (1) or house (0); seed; fresh (pre-warm on the next emission). */
  private readonly pot = new Float32Array(CHIMNEY_SMOKE.maxPots * 4);
  private readonly stack = new Uint8Array(CHIMNEY_SMOKE.maxPots);
  private readonly seed = new Uint32Array(CHIMNEY_SMOKE.maxPots);
  private readonly fresh = new Uint8Array(CHIMNEY_SMOKE.maxPots);
  /** Per chimney: seconds between wisps at the full rate, phase (fraction of the period), density. */
  private readonly period = new Float32Array(CHIMNEY_SMOKE.maxPots);
  private readonly phase = new Float32Array(CHIMNEY_SMOKE.maxPots);
  private readonly density = new Float32Array(CHIMNEY_SMOKE.maxPots);
  private sorted = new Uint32Array(CHIMNEY_SMOKE.maxPots);
  private sortedNext = new Uint32Array(CHIMNEY_SMOKE.maxPots);
  private sortedN = 0;
  private readonly rec = new Float32Array(REC_FLOATS);
  private n = 0;
  private stacks = 0;
  private potsRead = 0;
  private version = NaN;
  private source: ChimneySource | null = null;
  private last = -Infinity;
  private live = false;
  private sinceRead = 0;
  private rate = 1;
  /** Per-wisp hash state and its draw (a bound field: no closure per wisp). */
  private h = 0;
  private readonly rnd = (): number => {
    this.h = hashFinal(hashMix(this.h, 0x9e3779b9));
    return unit(this.h);
  };
  /** Is the layer drawn this frame (the owner hides the mesh otherwise)? */
  shown = false;
  /** The looks drawn (CHIMNEY_LOOKS; the A/B swaps in CHIMNEY_LOOKS_V2, then switches the layer off and on). */
  looks: ChimneyLooks = CHIMNEY_LOOKS;
  /** Pots for which this returns true do not smoke (battle smoke: houses in a burning town); null: none. */
  suppress: ((x: number, z: number) => boolean) | null = null;
  private forceRead = false;
  /** Both looks, reachable from the page for the A/B script (`smoke.looks = smoke.lookSets.v2`). */
  readonly lookSets = { current: CHIMNEY_LOOKS, v2: CHIMNEY_LOOKS_V2, r3: CHIMNEY_LOOKS_R3 } as const;

  /** Share of house chimneys smoking (by season). */
  private readonly share: number;

  /**
   * `wind`: the prevailing wind the shaders use (pre-aged wisps continue their paths in it);
   * `season`: the page's (`?season=`) by default.
   */
  constructor(private readonly sink: WispSink, private readonly wind: Vec3 = { x: 0, y: 0, z: 0 }, season: Season = pageSeason()) {
    this.share = smokeShare(season);
  }

  /** Re-read the pots on the next update (the suppression changed). */
  invalidate(): void {
    this.forceRead = true;
  }

  /** Smoking chimneys (houses and stacks) in the current list. */
  get count(): number {
    return this.n;
  }

  /** Wisp slots the current chimneys can have alive at once (the owner sizes the pool's live range). */
  get needSlots(): number {
    return (this.n - this.stacks) * slotsPer(this.looks.house, this.rate) + this.stacks * slotsPer(this.looks.stack, this.rate);
  }

  /** Pots read from the buildings at the last re-read. */
  get pots(): number {
    return this.potsRead;
  }

  update(src: ChimneySource | null, v: ChimneyView): void {
    const hyst = this.shown ? 1 : CHIMNEY_SMOKE.ppmHyst;
    const on = src !== null && v.tier < 2 && v.smoke > 0 && v.ppm >= CHIMNEY_ZOOM.ppmOff * hyst;
    if (!on) {
      this.goOff();
      return;
    }
    this.shown = true;
    this.sinceRead++;
    this.rate = v.tier >= 1 ? CHIMNEY_SMOKE.mediumRate : 1;
    const forced = !this.live || src !== this.source || v.now < this.last || this.forceRead;
    if (forced || (src.chimneyVersion !== this.version && this.sinceRead >= CHIMNEY_SMOKE.rereadEvery)) {
      // The effect clock went back (lab reset): every chimney starts over as new.
      if (v.now < this.last) this.sortedN = 0;
      this.reread(src);
      this.sinceRead = 0;
      this.forceRead = false;
    }
    this.live = true;
    this.sink.reserve?.(this.needSlots);
    this.emit(v);
    this.last = v.now;
  }

  private goOff(): void {
    this.shown = false;
    if (!this.live) return;
    this.live = false;
    this.n = 0;
    this.stacks = 0;
    this.sortedN = 0;
    this.source = null;
    this.version = NaN;
    this.last = -Infinity;
    this.sink.clear();
  }

  /** Read the pot list again; chimneys not in the previous list are marked fresh. */
  private reread(src: ChimneySource): void {
    this.source = src;
    this.version = src.chimneyVersion;
    const got = Math.max(0, Math.min(CHIMNEY_SMOKE.maxPots, src.chimneyTops(this.raw)));
    this.potsRead = got;
    let n = 0;
    let stacks = 0;
    for (let i = 0; i < got; i++) {
      const x = this.raw[i * 4];
      const z = this.raw[i * 4 + 2];
      const s = potSeed(x, z);
      const isStack = Math.round(this.raw[i * 4 + 3]) === POT_KIND.stack;
      if (!isStack && this.suppress?.(x, z)) continue;
      if (!isStack && !seedSmokes(s, this.share)) continue;
      const look = isStack ? this.looks.stack : this.looks.house;
      this.period[n] = lerp(look.period, unit(hashFinal(hashMix(s, 1))));
      this.phase[n] = unit(hashFinal(hashMix(s, 2)));
      this.density[n] = lerp(CHIMNEY_SMOKE.density, unit(hashFinal(hashMix(s, 3))));
      this.pot[n * 4] = x;
      this.pot[n * 4 + 1] = this.raw[i * 4 + 1];
      this.pot[n * 4 + 2] = z;
      this.stack[n] = isStack ? 1 : 0;
      if (isStack) stacks++;
      this.seed[n] = s;
      this.fresh[n] = has(this.sorted, this.sortedN, s) ? 0 : 1;
      this.sortedNext[n] = s;
      n++;
    }
    this.n = n;
    this.stacks = stacks;
    this.sortedNext.subarray(0, n).sort();
    const t = this.sorted;
    this.sorted = this.sortedNext;
    this.sortedNext = t;
    this.sortedN = n;
  }

  private emit(v: ChimneyView): void {
    const rate = this.rate;
    // New chimneys: a whole plume at once; faded in when the clock runs (paused: shown as is).
    const fadeNew = v.dt > 0;
    // The zoom fade and growth are uniforms of the layer (chimneyLayer.ts), not baked per wisp.
    const alphaK = Math.min(1, 0.4 + 0.6 * Math.min(1, v.smoke)) * Math.min(1, v.smoke);
    for (let i = 0; i < this.n; i++) {
      const look = this.stack[i] ? this.looks.stack : this.looks.house;
      const oldest = v.now - look.life[1];
      const period = this.period[i] / rate;
      const phase = this.phase[i] * period;
      const fresh = this.fresh[i] === 1;
      const from = fresh ? oldest : Math.max(this.last, oldest);
      this.fresh[i] = 0;
      const appear = fresh && fadeNew;
      const k1 = Math.floor((v.now - phase) / period);
      for (let k = Math.floor((from - phase) / period) + 1; k <= k1; k++) this.wisp(look, i, k, phase + k * period, alphaK, v.now, appear);
    }
  }

  /**
   * Write wisp `k` of chimney `i` with look `L`, born at `t0` (skipped if a pre-warm finds it
   * already gone); `appear`: re-born now at its age, fading in (preAge.ts).
   */
  private wisp(L: WispLook, i: number, k: number, t0: number, alphaK: number, now: number, appear: boolean): void {
    const s = this.seed[i];
    this.h = hashFinal(hashMix(s, k));
    const r = this.rnd;
    const rec = this.rec;
    const density = this.density[i];
    const life = lerp(L.life, r());
    if (t0 + life <= now) return;
    const sp = lerp(L.speed, r());
    const c0 = L.color0[Math.min(L.color0.length - 1, Math.floor(r() * L.color0.length))];
    const j = 0.95 + r() * 0.1;
    rec[REC.px] = this.pot[i * 4] + (r() - 0.5) * 2 * L.spread;
    rec[REC.py] = this.pot[i * 4 + 1];
    rec[REC.pz] = this.pot[i * 4 + 2] + (r() - 0.5) * 2 * L.spread;
    rec[REC.t0] = t0;
    rec[REC.vx] = (r() - 0.5) * 0.3;
    rec[REC.vy] = sp;
    rec[REC.vz] = (r() - 0.5) * 0.3;
    rec[REC.life] = life;
    rec[REC.drag] = lerp(L.drag, r());
    rec[REC.grav] = lerp(L.grav, r());
    rec[REC.wind] = lerp(L.wind, r());
    rec[REC.turb] = lerp(L.turb, r());
    rec[REC.size0] = lerp(L.size0, r());
    rec[REC.size1] = lerp(L.size1, r()) * (0.85 + 0.15 * density);
    rec[REC.rot] = r() * Math.PI * 2;
    rec[REC.spin] = (r() - 0.5) * 0.3;
    rec[REC.r0] = c0[0] * j; rec[REC.g0] = c0[1] * j; rec[REC.b0] = c0[2] * j;
    rec[REC.alpha] = lerp(L.alpha, r()) * density * alphaK;
    rec[REC.r1] = L.color1[0] * j; rec[REC.g1] = L.color1[1] * j; rec[REC.b1] = L.color1[2] * j;
    rec[REC.colT] = life;
    rec[REC.land] = NEVER;
    rec[REC.fadeIn] = L.fadeIn;
    rec[REC.fadeOut] = L.fadeOut;
    // Flipbook: from frames[0] (a little jitter) to frames[1] of variant 0 over the life (aux = fps).
    const n = ATLAS.smoke.frames;
    const start = (L.frames[0] + (r() - 0.5) * 0.04) * n;
    rec[REC.frame] = start / n;
    rec[REC.heat] = 0;
    rec[REC.aux] = (L.frames[1] * n - start) / life;
    rec[REC.grow] = L.grow;
    rec[REC.add] = 0;
    if (appear) {
      const a0 = now - t0;
      preAge(rec, a0, this.wind, CHIMNEY_SMOKE.appearFade);
      rec[REC.t0] = now;
      // Continue the flipbook where the backdated wisp would be (preAge restarts it).
      rec[REC.frame] = Math.min(0.999, rec[REC.frame] + (a0 * rec[REC.aux]) / n);
    }
    this.sink.spawn(rec);
  }
}