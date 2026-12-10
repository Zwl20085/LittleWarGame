import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ScarMap, SCAR_HIGH, SCAR_LOW, SCAR_MEDIUM } from '../src/render/ground/scarMap';

/**
 * The fine scar level is allocated only on tiers that draw it: at load on tier 0, on first need
 * elsewhere, never where fine is off; marks made before it exists are drawn into it when it appears.
 */
function fakeRenderer() {
  let target: THREE.WebGLRenderTarget | null = null;
  const inits: THREE.WebGLRenderTarget[] = [];
  const stampDraws: (THREE.WebGLRenderTarget | null)[] = [];
  const r = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
      target = t;
    },
    initRenderTarget: (t: THREE.WebGLRenderTarget) => {
      inits.push(t);
    },
    render: (s: THREE.Scene) => {
      const m = (s.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
      if (m.blending === THREE.CustomBlending && (s.children[0] as THREE.Mesh).geometry instanceof THREE.InstancedBufferGeometry) {
        if (((s.children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).instanceCount > 0) stampDraws.push(target);
      }
    },
    compileAsync: () => Promise.resolve(),
  } as unknown as THREE.WebGLRenderer;
  return { r, inits, stampDraws, target: () => target };
}

const MB = 1024 * 1024;
const fineSide = (c: typeof SCAR_HIGH): number => c.fineN * c.fineTexels;

describe('fine scar level allocation', () => {
  it('tier 0 (high): allocated at load, 64 MB', async () => {
    const s = new ScarMap(4000, 4000, SCAR_HIGH, true);
    const f = fakeRenderer();
    s.init(f.r);
    await s.passesReady;
    expect(f.inits.map((t) => t.width)).toEqual([SCAR_HIGH.coarseSize, fineSide(SCAR_HIGH)]);
    expect(s.fineBytes).toBe(4096 * 4096 * 4);
    expect(s.fineBytes / MB).toBe(64);
  });

  it('a tier without fine: never allocated, even zoomed right in', async () => {
    for (const [cfg, enabled] of [[SCAR_LOW, true], [SCAR_MEDIUM, false], [SCAR_HIGH, false]] as const) {
      const s = new ScarMap(4000, 4000, cfg, false);
      const f = fakeRenderer();
      s.init(f.r);
      await s.passesReady;
      s.setFineEnabled(enabled);
      for (let k = 0; k < 10; k++) s.update(f.r, 2000, 2000, 6, 1 / 60);
      expect(s.fineBytes).toBe(0);
      // Only the coarse target was ever created.
      expect(f.inits).toHaveLength(1);
    }
  });

  it('first need: allocated before fine zoom (not sampled that frame); earlier marks are drawn into it', async () => {
    const s = new ScarMap(4000, 4000, SCAR_MEDIUM, false);
    const f = fakeRenderer();
    s.init(f.r);
    await s.passesReady;
    // Marks while zoomed out: coarse only.
    for (let i = 0; i < 300; i++) s.stamp(1990 + (i % 20), 1990 + Math.floor(i / 20), 2, 0.3, 0.5, i);
    for (let k = 0; k < 10; k++) s.update(f.r, 2000, 2000, 0.5, 1 / 60);
    expect(s.stamped).toBe(300);
    expect(s.fineBytes).toBe(0);
    const drawsBefore = f.stampDraws.length;
    expect(f.inits).toHaveLength(1);
    const coarse = f.inits[0];
    expect(f.stampDraws.every((t) => t === coarse)).toBe(true);
    // Nearing fine zoom (0.6 x fineFromPpm): allocated, fine still off this frame.
    s.update(f.r, 2000, 2000, SCAR_MEDIUM.fineFromPpm * 0.7, 1 / 60);
    expect(s.fineBytes).toBe(fineSide(SCAR_MEDIUM) ** 2 * 4);
    expect(s.uniforms.uScarFXf.value.w).toBe(0);
    // Into fine zoom: the window's tiles are rebuilt from the log, earlier marks included.
    for (let k = 0; k < 40; k++) s.update(f.r, 2000, 2000, SCAR_MEDIUM.fineFullPpm, 1 / 60);
    expect(s.uniforms.uScarFXf.value.w).toBe(1);
    expect(f.inits).toHaveLength(2);
    const fine = f.inits[1];
    expect(fine.width).toBe(fineSide(SCAR_MEDIUM));
    const fineDraws = f.stampDraws.slice(drawsBefore).filter((t) => t === fine);
    expect(fineDraws.length).toBeGreaterThan(0);
    expect(s.stats.queued).toBe(0);
    // No second allocation.
    expect(f.inits).toHaveLength(2);
  });

  it('fine switched off: released (sampler back on coarse first); re-allocated on next need when on again', async () => {
    const s = new ScarMap(4000, 4000, SCAR_HIGH, true);
    const f = fakeRenderer();
    s.init(f.r);
    await s.passesReady;
    for (let i = 0; i < 50; i++) s.stamp(1995 + i % 10, 1995 + Math.floor(i / 10), 2, 0.3, 0.5, i);
    for (let k = 0; k < 20; k++) s.update(f.r, 2000, 2000, SCAR_HIGH.fineFullPpm, 1 / 60);
    const first = f.inits[1];
    let disposed = false;
    first.addEventListener('dispose', () => {
      disposed = true;
      expect(s.uniforms.uScarF.value).toBe(f.inits[0].texture);
    });
    s.setFineEnabled(false);
    expect(disposed).toBe(true);
    expect(s.fineBytes).toBe(0);
    expect(s.uniforms.uScarFXf.value.w).toBe(0);
    for (let k = 0; k < 10; k++) s.update(f.r, 2000, 2000, SCAR_HIGH.fineFullPpm, 1 / 60);
    expect(f.inits).toHaveLength(2);
    // A manual setting turns it back on: allocated again on next need, its tiles rebuilt from the log.
    s.setFineEnabled(true);
    const before = f.stampDraws.length;
    for (let k = 0; k < 40; k++) s.update(f.r, 2000, 2000, SCAR_HIGH.fineFullPpm, 1 / 60);
    expect(f.inits).toHaveLength(3);
    expect(s.fineBytes).toBe(64 * MB);
    expect(s.uniforms.uScarF.value).toBe(f.inits[2].texture);
    expect(f.stampDraws.slice(before).some((t) => t === f.inits[2])).toBe(true);
  });
});
