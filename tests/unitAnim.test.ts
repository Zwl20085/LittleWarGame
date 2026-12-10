import { describe, expect, it } from 'vitest';
import {
  AnimTracks, CLIP_INDEX, CLIP_NAMES, chooseClip, clipRate, clipSeconds, clipTable, deathClip, FADE_S, frameAt, nextClip, packAnim, RETIME_TOL, retime, switchTo, updateTrack,
} from '../src/render/units/animClips';
import { clipsJson } from './fixtures/unitAssets';

const clips = clipTable(clipsJson())!;
const fps = 20;
const I = CLIP_INDEX;

describe('soldier clip choice', () => {
  it('chooses clips from speed, posture and firing', () => {
    expect(chooseClip({ speed: 0, posture: 'stand', firing: false })).toBe('idle');
    expect(chooseClip({ speed: 0, posture: 'stand', firing: true })).toBe('fire');
    expect(chooseClip({ speed: 1.5, posture: 'kneel', firing: true })).toBe('walk');
    expect(chooseClip({ speed: 5, posture: 'stand', firing: false })).toBe('run');
    expect(chooseClip({ speed: 0, posture: 'kneel', firing: true })).toBe('kneelFire');
    expect(chooseClip({ speed: 0, posture: 'prone', firing: false })).toBe('prone');
    expect(deathClip(2, false)).toBe('deathA');
    expect(deathClip(3, false)).toBe('deathB');
    expect(deathClip(3, true)).toBe('deathBlast');
  });

  it('plays a stop (follow-through) between moving and standing still, then idles', () => {
    expect(nextClip('walk', 'idle', 0, 0.5)).toBe('stop');
    expect(nextClip('run', 'idle', 0, 0.5)).toBe('stop');
    expect(nextClip('stop', 'idle', 0.2, 0.5)).toBe('stop');
    expect(nextClip('stop', 'idle', 0.6, 0.5)).toBe('idle');
    expect(nextClip('stop', 'walk', 0.1, 0.5)).toBe('walk');
    expect(nextClip('idle', 'idle', 3, 0.5)).toBe('idle');
    expect(nextClip('walk', 'fire', 0, 0.5)).toBe('fire');
    expect(nextClip(null, 'idle', 0, 0.5)).toBe('idle');
  });

  it('runs locomotion at ground speed (no foot slide) and others at 1', () => {
    const walk = clips[I.walk];
    // 1.4 m per loop at scale 2 = 2.8 m per loop; 2.8 m/s = 1 loop/s = clip length (10/20 s) per s.
    expect(clipRate(walk, fps, 2.8, 2)).toBeCloseTo(0.5);
    expect(clipRate(clips[I.idle], fps, 2.8, 2)).toBe(1);
  });
});

describe('shader clip clock (mirrored on the CPU)', () => {
  it('wraps loops and holds one-shots', () => {
    const idle = clips[I.idle];
    const death = clips[I.deathA];
    expect(frameAt(idle, fps, 10, 1, 10 + 11 / fps)).toBeCloseTo(1);
    expect(frameAt(idle, fps, 10, 2, 10 + 0.1)).toBeCloseTo(4);
    expect(frameAt(death, fps, 0, 1, 100)).toBe(9);
    expect(frameAt(death, fps, 5, 1, 4)).toBe(0);
  });

  it('starts the first clip without a fade and desynchronises fresh loops', () => {
    const tr = new AnimTracks(2);
    switchTo(tr, 0, I.idle, clips, fps, 100, 1, 0);
    switchTo(tr, 1, I.idle, clips, fps, 100, 1, 0.5);
    expect(100 - tr.tSwitch[0]).toBeGreaterThanOrEqual(FADE_S);
    const d = clipSeconds(clips[I.idle], fps);
    expect(frameAt(clips[I.idle], fps, tr.t0[1], 1, 100) - frameAt(clips[I.idle], fps, tr.t0[0], 1, 100)).toBeCloseTo((0.5 * d * fps) % 10);
  });

  it('cross-fades from the previous clip and starts one-shots at frame 0', () => {
    const tr = new AnimTracks(1);
    switchTo(tr, 0, I.idle, clips, fps, 100, 1, 0);
    switchTo(tr, 0, I.deathB, clips, fps, 101, 1, 0.3);
    expect(tr.cur[0]).toBe(I.deathB);
    expect(tr.prev[0]).toBe(I.idle);
    expect(tr.tSwitch[0]).toBe(101);
    expect(frameAt(clips[I.deathB], fps, tr.t0[0], tr.rate[0], 101)).toBe(0);
  });

  it('keeps the gait phase from walk to run', () => {
    const tr = new AnimTracks(1);
    switchTo(tr, 0, I.walk, clips, fps, 0, 1, 0);
    const now = 0.25 * clipSeconds(clips[I.walk], fps) - tr.t0[0];
    switchTo(tr, 0, I.run, clips, fps, now, 1, 0.9);
    expect(frameAt(clips[I.run], fps, tr.t0[0], 1, now)).toBeCloseTo(2.5);
  });

  it('re-anchors on a speed change so the pose does not jump, and ignores small changes', () => {
    const tr = new AnimTracks(1);
    switchTo(tr, 0, I.walk, clips, fps, 0, 1, 0.2);
    const f0 = frameAt(clips[I.walk], fps, tr.t0[0], tr.rate[0], 7.3);
    retime(tr, 0, 1.6, 7.3);
    expect(tr.rate[0]).toBe(1.6);
    expect(frameAt(clips[I.walk], fps, tr.t0[0], tr.rate[0], 7.3)).toBeCloseTo(f0, 4);
    const t0 = tr.t0[0];
    retime(tr, 0, 1.6 * (1 + RETIME_TOL / 2), 8);
    expect(tr.t0[0]).toBe(t0);
    expect(tr.rate[0]).toBe(1.6);
  });

  it('leaves a static soldier untouched frame after frame (no per-frame clip maths)', () => {
    const tr = new AnimTracks(1);
    updateTrack(tr, 0, I.idle, clips, fps, 50, 1, 0.4);
    const snap = [tr.cur[0], tr.prev[0], tr.t0[0], tr.rate[0], tr.tSwitch[0]];
    for (let f = 1; f < 100; f++) updateTrack(tr, 0, I.idle, clips, fps, 50 + f / 60, 1, 0.4);
    expect([tr.cur[0], tr.prev[0], tr.t0[0], tr.rate[0], tr.tSwitch[0]]).toEqual(snap);
  });

  it('packs both clocks, the switch time, kit bits and the death time', () => {
    const tr = new AnimTracks(1);
    switchTo(tr, 0, I.idle, clips, fps, 10, 1, 0);
    switchTo(tr, 0, I.deathB, clips, fps, 20, 1, 0);
    const a = new Float32Array(4);
    const b = new Float32Array(4);
    const c = new Float32Array(4);
    packAnim(a, b, c, 0, clips, tr, 0, 4, 20);
    const db = clips[I.deathB];
    expect(Array.from(a)).toEqual([db.start, -db.frames, 20, 1]);
    expect(b[0]).toBe(clips[I.idle].start);
    expect(b[1]).toBe(clips[I.idle].frames);
    expect(Array.from(c)).toEqual([20, 4, 20, 0]);
  });

  it('has a clip for every name', () => {
    expect(clips).toHaveLength(CLIP_NAMES.length);
    const c = clipsJson();
    delete (c as Record<string, unknown>).stop;
    expect(clipTable(c)).toBeNull();
  });
});

describe('clock rebasing (long sessions)', () => {
  it('rebases past REBASE_S and keeps every frame identical', async () => {
    const { needsRebase, REBASE_S } = await import('../src/render/units/animClips');
    expect(needsRebase(REBASE_S - 1, 0)).toBe(false);
    expect(needsRebase(REBASE_S + 1, 0)).toBe(true);
    const tr = new AnimTracks(1);
    const now = 115200.37; // 4 h at 8x
    switchTo(tr, 0, I.walk, clips, fps, now - 3.21, 1.3, 0.2);
    const a = new Float32Array(4);
    const b = new Float32Array(4);
    const c = new Float32Array(4);
    const base = Math.floor(now / REBASE_S) * REBASE_S;
    packAnim(a, b, c, 0, clips, tr, 0, 1, Infinity, base);
    const exact = frameAt(clips[I.walk], fps, tr.t0[0], tr.rate[0], now);
    // What the shader sees: float32 uniform (now - base) and float32 clock start.
    const f32 = (x: number): number => Math.fround(x);
    const shader = frameAt(clips[I.walk], fps, f32(a[2]), f32(a[3]), f32(now - base));
    expect(Math.abs(shader - exact)).toBeLessThan(0.01);
    // Without the base, float32 times at 115,200 s are 7.8 ms apart: the frame is off visibly.
    const raw = frameAt(clips[I.walk], fps, f32(tr.t0[0]), f32(tr.rate[0]), f32(now));
    expect(Math.abs(raw - exact)).toBeGreaterThan(0.02);
    expect(c[2]).toBeGreaterThan(1e8);
  });
});

describe('per-soldier variety and per-clip sample rates', () => {
  it('gives every soldier stable traits inside their ranges, and all three idles across a squad', async () => {
    const { soldierTraits, IDLES } = await import('../src/render/units/animClips');
    const t = { idle: 0, rate: 0, yaw: 0, shade: 0, dirt: 0, height: 0, build: 0 };
    const idles = new Set<number>();
    for (let k = 0; k < 24; k++) {
      soldierTraits(4711, k, t);
      idles.add(t.idle);
      expect(t.rate).toBeGreaterThanOrEqual(0.85);
      expect(t.rate).toBeLessThanOrEqual(1.15);
      expect(Math.abs(t.yaw)).toBeLessThanOrEqual(0.12);
      expect(t.height).toBeGreaterThanOrEqual(0.96);
      expect(t.height).toBeLessThanOrEqual(1.04);
      expect(t.build).toBeGreaterThanOrEqual(0.94);
      expect(t.shade).toBeGreaterThanOrEqual(0.86);
      expect(t.dirt).toBeLessThanOrEqual(1);
    }
    expect(idles.size).toBe(IDLES.length);
    const a = soldierTraits(4711, 3, { ...t });
    const b = soldierTraits(4711, 3, { ...t });
    expect(a).toEqual(b);
  });

  it('plays a clip stored at its own rate at the right speed and packs the scaled clock', () => {
    const slow = { ...clips[I.idle], fps: 10 };
    expect(frameAt(slow, fps, 0, 1, 0.5)).toBeCloseTo(5);
    const tr = new AnimTracks(1);
    const table = clips.map((c, i) => (i === I.idle ? slow : c));
    switchTo(tr, 0, I.idle, table, fps, 0, 1, 0);
    const a = new Float32Array(4);
    packAnim(a, new Float32Array(4), new Float32Array(4), 0, table, tr, 0, 1, Infinity, 0, fps);
    expect(a[3]).toBeCloseTo(0.5);
    // Shader: (now - t0) * packed rate * asset fps = the clip's own frame.
    expect(0.5 * a[3] * fps).toBeCloseTo(frameAt(slow, fps, 0, 1, 0.5));
  });
});
