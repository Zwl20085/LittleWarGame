import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ScarMap, SCAR_LOW } from '../src/render/ground/scarMap';

/**
 * The scar stamp passes (plain, PASS_RAISE, PASS_DIG) are offscreen ShaderMaterials in their own
 * scene: `init` must compile all three (compileAsync, a render target bound) and no stamp may draw
 * before they are ready.
 */
function fakeRenderer() {
  let target: THREE.WebGLRenderTarget | null = null;
  const log: string[] = [];
  const releases: (() => void)[] = [];
  const passName = (m: THREE.Material): string => {
    const d = (m as THREE.ShaderMaterial).defines ?? {};
    return 'PASS_RAISE' in d ? 'raise' : 'PASS_DIG' in d ? 'dig' : 'add';
  };
  const meshOf = (s: THREE.Scene): THREE.Mesh => s.children[0] as THREE.Mesh;
  const r = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
      target = t;
    },
    initRenderTarget: () => {},
    render: (s: THREE.Scene) => {
      const m = meshOf(s).material as THREE.ShaderMaterial;
      log.push(m.defines !== undefined && m.blending === THREE.CustomBlending ? `draw:${passName(m)}` : 'draw:clear');
    },
    compileAsync: (s: THREE.Scene) => {
      log.push(`compile:${passName(meshOf(s).material as THREE.Material)}:${target ? 'rt' : 'screen'}`);
      return new Promise<void>((res) => releases.push(res));
    },
  } as unknown as THREE.WebGLRenderer;
  return { r, log, release: () => releases.splice(0).forEach((f) => f()) };
}

describe('scar stamp pass warm', () => {
  it('init compiles all three stamp passes against a render target', () => {
    const s = new ScarMap(4000, 4000, SCAR_LOW);
    const f = fakeRenderer();
    s.init(f.r);
    expect(f.log.filter((l) => l.startsWith('compile:'))).toEqual(['compile:add:rt', 'compile:raise:rt', 'compile:dig:rt']);
  });

  it('no stamp draws before the passes are ready; queued marks draw after', async () => {
    const s = new ScarMap(4000, 4000, SCAR_LOW);
    const f = fakeRenderer();
    s.init(f.r);
    for (let i = 0; i < 400; i++) s.stamp(100 + i, 200, 2, 0.3, 0.5, i);
    for (let k = 0; k < 10; k++) s.update(f.r, 2000, 2000, 2, 1 / 60);
    expect(f.log.some((l) => l.startsWith('draw:') && l !== 'draw:clear')).toBe(false);
    expect(s.stamped).toBe(0);
    f.release();
    await s.passesReady;
    for (let k = 0; k < 10 && s.stamped < 400; k++) s.update(f.r, 2000, 2000, 2, 1 / 60);
    expect(s.stamped).toBe(400);
    const first = f.log.findIndex((l) => l.startsWith('draw:') && l !== 'draw:clear');
    const lastCompile = f.log.map((l) => l.startsWith('compile:')).lastIndexOf(true);
    expect(first).toBeGreaterThan(lastCompile);
    expect(new Set(f.log.filter((l) => l.startsWith('draw:') && l !== 'draw:clear'))).toEqual(new Set(['draw:add', 'draw:raise', 'draw:dig']));
  });
});
