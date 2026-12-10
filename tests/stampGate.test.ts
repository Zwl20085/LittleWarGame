import { describe, expect, it } from 'vitest';
import { OFF_BELOW, ON_ABOVE, PROBE_EVERY, StampGate, WINDOW } from '../src/render/units/stampGate';

/** Units stage 12: the adaptive squad stamp gate (off under 10 % kept, probes, back on at 15 %). */
describe('stamp gate (units stage 12)', () => {
  const run = (g: StampGate, frames: number, share: number) => { for (let i = 0; i < frames; i++) g.frame(100, Math.round(100 * share)); };

  it('stays on while enough squads are kept; turns off after one window under the threshold', () => {
    const g = new StampGate();
    run(g, WINDOW * 3, 0.5);
    expect(g.active).toBe(true);
    run(g, WINDOW, OFF_BELOW - 0.05);
    expect(g.active).toBe(false);
  });

  it('while off, probes for one window every PROBE_EVERY frames; comes back only at ON_ABOVE or more', () => {
    const g = new StampGate();
    run(g, WINDOW, 0.02);
    expect(g.active).toBe(false);
    // Off frames do not count; the probe starts after PROBE_EVERY of them.
    for (let i = 0; i < PROBE_EVERY - 1; i++) g.frame(100, 100);
    expect(g.active).toBe(false);
    g.frame(100, 100);
    expect(g.active).toBe(true);
    // A probe between the two thresholds (hysteresis): stays off.
    run(g, WINDOW, (OFF_BELOW + ON_ABOVE) / 2);
    expect(g.active).toBe(false);
    for (let i = 0; i < PROBE_EVERY; i++) g.frame(0, 0);
    expect(g.active).toBe(true);
    run(g, WINDOW, ON_ABOVE + 0.05);
    expect(g.active).toBe(true);
    run(g, WINDOW * 2, ON_ABOVE - 0.02);
    expect(g.active).toBe(true); // between the thresholds while on: stays on
  });

  it('a window with no squads counts as all kept (paused views, nothing drawn)', () => {
    const g = new StampGate();
    for (let i = 0; i < WINDOW * 2; i++) g.frame(0, 0);
    expect(g.active).toBe(true);
  });
});
