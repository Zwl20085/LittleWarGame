import { describe, expect, it } from 'vitest';
import { IMPACT_DUCK, impactDuckGain, scheduleDuck } from '../src/audio/impactDuck';

const db = (g: number): number => 20 * Math.log10(g);

describe('impact ducking', () => {
  it('ducks 3-4 dB under a close heavy blast and not for light or distant sounds', () => {
    expect(db(impactDuckGain('expHeavy', 1, 'near'))).toBeCloseTo(-4, 5);
    expect(db(impactDuckGain('howReport', 0.9, 'near'))).toBeCloseTo(-3.5, 5);
    expect(impactDuckGain('rifleCrack', 1, 'near')).toBe(1);
    expect(impactDuckGain('expHeavy', 1, 'far')).toBe(1);
    expect(impactDuckGain('expHeavy', 0.3, 'near')).toBe(1);
    const half = db(impactDuckGain('expHeavy', IMPACT_DUCK.minGain, 'near'));
    expect(half).toBeCloseTo(-2, 5);
  });

  it('schedules a dip that recovers within ~0.35 s', () => {
    const calls: [string, number, number][] = [];
    const p = {
      value: 1,
      cancelScheduledValues: (t: number) => { calls.push(['cancel', 0, t]); },
      setValueAtTime: (v: number, t: number) => { calls.push(['set', v, t]); },
      linearRampToValueAtTime: (v: number, t: number) => { calls.push(['ramp', v, t]); },
    } as unknown as AudioParam;
    scheduleDuck(p, 2, 0.63);
    const last = calls[calls.length - 1];
    expect(last[0]).toBe('ramp');
    expect(last[1]).toBe(1);
    expect(last[2] - 2).toBeGreaterThan(0.25);
    expect(last[2] - 2).toBeLessThan(0.4);
    expect(calls.some((c) => c[0] === 'ramp' && c[1] === 0.63)).toBe(true);
    const n = calls.length;
    scheduleDuck(p, 3, 1);
    expect(calls.length).toBe(n);
  });
});
