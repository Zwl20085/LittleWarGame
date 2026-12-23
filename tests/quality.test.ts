import { describe, expect, it } from 'vitest';
import { GOVERNOR, initialLevel, QualityGovernor } from '../src/render/quality';

/** 2.2: auto quality starts at a tier guessed from the GPU and core count. */
describe('auto quality starting tier', () => {
  it('starts software rasterisers low, integrated GPUs medium, discrete GPUs high', () => {
    expect(initialLevel({ gpu: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))', cores: 8 })).toBe(2);
    expect(initialLevel({ gpu: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)', cores: 8 })).toBe(1);
    expect(initialLevel({ gpu: 'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0)', cores: 16 })).toBe(0);
    expect(initialLevel({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0)', cores: 16 })).toBe(0);
    expect(initialLevel({ gpu: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 Direct3D11 vs_5_0 ps_5_0)', cores: 4 })).toBe(1);
    expect(initialLevel({ gpu: '', cores: 0 })).toBe(0);
  });

  it('applies the hint in auto mode only, and steps down from there', () => {
    const q = new QualityGovernor();
    q.setAutoStart(1);
    expect(q.level).toBe(1);
    q.setMode('high');
    expect(q.level).toBe(0);
    q.setMode('auto');
    expect(q.level).toBe(1);
    // 6.0: medium does not fall to low on a short overload; see the governor tests below.
    for (let t = 0; t < 60; t += 0.016) q.update(0.016);
    let changed = null;
    for (let t = 0; t < 5 && changed === null; t += 0.04) changed = q.update(0.04);
    expect(changed).toBeNull();
    expect(q.level).toBe(1);
  });
});

/** 6.0: the auto governor (GOVERNOR table) on fake frame-time series. */
describe('auto quality governor (6.0)', () => {
  /** Feed `seconds` of frames `ms` long; returns the tier changes and counts relief changes. */
  const run = (q: QualityGovernor, seconds: number, ms: number, log: string[] = []): string[] => {
    for (let t = 0; t < seconds; t += ms / 1000) {
      const lv = q.update(ms / 1000);
      if (lv !== null) log.push(`tier${lv}`);
      if (q.takeReliefChange()) log.push(`relief${q.reliefStep}`);
    }
    return log;
  };
  const medium = (): QualityGovernor => {
    const q = new QualityGovernor();
    q.setAutoStart(1);
    return q;
  };

  it('ignores the warm-up, pauses and short overloads', () => {
    const q = medium();
    // 40 s of 60 ms frames straight after load (shader compile): inside the warm-up.
    expect(run(q, GOVERNOR.warmupS - 5, 60)).toEqual([]);
    run(q, 30, 16);
    // 10 s of overload, then fine again: under the hold, nothing changes.
    expect(run(q, 10, 40)).toEqual([]);
    expect(run(q, 30, 16)).toEqual([]);
    // Gaps (pause, hidden tab) are not slow frames.
    for (let i = 0; i < 500; i++) q.update(0.5);
    expect(q.level).toBe(1);
    expect(q.reliefStep).toBe(0);
  });

  it('medium gives up resolution, then smoke, and only then the tier; each step needs a sustained overload', () => {
    const q = medium();
    run(q, GOVERNOR.warmupS + 1, 16);
    const log = run(q, 200, 40);
    expect(log).toEqual(['relief1', 'relief2', 'relief3', 'tier2', 'relief0']);
    expect(q.reliefStep).toBe(0);
    expect(GOVERNOR.relief[1].pixelRatio).toBeLessThan(1);
    expect(GOVERNOR.relief[3].smoke).toBeLessThan(1);
    // The first step came no sooner than the hold, the tier change no sooner than four holds and cooldowns.
    const q2 = medium();
    run(q2, GOVERNOR.warmupS + 1, 16);
    expect(run(q2, GOVERNOR.downHoldS - 3, 40)).toEqual([]);
    expect(run(q2, 3 * Math.max(GOVERNOR.downHoldS, GOVERNOR.cooldownS), 40)).not.toContain('tier2');
  });

  it('climbs back with sustained headroom, never above the starting tier, and stops after a regretted climb', () => {
    const q = medium();
    run(q, GOVERNOR.warmupS + 1, 16);
    run(q, 200, 40);
    expect(q.level).toBe(2);
    // Headroom shorter than the hold: nothing. 20 ms frames are not headroom at all.
    expect(run(q, GOVERNOR.upHoldS - 5, 16)).toEqual([]);
    expect(run(q, 120, 20)).toEqual([]);
    const up = run(q, 200, 16);
    // Back to medium fully relieved, then relief is given back; capped by maxUps.
    expect(up).toEqual(['tier1', 'relief3', 'relief2', 'relief1']);
    expect(GOVERNOR.maxUps).toBe(3);
    expect(q.level).toBe(1);
    // A high-start machine never climbs above its start.
    const h = new QualityGovernor();
    run(h, 400, 8);
    expect(h.level).toBe(0);
    // Regret: a climb taken back within regretS ends climbing for the match.
    const r = medium();
    run(r, GOVERNOR.warmupS + 1, 16);
    expect(run(r, 30, 40)).toEqual(['relief1']);
    expect(run(r, GOVERNOR.upHoldS + GOVERNOR.cooldownS, 16)).toEqual(['relief0']);
    expect(run(r, 30, 40)).toEqual(['relief1']);
    expect(run(r, 300, 16)).toEqual([]);
  });

  it('changes at most maxChanges times a match and a fixed mode clears the relief', () => {
    const q = medium();
    run(q, GOVERNOR.warmupS + 1, 16);
    run(q, 30, 40);
    expect(q.reliefStep).toBe(1);
    q.setMode('medium');
    expect(q.reliefStep).toBe(0);
    expect(q.takeReliefChange()).toBe(true);
    expect(run(q, 300, 40)).toEqual([]);
  });
});
