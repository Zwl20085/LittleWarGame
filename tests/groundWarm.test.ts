import { describe, expect, it } from 'vitest';
import { SNOW_VARIANTS, snowVariantWarmPass } from '../src/render/terrainView';
import type { SnowVariant } from '../src/render/ground/groundSnowShader';

/** Shader warm for the ground's state-switched programs (winter snow variants). */
describe('ground warm pass', () => {
  it('winter: draws each snow program once, in its own state, then restores the current one', () => {
    let state: SnowVariant = 'lite';
    const drawn: SnowVariant[] = [];
    const sets: SnowVariant[] = [];
    snowVariantWarmPass(true, () => state, (v) => { state = v; sets.push(v); })(() => drawn.push(state));
    expect([...drawn].sort()).toEqual([...SNOW_VARIANTS].sort());
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(state).toBe('lite');
    expect(sets[sets.length - 1]).toBe('lite');
  });

  it('restores the state even if a draw throws', () => {
    let state: SnowVariant = 'far';
    const pass = snowVariantWarmPass(true, () => state, (v) => { state = v; });
    expect(() => pass(() => { if (state === 'lite') throw new Error('draw failed'); })).toThrow();
    expect(state).toBe('far');
  });

  it('summer: one ground program, nothing switched or drawn', () => {
    let draws = 0;
    let sets = 0;
    snowVariantWarmPass(false, () => 'full', () => { sets++; })(() => { draws++; });
    expect(draws).toBe(0);
    expect(sets).toBe(0);
  });
});
