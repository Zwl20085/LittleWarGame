import { describe, expect, it } from 'vitest';
import { StartGate, START_GATE_TIMEOUT_MS } from '../src/render/perceptual/startGate';

describe('StartGate (match held behind the preparing overlay until art + warm are done)', () => {
  it('holds while not ready, releases on ready', () => {
    const g = new StartGate(0);
    expect(g.update(100, false)).toBe('hold');
    expect(g.held).toBe(true);
    expect(g.update(200, true)).toBe('ready');
    expect(g.held).toBe(false);
    expect(g.update(300, false)).toBe('released');
  });
  it('drops the hold at the hard timeout and reports why, never hangs', () => {
    const g = new StartGate(1000);
    expect(g.update(1000 + START_GATE_TIMEOUT_MS - 1, false)).toBe('hold');
    expect(g.update(1000 + START_GATE_TIMEOUT_MS, false)).toBe('timeout');
    expect(g.held).toBe(false);
    expect(g.update(1000 + START_GATE_TIMEOUT_MS + 5, false)).toBe('released');
  });
  it('reports the time from construction to release', () => {
    const g = new StartGate(50);
    g.update(1250, true);
    expect(g.waitedMs).toBe(1200);
  });
});

describe('StartGate and the sim host', () => {
  it('art and warm done first: holds until the host is ready', () => {
    const g = new StartGate(0);
    expect(g.update(100, true, false)).toBe('hold');
    expect(g.update(200, true, true)).toBe('ready');
  });
});

describe('StartGate timeout counts from when loading is over (host ready), not from construction', () => {
  it('holds without timing out while the host is not ready, then times out 20 s after it is', () => {
    const g = new StartGate(0);
    expect(g.update(60000, false, false)).toBe('hold');
    expect(g.update(60000, false, true)).toBe('hold');
    expect(g.update(60000 + START_GATE_TIMEOUT_MS - 1, false, true)).toBe('hold');
    expect(g.update(60000 + START_GATE_TIMEOUT_MS, false, true)).toBe('timeout');
  });
});
