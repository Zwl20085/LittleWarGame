import { describe, expect, it } from 'vitest';

describe('QualityGovernor step gate', () => {
  it('does not step while the target tier is not ready, and steps on the first frame it is', async () => {
    const { QualityGovernor } = await import('../src/render/quality');
    const q = new QualityGovernor();
    q.setMode('auto');
    let ready = false;
    let stepped: number | null = null;
    // 100 s of 40 ms frames: past the warm-up, slow for longer than the hold.
    for (let i = 0; i < 2500 && stepped === null; i++) stepped = q.update(0.04, () => ready);
    expect(stepped).toBeNull();
    expect(q.level).toBe(0);
    ready = true;
    stepped = q.update(0.04, () => ready);
    expect(stepped).toBe(1);
  });
  it('without a gate it steps as before', async () => {
    const { QualityGovernor } = await import('../src/render/quality');
    const q = new QualityGovernor();
    q.setMode('auto');
    let stepped: number | null = null;
    for (let i = 0; i < 2500 && stepped === null; i++) stepped = q.update(0.04);
    expect(stepped).toBe(1);
  });
});
