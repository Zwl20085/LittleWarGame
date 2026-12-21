import { afterEach, describe, expect, it, vi } from 'vitest';
import { TIMEOUT_TICK_MS, withStallTolerantTimeout } from '../src/render/textures/stallTolerantTimeout';

afterEach(() => vi.useRealTimers());

describe('withStallTolerantTimeout', () => {
  it('rejects after the budget of ordinary time and frees a late value', async () => {
    vi.useFakeTimers();
    let clock = 0;
    let resolveJob: (v: { freed: boolean }) => void = () => undefined;
    const job = new Promise<{ freed: boolean }>((r) => { resolveJob = r; });
    const freed: unknown[] = [];
    const p = withStallTolerantTimeout(job, 1000, 'x', (v) => freed.push(v), () => clock);
    const caught = p.catch((e: Error) => e.message);
    for (let i = 0; i < 5; i++) { clock += TIMEOUT_TICK_MS; await vi.advanceTimersByTimeAsync(TIMEOUT_TICK_MS); }
    expect(await caught).toBe('x: nothing after 1000 ms');
    const late = { freed: false };
    resolveJob(late);
    await Promise.resolve();
    await Promise.resolve();
    expect(freed).toEqual([late]);
  });

  it('counts a main-thread stall as at most two ticks, so a reply after a long stall still wins', async () => {
    vi.useFakeTimers();
    let clock = 0;
    let resolveJob: (v: number) => void = () => undefined;
    const job = new Promise<number>((r) => { resolveJob = r; });
    const p = withStallTolerantTimeout(job, 1000, 'x', () => undefined, () => clock);
    clock += 10000; // a 10 s shader compile
    await vi.advanceTimersByTimeAsync(TIMEOUT_TICK_MS);
    resolveJob(7);
    expect(await p).toBe(7);
  });

  it('passes a failure through before the deadline', async () => {
    await expect(withStallTolerantTimeout(Promise.reject(new Error('bad')), 1000, 'x', () => undefined)).rejects.toThrow('bad');
  });
});
