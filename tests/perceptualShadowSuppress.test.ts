import { describe, expect, it } from 'vitest';
import { ShadowSuppress } from '../src/render/perceptual/shadowSuppress';

describe('ShadowSuppress (auto step to a shadowless tier without relinking programs)', () => {
  it('auto step to tier 2 then manual high: autoUpdate true, intensity restored, one shadow update requested', () => {
    const sun = { shadow: { intensity: 0.85 } };
    const map = { autoUpdate: true, needsUpdate: false };
    const s = new ShadowSuppress();
    s.suppress(sun);
    expect(sun.shadow.intensity).toBe(0);
    s.hold(map);
    expect(map).toEqual({ autoUpdate: false, needsUpdate: false });
    s.restore(sun, map);
    expect(sun.shadow.intensity).toBe(0.85);
    expect(map).toEqual({ autoUpdate: true, needsUpdate: true });
    expect(s.suppressed).toBe(false);
  });
  it('is idempotent: a second suppress keeps the original saved intensity; restore without suppress does nothing', () => {
    const sun = { shadow: { intensity: 1 } };
    const map = { autoUpdate: true, needsUpdate: false };
    const s = new ShadowSuppress();
    s.restore(sun, map);
    expect(map.needsUpdate).toBe(false);
    s.suppress(sun); s.suppress(sun);
    s.restore(sun, map);
    expect(sun.shadow.intensity).toBe(1);
  });
  it('hold does nothing when not suppressed', () => {
    const map = { autoUpdate: true, needsUpdate: true };
    new ShadowSuppress().hold(map);
    expect(map).toEqual({ autoUpdate: true, needsUpdate: true });
  });
});

describe('(C) shadows-off warm selection and the step it enables', () => {
  it('wants the shadows-off warm only for auto starters at tier >= 1 with shadows on and a shadowless lower tier', async () => {
    const { shadowsOffWanted } = await import('../src/render/perceptual/shadowSuppress');
    const tiers = [4096, 2048, 0];
    expect(shadowsOffWanted({ auto: true, level: 1, shadowsOn: true, tierShadowMaps: tiers })).toBe(true);
    expect(shadowsOffWanted({ auto: true, level: 0, shadowsOn: true, tierShadowMaps: tiers })).toBe(false);
    expect(shadowsOffWanted({ auto: false, level: 1, shadowsOn: true, tierShadowMaps: tiers })).toBe(false);
    expect(shadowsOffWanted({ auto: true, level: 2, shadowsOn: false, tierShadowMaps: tiers })).toBe(false);
    expect(shadowsOffWanted({ auto: true, level: 1, shadowsOn: true, tierShadowMaps: [4096, 2048, 1024] })).toBe(false);
  });
  it('an auto step to shadows off toggles for real once warmed, else suppresses', async () => {
    const { autoShadowsOff } = await import('../src/render/perceptual/shadowSuppress');
    expect(autoShadowsOff(true)).toBe('toggle');
    expect(autoShadowsOff(false)).toBe('suppress');
  });
});
