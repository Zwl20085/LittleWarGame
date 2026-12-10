import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INTERIOR_SCALE } from '../src/render/vegetation/lod';
import { SNOW_LEVELS, packSeat, seatLevelAt, snowLevel, unpackSeat } from '../src/render/vegetation/snowSeat';
import { newVegUniforms, vegDepthMaterial, vegMaterial, vegSolidDepthMaterial } from '../src/render/vegetation/vegMaterial';

describe('winter seating: per-plant snow level from the ground (stage 7)', () => {
  it('amount 0 gives no skirt, 1 a full one, in between rounds', () => {
    expect(snowLevel(0)).toBe(0);
    expect(snowLevel(1)).toBe(SNOW_LEVELS);
    expect(snowLevel(0.5)).toBe(Math.round(SNOW_LEVELS / 2));
    expect(snowLevel(-1)).toBe(0);
    expect(snowLevel(3)).toBe(SNOW_LEVELS);
    expect(snowLevel(Number.NaN)).toBe(0);
  });

  it('samples the ground once per plant; no field keeps the stage-6 full skirt', () => {
    const calls: number[][] = [];
    const at = (x: number, z: number): number => { calls.push([x, z]); return x > 50 ? 1 : 0; };
    expect(seatLevelAt(at, 10, 5)).toBe(0);
    expect(seatLevelAt(at, 90, 5)).toBe(SNOW_LEVELS);
    expect(calls).toEqual([[10, 5], [90, 5]]);
    expect(seatLevelAt(null, 10, 5)).toBe(SNOW_LEVELS);
  });

  it('packs into the existing level-scale channel (no bytes added); level 0 leaves it unchanged', () => {
    for (const scale of [1, INTERIOR_SCALE]) {
      expect(packSeat(scale, 0)).toBe(scale);
      for (let l = 0; l <= SNOW_LEVELS; l++) {
        const w = Math.fround(packSeat(scale, l));
        const u = unpackSeat(w);
        expect(u.level).toBe(l);
        expect(u.scale).toBeCloseTo(scale, 5);
      }
    }
  });
});

describe('summer and autumn programs are unchanged by the winter seating (byte-identical source)', () => {
  // Hashes of the injected shader sources and program keys (seasons 0, 1, 3). Taken before stage 7;
  // updated at stage 8d, which changes summer on purpose (Lead-approved): the per-plant switch band
  // widened to 20 % at the level-0 swap (all programs) and the level-1 tone match (mesh1). Stage-7 values were
  // mesh0 ff59a49d00dcea75, mesh1 7b5522648309bdca, depth f6b06bba19387282, solid bd4fa54d361e0ef2.
  // Stage 9 (pine part code 3.4, new level-1 match): mesh0/fern and mesh1 changed again; stage-8d values
  // were mesh0 232847b982e4730a, mesh1 deb62323376240e5.
  // Stage 10: the shared fade gains the debug `uVegForce` uniform (inert at its default -1), so every program
  // hash moved; stage-9 values were mesh0/fern 581d5df88336bb10, mesh1 c9ea243d05f61e86,
  // depth b6c12b0c9640c8dc, solid ea60af3523d1d707. The crowned level-1 program is covered in vegStage10.
  const PRE = { mesh0: '4157416c31fd2589', mesh1: '59ead367e6416b43', fern: '4157416c31fd2589', depth: '08ac877e6b30b7fc', solid: '242035f6c458e851' };
  const tex = new THREE.Texture();
  const maps = { albedo: tex, normal: tex } as never;
  for (const season of [0, 1, 3]) {
    it(`season ${season}`, () => {
      const u = newVegUniforms(season);
      const mats: [keyof typeof PRE, THREE.Material][] = [
        ['mesh0', vegMaterial(maps, u, { level: 0, thresholds: [11, 2.6] }, false)],
        ['mesh1', vegMaterial(maps, u, { level: 1, thresholds: [11, 2.6] }, true)],
        ['fern', vegMaterial(maps, u, { level: 0, thresholds: [6.5], keepWinter: true }, false)],
        ['depth', vegDepthMaterial(maps, u)], ['solid', vegSolidDepthMaterial(u)],
      ];
      for (const [n, m] of mats) {
        const lib = n === 'depth' || n === 'solid' ? THREE.ShaderLib.depth : THREE.ShaderLib.standard;
        const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
        m.onBeforeCompile(sh as never, undefined as never);
        const h = createHash('sha256').update(`${sh.vertexShader}\n//FRAG\n${sh.fragmentShader}\n//KEY ${m.customProgramCacheKey()}`).digest('hex').slice(0, 16);
        expect(h, n).toBe(PRE[n]);
      }
    });
  }
});

describe('winter program carries the seating', () => {
  it('unpacks the level-scale and reads the snow level; its own program key', () => {
    const tex = new THREE.Texture();
    const m = vegMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(2), { level: 1, thresholds: [11, 2.6] }, true);
    const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as never, undefined as never);
    expect(sh.vertexShader).toContain('vegSeatScale(aTree.w)');
    expect(sh.vertexShader).not.toContain('vegFade(uVegLevel, uVegThr, aTree.w,');
    expect(sh.vertexShader).toContain('vVegSnow = vegSeatSnow(aTree.w);');
    expect(sh.fragmentShader).toContain('seatLine');
    expect(m.customProgramCacheKey()).toBe('veg-mesh-low-4-seat7');
  });
});
