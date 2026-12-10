import type { ClipDef } from './manifest';

/**
 * Soldier animation logic (5.0 Phase 4). The clip clocks run in the VAT vertex shader from a
 * time uniform: per instance the CPU only keeps, for the current and the previous clip, the time
 * its clock started (t0) and its rate, plus the switch time for the cross-fade. A soldier whose
 * clip and speed do not change costs no clip maths at all; a walker's clock is re-anchored only
 * when its speed changes by more than RETIME_TOL. `frameAt` mirrors the shader for tests.
 */

export type ClipName = 'idle' | 'idleSlung' | 'idleScan' | 'walk' | 'run' | 'stop' | 'fire' | 'kneel' | 'kneelFire' | 'prone' | 'proneFire' | 'deathA' | 'deathB' | 'deathBlast' | 'serve' | 'load' | 'lean' | 'point';
export const CLIP_NAMES: readonly ClipName[] = ['idle', 'idleSlung', 'idleScan', 'walk', 'run', 'stop', 'fire', 'kneel', 'kneelFire', 'prone', 'proneFire', 'deathA', 'deathB', 'deathBlast', 'serve', 'load', 'lean', 'point'];
/** Idle stances a soldier is given (one per soldier, by seed). */
export const IDLES: readonly ClipName[] = ['idle', 'idleSlung', 'idleScan'];
/** Clip name → index into CLIP_NAMES (and the asset's clip table). */
export const CLIP_INDEX = Object.fromEntries(CLIP_NAMES.map((n, i) => [n, i])) as Readonly<Record<ClipName, number>>;
/** Cross-fade length (s); the shader uses the same constant. */
export const FADE_S = 0.25;
/** Visual speed (m/s, world) above which a walker breaks into a run. */
export const RUN_SPEED = 3.2;
/** Visual speed below which a soldier is standing. */
export const MOVE_SPEED = 0.3;
/** Relative change of a walker's clock rate that re-anchors it (smaller changes are ignored). */
export const RETIME_TOL = 0.04;
/** "Not sinking" in the packed sink start (the shader's sink stays at 0). */
export const ALIVE = 1e9;
/**
 * Clock base step (s). The shaders get time and clock starts relative to a base that moves on by
 * this much, so the float32 uniform and attributes stay below REBASE_S + a little: their
 * resolution stays under 0.1 ms whatever the session length (at 115,200 s, four hours at 8x, raw
 * float32 time would be 7.8 ms coarse, about a fifth of an animation frame).
 */
export const REBASE_S = 1024;

/** Time to move the clock base on? */
export function needsRebase(time: number, base: number): boolean {
  return time - base > REBASE_S;
}

export interface PoseInput {
  readonly speed: number;
  readonly posture: 'stand' | 'kneel' | 'prone' | 'serve' | 'load' | 'lean' | 'point' | 'slung';
  readonly firing: boolean;
}

export function chooseClip(p: PoseInput): ClipName {
  if (p.speed > MOVE_SPEED) return p.speed > RUN_SPEED ? 'run' : 'walk';
  if (p.posture === 'serve' || p.posture === 'load' || p.posture === 'lean' || p.posture === 'point') return p.posture;
  if (p.posture === 'slung') return 'idleSlung';
  if (p.posture === 'prone') return p.firing ? 'proneFire' : 'prone';
  if (p.posture === 'kneel') return p.firing ? 'kneelFire' : 'kneel';
  return p.firing ? 'fire' : 'idle';
}

/**
 * Follow-through: a soldier who stops walking or running plays `stop` (the weight settling)
 * before idling; anything else switches straight to what the layout wants.
 */
export function nextClip(cur: ClipName | null, desired: ClipName, elapsed: number, stopSeconds: number): ClipName {
  if (desired !== 'idle') return desired;
  if (cur === 'walk' || cur === 'run') return 'stop';
  if (cur === 'stop' && elapsed < stopSeconds) return 'stop';
  return desired;
}

/** Death clip for a casualty: blast deaths near explosions, else one of two falls by seed. */
export function deathClip(seed: number, blast: boolean): ClipName {
  if (blast) return 'deathBlast';
  return (seed & 1) === 0 ? 'deathA' : 'deathB';
}

/** Clip duration (s): its rows at its own sample rate (or the asset's). */
export function clipSeconds(c: ClipDef, fps: number): number {
  return c.frames / (c.fps ?? fps);
}

/**
 * Per-soldier constants from a seed (0..1 each): idle stance, clock jitter for kneel / prone /
 * deaths (0.85..1.15), facing jitter (±0.12 rad), uniform shade, dirt, height (±4 %), build.
 */
export interface SoldierTraits {
  idle: number;
  rate: number;
  yaw: number;
  shade: number;
  dirt: number;
  height: number;
  build: number;
}

function frac(x: number): number {
  return x - Math.floor(x);
}

export function soldierTraits(seed: number, k: number, out: SoldierTraits): SoldierTraits {
  const h = (i: number): number => frac(Math.sin((seed * 0.0137 + k * 1.618 + i * 7.31) * 12.9898) * 43758.5453);
  out.idle = CLIP_INDEX[IDLES[Math.floor(h(1) * IDLES.length) % IDLES.length]];
  out.rate = 0.85 + 0.3 * h(2);
  out.yaw = (h(3) - 0.5) * 0.24;
  out.shade = 0.86 + 0.26 * h(4);
  out.dirt = h(5);
  out.height = 0.96 + 0.08 * h(6);
  out.build = 0.94 + 0.12 * h(7);
  return out;
}

/**
 * Clock rate: locomotion clips cover `stride × scale` world metres per loop, so they run at
 * speed / that; everything else plays at 1.
 */
export function clipRate(c: ClipDef, fps: number, speed: number, scale: number): number {
  if (c.stride <= 0) return 1;
  const loopsPerS = speed / (c.stride * scale);
  return Math.min(3, Math.max(0.25, loopsPerS * clipSeconds(c, fps)));
}

/** Frame within the clip at time `now` for a clock started at t0 (the shader's formula). */
export function frameAt(c: ClipDef, fps: number, t0: number, rate: number, now: number): number {
  const f = (now - t0) * rate * (c.fps ?? fps);
  if (c.loop) {
    const m = f % c.frames;
    return m < 0 ? m + c.frames : m;
  }
  return Math.min(Math.max(0, f), c.frames - 1);
}

/** Per-soldier clip clocks of one squad (typed arrays, indexed by member). */
export class AnimTracks {
  readonly cur: Uint8Array;
  readonly prev: Uint8Array;
  readonly t0: Float64Array;
  readonly rate: Float64Array;
  readonly prevT0: Float64Array;
  readonly prevRate: Float64Array;
  readonly tSwitch: Float64Array;
  /** Input code (see inputCode) of the last full clip choice; -1 none. */
  readonly inCode: Int16Array;
  /** Bumped whenever soldier k's packed clocks change (switch or retime): kept slots rewrite them then. */
  readonly ver: Uint16Array;
  constructor(readonly n: number) {
    this.cur = new Uint8Array(n).fill(255);
    this.prev = new Uint8Array(n).fill(255);
    this.t0 = new Float64Array(n);
    this.rate = new Float64Array(n).fill(1);
    this.prevT0 = new Float64Array(n);
    this.prevRate = new Float64Array(n).fill(1);
    this.tSwitch = new Float64Array(n);
    this.inCode = new Int16Array(n).fill(-1);
    this.ver = new Uint16Array(n);
  }
}

/**
 * Switch soldier k to `clip` at time `now`. A fresh loop starts at `offset` (0..1) of its length
 * so a squad is never in lockstep; locomotion to locomotion keeps the gait phase; one-shots start
 * at frame 0. The very first clip shows at once (no fade from nothing).
 */
export function switchTo(tr: AnimTracks, k: number, clip: number, clips: readonly ClipDef[], fps: number, now: number, rate: number, offset: number): void {
  const cur = tr.cur[k];
  const to = clips[clip];
  const dTo = clipSeconds(to, fps);
  let t0 = to.loop ? now - (offset * dTo) / rate : now;
  if (cur !== 255) {
    const from = clips[cur];
    if (from.stride > 0 && to.stride > 0) {
      const dFrom = clipSeconds(from, fps);
      const phase = (((now - tr.t0[k]) * tr.rate[k]) % dFrom) / dFrom;
      t0 = now - (phase * dTo) / rate;
    }
    tr.prev[k] = cur;
    tr.prevT0[k] = tr.t0[k];
    tr.prevRate[k] = tr.rate[k];
    tr.tSwitch[k] = now;
  } else {
    tr.prev[k] = clip;
    tr.prevT0[k] = t0;
    tr.prevRate[k] = rate;
    tr.tSwitch[k] = now - FADE_S;
  }
  tr.cur[k] = clip;
  tr.t0[k] = t0;
  tr.rate[k] = rate;
  tr.ver[k]++;
}

/** Change soldier k's clock rate keeping his current frame (only past the tolerance). */
export function retime(tr: AnimTracks, k: number, rate: number, now: number): void {
  const r = tr.rate[k];
  if (Math.abs(rate - r) <= r * RETIME_TOL) return;
  tr.t0[k] = now - ((now - tr.t0[k]) * r) / rate;
  tr.rate[k] = rate;
  tr.ver[k]++;
}

/** Seconds soldier k has spent in his current clip, on its own clock. */
export function clipElapsed(tr: AnimTracks, k: number, now: number): number {
  return (now - tr.t0[k]) * tr.rate[k];
}

/** Per frame: switch if the clip changed, else re-anchor if the rate changed enough. */
export function updateTrack(tr: AnimTracks, k: number, clip: number, clips: readonly ClipDef[], fps: number, now: number, rate: number, offset: number): void {
  if (tr.cur[k] !== clip) switchTo(tr, k, clip, clips, fps, now, rate, offset);
  else if (rate !== tr.rate[k]) retime(tr, k, rate, now);
}

/**
 * Pack soldier k for the shader: a = current clip (start, ±frames, t0, rate), b = previous clip,
 * c = (switch time, kit bits, time the body starts sinking, 0); all times relative to `base`.
 * Negative frames = one-shot (no wrap).
 */
export function packAnim(a: Float32Array, b: Float32Array, c: Float32Array, o: number, clips: readonly ClipDef[], tr: AnimTracks, k: number, variant: number, sinkAt: number, base = 0, fps = 0): void {
  const ca = clips[tr.cur[k]];
  const cb = clips[tr.prev[k]];
  // The shader steps rows at the asset's fps: a clip stored at its own rate scales the clock.
  const sa = fps > 0 && ca.fps ? ca.fps / fps : 1;
  const sb = fps > 0 && cb.fps ? cb.fps / fps : 1;
  a[o] = ca.start;
  a[o + 1] = ca.loop ? ca.frames : -ca.frames;
  a[o + 2] = tr.t0[k] - base;
  a[o + 3] = tr.rate[k] * sa;
  b[o] = cb.start;
  b[o + 1] = cb.loop ? cb.frames : -cb.frames;
  b[o + 2] = tr.prevT0[k] - base;
  b[o + 3] = tr.prevRate[k] * sb;
  c[o] = tr.tSwitch[k] - base;
  c[o + 1] = variant;
  c[o + 2] = Number.isFinite(sinkAt) && sinkAt < ALIVE ? sinkAt - base : ALIVE;
  c[o + 3] = 0;
}

/** Index lookup of the asset's clips in CLIP_NAMES order (null if the asset lacks one). */
export function clipTable(clips: Readonly<Record<string, ClipDef>>): ClipDef[] | null {
  const out: ClipDef[] = [];
  for (const n of CLIP_NAMES) {
    const c = clips[n];
    if (!c) return null;
    out.push(c);
  }
  return out;
}

/** What a soldier's clips come from (a SoldierArt). */
export interface ClipSource {
  readonly clips: readonly ClipDef[];
  readonly fps: number;
  readonly stopSeconds: number;
}

const POSTURE_CODE: Readonly<Record<PoseInput['posture'], number>> = { stand: 0, kneel: 1, prone: 2, serve: 3, load: 4, lean: 5, point: 6, slung: 7 };

/** Code of the clip-choice inputs: equal codes make chooseClip choose the same clip. */
export function inputCode(p: PoseInput): number {
  const band = p.speed > MOVE_SPEED ? (p.speed > RUN_SPEED ? 2 : 1) : 0;
  return band * 16 + POSTURE_CODE[p.posture] * 2 + (p.firing ? 1 : 0);
}

/**
 * One frame of soldier k's clip clock (stage 7). The clip choice (chooseClip / nextClip) is
 * skipped while the inputs keep their code and he is not in the timed `stop`: the clip he plays
 * is then the one the choice would give again. Only a walker's or runner's rate is re-derived.
 * `idle` is his own idle stance, `restRate` his pace in the non-moving loops, `offset` (0..1)
 * where a fresh loop starts. Same clocks as the full choice every frame (tests/advanceClip).
 */
export function advanceClip(src: ClipSource, tr: AnimTracks, k: number, now: number, p: PoseInput, idle: number, restRate: number, scale: number, offset: number): void {
  const a = _advIn;
  a[0] = now; a[1] = restRate; a[2] = scale; a[3] = offset;
  advanceClipIn(src, tr, k, p, idle, a);
}

/** Scratch for advanceClip's wrapper (module-private, filled and read at once). */
const _advIn = new Float64Array(4);

/**
 * advanceClip with (now, restRate, scale, offset) in a[0..3] (units stage 12): the per-soldier call
 * passes no double arguments (boxed when not inlined), and a clip that keeps its clip and rate
 * (every still soldier, most frames) makes no further call. Same clocks as advanceClip.
 */
export function advanceClipIn(src: ClipSource, tr: AnimTracks, k: number, p: PoseInput, idle: number, a: Float64Array): void {
  const now = a[0]; const restRate = a[1]; const scale = a[2];
  const code = inputCode(p);
  const cur = tr.cur[k];
  let clip: number;
  if (code === tr.inCode[k] && cur !== 255 && cur !== CLIP_INDEX.stop) clip = cur;
  else {
    const name = nextClip(cur === 255 ? null : CLIP_NAMES[cur], chooseClip(p), cur === 255 ? 0 : clipElapsed(tr, k, now), src.stopSeconds);
    clip = name === 'idle' ? idle : CLIP_INDEX[name];
    tr.inCode[k] = code;
  }
  const def = src.clips[clip];
  // clipRate, written out (no call with doubles on the per-soldier path).
  let rate = restRate;
  if (def.stride > 0) {
    const loops = (p.speed / (def.stride * scale)) * (def.frames / (def.fps ?? src.fps));
    rate = Math.min(3, Math.max(0.25, loops));
  }
  // updateTrack's no-op case, tested here: same clip, same rate.
  if (tr.cur[k] === clip && rate === tr.rate[k]) return;
  updateTrack(tr, k, clip, src.clips, src.fps, now, rate, a[3]);
}
