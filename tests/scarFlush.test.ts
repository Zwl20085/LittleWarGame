import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ScarMap, SCAR_FLUSH, SCAR_LOW, scarFlushBudget } from '../src/render/ground/scarMap';

/** Enough of a WebGLRenderer for ScarMap.update: counts the stamp draws. */
function fakeRenderer(): { r: THREE.WebGLRenderer; draws: () => number; reset: () => void } {
  let n = 0;
  let target: THREE.WebGLRenderTarget | null = null;
  const r = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
      target = t;
    },
    render: () => {
      n++;
    },
  } as unknown as THREE.WebGLRenderer;
  return { r, draws: () => n, reset: () => (n = 0) };
}

describe('scar flush budget', () => {
  it('spreads a backlog over a few frames but never below the floor', () => {
    expect(scarFlushBudget(0)).toBe(0);
    expect(scarFlushBudget(100)).toBe(100);
    expect(scarFlushBudget(SCAR_FLUSH.minPerFrame * 10)).toBe(Math.ceil((SCAR_FLUSH.minPerFrame * 10) / SCAR_FLUSH.spreadFrames));
  });

  it('frames with no new marks draw nothing; a burst is flushed in order over a few frames', () => {
    const s = new ScarMap(4000, 4000, SCAR_LOW);
    const f = fakeRenderer();
    for (let i = 0; i < 10; i++) s.update(f.r, 2000, 2000, 2, 1 / 60);
    expect(f.draws()).toBe(0);
    expect(s.stamped).toBe(0);

    const burst = SCAR_FLUSH.minPerFrame * 6;
    for (let i = 0; i < burst; i++) s.stamp(100 + (i % 3000), 200 + ((i * 7) % 3000), 2, 0.3, 0.5, i);
    const perFrame: number[] = [];
    let prev = 0;
    for (let k = 0; k < 20 && s.stamped < burst; k++) {
      s.update(f.r, 2000, 2000, 2, 1 / 60);
      perFrame.push(s.stamped - prev);
      prev = s.stamped;
    }
    expect(s.stamped).toBe(burst);
    // The last small remainder may wait for a batch (maxWaitFrames).
    expect(perFrame.length).toBeLessThanOrEqual(SCAR_FLUSH.spreadFrames + 2 + SCAR_FLUSH.maxWaitFrames);
    expect(Math.max(...perFrame)).toBeLessThanOrEqual(Math.ceil(burst / SCAR_FLUSH.spreadFrames));

    f.reset();
    for (let i = 0; i < 5; i++) s.update(f.r, 2000, 2000, 2, 1 / 60);
    // Only the coarse mip refresh may run once the backlog is gone (no stamp draws).
    expect(f.draws()).toBeLessThanOrEqual(1);
  });

  it('a trickle of a few craters per frame is drawn in one batch every maxWaitFrames frames', () => {
    const s = new ScarMap(4000, 4000, SCAR_LOW);
    const f = fakeRenderer();
    let flushes = 0;
    let prev = 0;
    for (let k = 0; k < 40; k++) {
      for (let i = 0; i < 3; i++) s.stamp(500 + k * 10, 600 + i * 10, 2, 0.3, 0.5, k * 3 + i);
      s.update(f.r, 2000, 2000, 2, 1 / 60);
      if (s.stamped > prev) flushes++;
      prev = s.stamped;
    }
    expect(flushes).toBe(40 / SCAR_FLUSH.maxWaitFrames);
    expect(s.stamped).toBe(120);
  });
});
