import { describe, expect, it } from 'vitest';
import { chooseLevelsFor } from '../src/render/buildings/levels';
import { FADE_SECONDS, JUMP_RATIO, LevelFades } from '../src/render/buildings/levelFade';

describe('time-based level cross-fade (no scale-band stipple)', () => {
  it('a level change cross-fades over FADE_SECONDS of real time, then draws one level only', () => {
    const f = new LevelFades(4);
    expect(f.draw(0, 1, 0, false)).toEqual({ finer: 1, w: 1 });
    // Zooming in: level 1 -> 0. The finer level (0) fades in.
    const a = f.draw(0, 0, 10, false);
    expect(a.finer).toBe(0);
    expect(a.w).toBe(0);
    expect(f.pending).toBe(true);
    const mid = f.draw(0, 0, 10 + FADE_SECONDS / 2, false);
    expect(mid.finer).toBe(0);
    expect(mid.w).toBeGreaterThan(0.3);
    expect(mid.w).toBeLessThan(0.7);
    const end = f.draw(0, 0, 10 + FADE_SECONDS + 0.01, false);
    expect(end).toEqual({ finer: 0, w: 1 });
    expect(f.pending).toBe(false);
    // Zooming out: 0 -> 1. The finer level (0) fades out; after the fade only level 1.
    expect(f.draw(0, 1, 20, false)).toEqual({ finer: 0, w: 1 });
    expect(f.draw(0, 1, 20 + FADE_SECONDS + 0.01, false)).toEqual({ finer: 1, w: 1 });
  });

  it('the fade runs on real time: a paused sim does not hold it (only the clock passed in counts)', () => {
    const f = new LevelFades(1);
    f.draw(0, 1, 0, false);
    f.draw(0, 0, 100, false);
    // No sim time involved: two calls FADE_SECONDS apart in real time finish it.
    expect(f.draw(0, 0, 100 + FADE_SECONDS, false)).toEqual({ finer: 0, w: 1 });
  });

  it('a camera jump (or entering / leaving the view, or skipping a level) switches at once', () => {
    const f = new LevelFades(3);
    f.draw(0, 2, 0, false);
    expect(f.draw(0, 1, 1, true)).toEqual({ finer: 1, w: 1 });
    expect(f.draw(0, -1, 2, false)).toEqual({ finer: -1, w: 1 });
    expect(f.draw(0, 0, 3, false)).toEqual({ finer: 0, w: 1 });
    expect(f.draw(0, 2, 4, false)).toEqual({ finer: 2, w: 1 });
    expect(f.pending).toBe(false);
    expect(JUMP_RATIO).toBeGreaterThan(1.1);
  });

  it('a reversal mid-fade turns back from where it is (no pop), and nothing is left mixed', () => {
    const f = new LevelFades(1);
    f.draw(0, 1, 0, false);
    f.draw(0, 0, 1, false);
    const half = f.draw(0, 0, 1 + FADE_SECONDS * 0.6, false).w;
    const back = f.draw(0, 1, 1 + FADE_SECONDS * 0.6, false);
    expect(back.finer).toBe(0);
    expect(Math.abs(back.w - half)).toBeLessThan(0.05);
    const done = f.draw(0, 1, 1 + FADE_SECONDS * 2, false);
    expect(done).toEqual({ finer: 1, w: 1 });
    expect(f.pending).toBe(false);
    // Many buildings: after FADE_SECONDS every one is settled on a single level.
    const g = new LevelFades(50);
    for (let i = 0; i < 50; i++) g.draw(i, 1, 0, false);
    for (let i = 0; i < 50; i++) g.draw(i, i % 2, 1 + i * 0.001, false);
    for (let i = 0; i < 50; i++) expect(g.draw(i, i % 2, 2 + FADE_SECONDS, false).w).toBe(1);
    expect(g.pending).toBe(false);
  });

  it('hysteresis: levels chosen with the previous level do not chatter round a threshold', () => {
    const ppm = new Float32Array([10.4]);
    const vis = new Uint8Array([1]);
    const out = new Int8Array([-1]);
    const prev = new Int8Array([1]);
    // Just above 10 from level 1: stays 1 (needs 10 x 1.12 to switch in).
    chooseLevelsFor([0], ppm, vis, prev, out, [10, 2.2], 160);
    expect(out[0]).toBe(1);
    ppm[0] = 11.3;
    chooseLevelsFor([0], ppm, vis, prev, out, [10, 2.2], 160);
    expect(out[0]).toBe(0);
    // Back down to 9.5 from level 0: stays 0 (needs 10 x 0.88 to switch out).
    prev[0] = 0; ppm[0] = 9.5;
    chooseLevelsFor([0], ppm, vis, prev, out, [10, 2.2], 160);
    expect(out[0]).toBe(0);
    ppm[0] = 8.7;
    chooseLevelsFor([0], ppm, vis, prev, out, [10, 2.2], 160);
    expect(out[0]).toBe(1);
  });

  it('ruins use their own thresholds', () => {
    const ppm = new Float32Array([8, 8]);
    const vis = new Uint8Array([1, 1]);
    const out = new Int8Array([-1, -1]);
    const prev = new Int8Array([-1, -1]);
    chooseLevelsFor([0, 1], ppm, vis, prev, out, [10, 2.2], 160, { thresholds: [6, 2.2], use: (i) => i === 1 });
    expect([...out]).toEqual([1, 0]);
  });
});

describe('level fade escape flag', () => {
  it('?bfade=band selects the scale-band blend, anything else the time fade', async () => {
    const { levelFadeMode } = await import('../src/render/buildings/manifest');
    expect(levelFadeMode('?bfade=band')).toBe('band');
    expect(levelFadeMode('')).toBe('time');
    expect(levelFadeMode('?bfade=x')).toBe('time');
  });
});
